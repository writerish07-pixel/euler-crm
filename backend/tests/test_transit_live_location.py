"""Transit live location — Coulson GPS on In Transit rows."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "transit_live_location")
os.environ.setdefault("JWT_SECRET", "transit-live-location-secret")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import coulson as coulson_client  # noqa: E402
import oem_sync  # noqa: E402
import server  # noqa: E402


@pytest_asyncio.fixture
async def client():
    await server.startup()
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login",
                         json={"email": "owner@euler.com", "password": "euler@123"})
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


def test_parse_live_location_dict_and_coordinate_string():
    lat, lng = oem_sync._parse_lat_lng({"lat": "26.95", "long": "75.75"})
    assert abs(lat - 26.95) < 1e-6
    assert abs(lng - 75.75) < 1e-6
    dlat, dlng = oem_sync._parse_lat_lng("26.95166372751472,75.75246050335413")
    assert abs(dlat - 26.95166372751472) < 1e-9
    assert abs(dlng - 75.75246050335413) < 1e-9
    assert oem_sync._parse_lat_lng(None) == (None, None)
    assert oem_sync._parse_lat_lng({}) == (None, None)


def test_transit_live_fields_from_coulson_row():
    fields = oem_sync._transit_live_fields({
        "live_location": {"lat": "26.95202", "long": "75.75222"},
        "destination_showroom_location_coordinate": "26.95166,75.75246",
        "destination_showroom_city": "Jaipur",
        "imei": "866738083182145",
        "dispatched_date": "2026-11-19",
        "has_epod_entry": True,
        "realtime_odometer": 77.08,
        "transfer_type": "OUTBOUND_TRANSFER",
        "vehicle_id": "veh-1",
    })
    assert fields["hasLiveLocation"] is True
    assert abs(fields["liveLat"] - 26.95202) < 1e-5
    assert abs(fields["liveLng"] - 75.75222) < 1e-5
    assert fields["destinationCity"] == "Jaipur"
    assert fields["imei"] == "866738083182145"
    assert fields["hasEpodEntry"] is True
    assert fields["transferType"] == "OUTBOUND_TRANSFER"


@pytest.mark.asyncio
async def test_sync_persists_transit_live_location(client, monkeypatch):
    chassis = "MD9TRANSITLIVE0001"
    transit = [{
        "chassis": chassis,
        "model": "Turbo",
        "variant": "Range Maxx",
        "live_location": {"lat": "26.95", "long": "75.75"},
        "destination_showroom_city": "Jaipur",
        "destination_showroom_location_coordinate": "26.95166,75.75246",
        "imei": "866700000000001",
        "dispatched_date": "2026-11-28",
        "has_epod_entry": False,
        "realtime_odometer": 12.5,
        "transfer_type": "DEALER_STOCK_TRANSFER",
        "vehicle_id": "vid-live-1",
        "_coulsonStatus": "IN_TRANSIT",
    }]

    monkeypatch.setattr(coulson_client, "login", lambda u, p: "fake-token")
    monkeypatch.setattr(coulson_client, "fetch_sap_models", lambda token: [])
    monkeypatch.setattr(coulson_client, "fetch_present_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_sold_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_transit_inventory", lambda token, limit=200, **k: transit)
    monkeypatch.setattr(coulson_client, "fetch_held_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_pdi_pending_sold",
                        lambda token, limit=200, **k: [])
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")

    result = await oem_sync.sync_from_coulson(server.db)
    assert result.get("ok") is True
    row = await server.db.oem_inventory_transit.find_one({"chassis": chassis})
    assert row is not None
    assert row["hasLiveLocation"] is True
    assert abs(row["liveLat"] - 26.95) < 1e-6
    assert abs(row["liveLng"] - 75.75) < 1e-6
    assert row["destinationCity"] == "Jaipur"

    listed = (await client.get("/api/inventory/transit")).json()
    hit = next(r for r in listed if r["chassis"] == chassis)
    assert hit["hasLiveLocation"] is True
    assert hit["liveLat"]
    assert hit["liveLng"]


@pytest.mark.asyncio
async def test_live_location_endpoint_uses_cached_when_coulson_down(client, monkeypatch):
    chassis = "MD9TRANSITCACHED01"
    await server.db.oem_inventory_transit.delete_many({"chassis": chassis})
    await server.db.oem_inventory_transit.insert_one({
        "chassis": chassis, "model": "Turbo", "variant": "Maxx",
        "stockStatus": "transit", "liveLat": 26.9, "liveLng": 75.7,
        "hasLiveLocation": True, "destinationCity": "Jaipur",
    })
    monkeypatch.setattr(coulson_client, "login", lambda u, p: (_ for _ in ()).throw(
        coulson_client.CoulsonError("down")))
    # Prefer a pasted session so refresh tries Coulson then falls back.
    await server.db["system"].delete_one({"_id": "coulson"})
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")

    # Force _access_token to return empty so we hit cached path cleanly.
    async def no_token(db, username=None, password=None):
        return "", ""
    monkeypatch.setattr(oem_sync, "_access_token", no_token)

    r = await client.get(f"/api/inventory/transit/{chassis}/live-location")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["hasLiveLocation"] is True
    assert body["source"] == "cached"
    assert abs(body["liveLat"] - 26.9) < 1e-6


@pytest.mark.asyncio
async def test_live_location_endpoint_refreshes_from_coulson(client, monkeypatch):
    chassis = "MD9TRANSITFRESH001"
    await server.db.oem_inventory_transit.delete_many({"chassis": chassis})
    await server.db.oem_inventory_transit.insert_one({
        "chassis": chassis, "model": "Turbo", "stockStatus": "transit",
        "liveLat": 26.0, "liveLng": 75.0, "hasLiveLocation": True,
    })

    def fake_transit(token, limit=200, **k):
        return [{
            "chassis": chassis,
            "live_location": {"lat": "27.1", "long": "76.2"},
            "destination_showroom_city": "Jaipur",
        }]

    async def tok(db, username=None, password=None):
        return "fake-token", "test"

    monkeypatch.setattr(oem_sync, "_access_token", tok)
    monkeypatch.setattr(coulson_client, "fetch_transit_inventory", fake_transit)

    r = await client.get(f"/api/inventory/transit/{chassis}/live-location")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "coulson"
    assert abs(body["liveLat"] - 27.1) < 1e-6
    assert abs(body["liveLng"] - 76.2) < 1e-6
    stored = await server.db.oem_inventory_transit.find_one({"chassis": chassis})
    assert abs(stored["liveLat"] - 27.1) < 1e-6


@pytest.mark.asyncio
async def test_refresh_without_gps_keeps_cached_pin(client, monkeypatch):
    """Empty Coulson live_location must not wipe a pin already on the transit row."""
    chassis = "MD9TRANSITKEEP0001"
    await server.db.oem_inventory_transit.delete_many({"chassis": chassis})
    await server.db.oem_inventory_transit.insert_one({
        "chassis": chassis, "model": "Turbo", "stockStatus": "transit",
        "liveLat": 26.5, "liveLng": 75.5, "hasLiveLocation": True,
        "destinationCity": "Jaipur",
    })

    def fake_transit(token, limit=200, **k):
        return [{
            "chassis": chassis,
            "live_location": {},
            "destination_showroom_city": "Jaipur",
        }]

    async def tok(db, username=None, password=None):
        return "fake-token", "test"

    monkeypatch.setattr(oem_sync, "_access_token", tok)
    monkeypatch.setattr(coulson_client, "fetch_transit_inventory", fake_transit)

    r = await client.get(f"/api/inventory/transit/{chassis}/live-location")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "cached"
    assert abs(body["liveLat"] - 26.5) < 1e-6
    stored = await server.db.oem_inventory_transit.find_one({"chassis": chassis})
    assert abs(stored["liveLat"] - 26.5) < 1e-6
    assert stored["hasLiveLocation"] is True


@pytest.mark.asyncio
async def test_sync_transit_fields_do_not_touch_yard_docs(client, monkeypatch):
    """Yard / held replace paths stay on _inventory_doc — no live_* bleed."""
    yard_ch = "MD9YARDONLY0000001"
    transit_ch = "MD9TRANSITONLY0001"
    monkeypatch.setattr(coulson_client, "login", lambda u, p: "fake-token")
    monkeypatch.setattr(coulson_client, "fetch_sap_models", lambda token: [])
    monkeypatch.setattr(
        coulson_client, "fetch_present_inventory",
        lambda token, limit=200, **k: [{"chassis": yard_ch, "model": "Turbo"}])
    monkeypatch.setattr(coulson_client, "fetch_sold_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(
        coulson_client, "fetch_transit_inventory",
        lambda token, limit=200, **k: [{
            "chassis": transit_ch, "model": "Turbo",
            "live_location": {"lat": "26.1", "long": "75.1"},
            "destination_showroom_city": "Jaipur",
            "_coulsonStatus": "IN_TRANSIT",
        }])
    monkeypatch.setattr(coulson_client, "fetch_held_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_pdi_pending_sold",
                        lambda token, limit=200, **k: [])
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")

    result = await oem_sync.sync_from_coulson(server.db)
    assert result.get("ok") is True
    yard = await server.db.oem_inventory.find_one({"chassis": yard_ch})
    assert yard is not None
    assert "liveLat" not in yard
    assert "hasLiveLocation" not in yard
    transit = await server.db.oem_inventory_transit.find_one({"chassis": transit_ch})
    assert transit["hasLiveLocation"] is True
    assert await server.db.oem_inventory.count_documents({"chassis": transit_ch}) == 0


@pytest.mark.asyncio
async def test_live_location_missing_is_404(client, monkeypatch):
    chassis = "MD9TRANSITNONE0001"
    await server.db.oem_inventory_transit.delete_many({"chassis": chassis})
    await server.db.oem_inventory_transit.insert_one({
        "chassis": chassis, "model": "Turbo", "stockStatus": "transit",
        "hasLiveLocation": False,
    })

    async def tok(db, username=None, password=None):
        return "", ""
    monkeypatch.setattr(oem_sync, "_access_token", tok)

    r = await client.get(f"/api/inventory/transit/{chassis}/live-location")
    assert r.status_code == 404, r.text
