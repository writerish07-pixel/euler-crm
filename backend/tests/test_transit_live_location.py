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
    monkeypatch.setattr(coulson_client, "fetch_vehicle_pods", lambda token, limit=50, **k: [])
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

    def fake_transit(token, vehicle_status, limit=200, **k):
        assert vehicle_status == "IN_TRANSIT"
        return [{
            "chassis": chassis,
            "live_location": {"lat": "27.1", "long": "76.2"},
            "destination_showroom_city": "Jaipur",
        }]

    async def tok(db, username=None, password=None):
        return "fake-token", "test"

    monkeypatch.setattr(oem_sync, "_access_token", tok)
    monkeypatch.setattr(coulson_client, "fetch_inventory_by_status", fake_transit)

    r = await client.get(f"/api/inventory/transit/{chassis}/live-location")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["source"] == "coulson"
    assert abs(body["liveLat"] - 27.1) < 1e-6
    assert abs(body["liveLng"] - 76.2) < 1e-6
    stored = await server.db.oem_inventory_transit.find_one({"chassis": chassis})
    assert abs(stored["liveLat"] - 27.1) < 1e-6


def test_epod_transport_fields_from_coulson_row():
    fields = oem_sync.epod_transport_fields({
        "status": "DISPATCHED",
        "invoice_number": "AF-122-I26279999",
        "transporter_name": "Euler Logistics",
        "truck_number": "RJ14AB1234",
        "lr_numbers": ["LR-1", "LR-2"],
        "transportation_mode": "By Truck",
        "driver_name": "Ramesh",
        "driver_phone": "9829000001",
        "source_custodian_name": "Pune Plant",
        "destination_custodian_name": "Jaipur Showroom",
        "dispatched_at": "2026-12-18T08:15:00Z",
        "vehicle_eta": 2,
        "is_fabricator": False,
        "ship_to_party_name": "Should stay off",
    })
    assert fields["epodStatus"] == "DISPATCHED"
    assert fields["transporterName"] == "Euler Logistics"
    assert fields["truckNumber"] == "RJ14AB1234"
    assert fields["lrNumbers"] == "LR-1, LR-2"
    assert fields["driverName"] == "Ramesh"
    assert fields["sourceName"] == "Pune Plant"
    assert fields["vehicleEta"] == 2
    assert fields["fabricatorName"] == ""


def test_stamp_transit_epod_prefers_live_dispatch_and_skips_cancelled():
    docs = [
        {"chassis": "MD9TRANSITLIVE0001", "model": "Turbo"},
        {"chassis": "MD9OTHER", "model": "Turbo"},
    ]
    oem_sync.stamp_transit_epod(docs, [
        {"chassis_number": "MD9TRANSITLIVE0001", "status": "CANCELLED",
         "transporter_name": "Old carrier"},
        {"chassis_number": "MD9TRANSITLIVE0001", "status": "DELIVERED",
         "transporter_name": "Delivered carrier"},
        {"chassis_number": "MD9TRANSITLIVE0001", "status": "DISPATCHED",
         "transporter_name": "Euler Logistics", "truck_number": "RJ14AB1234",
         "lr_numbers": ["LR-9"]},
    ])
    assert docs[0]["transporterName"] == "Euler Logistics"
    assert docs[0]["truckNumber"] == "RJ14AB1234"
    assert docs[0]["hasEpodEntry"] is True
    assert "transporterName" not in docs[1]


@pytest.mark.asyncio
async def test_sync_stamps_epod_transport_on_transit_without_changing_gps(client, monkeypatch):
    chassis = "MD9TRANSITEPOD0001"
    transit = [{
        "chassis": chassis,
        "model": "Turbo",
        "variant": "Range Maxx",
        "live_location": {"lat": "26.95", "long": "75.75"},
        "destination_showroom_city": "Jaipur",
        "dispatched_date": "2026-12-18",
        "has_epod_entry": True,
        "_coulsonStatus": "IN_TRANSIT",
    }]
    pods = [{
        "chassis_number": chassis,
        "status": "DISPATCHED",
        "transporter_name": "Euler Logistics",
        "truck_number": "RJ14AB1234",
        "lr_numbers": ["LR-7788"],
        "driver_name": "Ramesh",
        "source_custodian_name": "Pune Plant",
        "transportation_mode": "By Truck",
        "vehicle_eta": 2,
        "dispatched_at": "2026-12-18T08:15:00Z",
    }]
    monkeypatch.setattr(coulson_client, "login", lambda u, p: "fake-token")
    monkeypatch.setattr(coulson_client, "fetch_sap_models", lambda token: [])
    monkeypatch.setattr(coulson_client, "fetch_present_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_sold_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_transit_inventory", lambda token, limit=200, **k: transit)
    monkeypatch.setattr(coulson_client, "fetch_vehicle_pods", lambda token, limit=50, **k: pods)
    monkeypatch.setattr(coulson_client, "fetch_held_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_pdi_pending_sold",
                        lambda token, limit=200, **k: [])
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")

    result = await oem_sync.sync_from_coulson(server.db)
    assert result.get("ok") is True
    row = await server.db.oem_inventory_transit.find_one({"chassis": chassis})
    assert row["transporterName"] == "Euler Logistics"
    assert row["truckNumber"] == "RJ14AB1234"
    assert row["lrNumbers"] == "LR-7788"
    assert row["hasLiveLocation"] is True
    assert abs(row["liveLat"] - 26.95) < 1e-6
    listed = (await client.get("/api/inventory/transit")).json()
    hit = next(r for r in listed if r["chassis"] == chassis)
    assert hit["driverName"] == "Ramesh"
    assert hit["sourceName"] == "Pune Plant"


@pytest.mark.asyncio
async def test_sync_keeps_transit_when_epod_pull_fails(client, monkeypatch):
    chassis = "MD9TRANSITEPODFAIL"
    await server.db.oem_inventory_transit.delete_many({})
    await server.db.oem_inventory_transit.insert_one({
        "chassis": chassis, "model": "Turbo", "stockStatus": "transit",
        "transporterName": "Kept Carrier", "truckNumber": "RJ14KEEP",
        "hasEpodEntry": True, "liveLat": 26.9, "liveLng": 75.7, "hasLiveLocation": True,
    })
    transit = [{
        "chassis": chassis,
        "model": "Turbo",
        "live_location": {"lat": "26.91", "long": "75.71"},
        "destination_showroom_city": "Jaipur",
        "_coulsonStatus": "IN_TRANSIT",
    }]

    def boom(token, limit=50, **k):
        raise coulson_client.CoulsonError("e-POD unavailable")

    monkeypatch.setattr(coulson_client, "login", lambda u, p: "fake-token")
    monkeypatch.setattr(coulson_client, "fetch_sap_models", lambda token: [])
    monkeypatch.setattr(coulson_client, "fetch_present_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_sold_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_transit_inventory", lambda token, limit=200, **k: transit)
    monkeypatch.setattr(coulson_client, "fetch_vehicle_pods", boom)
    monkeypatch.setattr(coulson_client, "fetch_held_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_pdi_pending_sold",
                        lambda token, limit=200, **k: [])
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")

    result = await oem_sync.sync_from_coulson(server.db)
    assert result.get("ok") is True
    row = await server.db.oem_inventory_transit.find_one({"chassis": chassis})
    assert row is not None
    assert row["transporterName"] == "Kept Carrier"
    assert row["truckNumber"] == "RJ14KEEP"
    assert abs(row["liveLat"] - 26.91) < 1e-6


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
