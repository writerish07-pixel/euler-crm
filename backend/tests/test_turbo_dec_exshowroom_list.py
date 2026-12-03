"""Turbo absolute Dec-2026 ex-showroom circular — Sept/Aug lists stay intact."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "turbo_dec_list_tests")
os.environ.setdefault("JWT_SECRET", "turbo-dec-list-secret-32chars!!")
os.environ.setdefault("OWNER_PASSWORD", "euler@123")
os.environ.setdefault("ENVIRONMENT", "test")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import server  # noqa: E402

TURBO = ("Turbo Max", "Maxx (PV)")
OEM_MAXX_PV = 770000
SEPT = OEM_MAXX_PV + 15000  # 785000
DEC = 815000


@pytest_asyncio.fixture
async def client():
    await server.startup()
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": "owner@euler.com", "password": "euler@123"})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


async def _lead(c, name, mobile, variant=TURBO[1]):
    r = await c.post("/api/leads", json={
        "customerName": name, "mobile": mobile,
        "interestedModel": TURBO[0], "variant": variant, "executive": "Amit"})
    assert r.status_code == 200, r.text
    return r.json()["leadId"]


def test_turbo_dec_absolute_list_math():
    row = {"model": "Turbo Max", "variant": "Maxx (PV)", "exShowroom": OEM_MAXX_PV}
    assert server._turbo_selling_ex(row, "2026-08-31") == OEM_MAXX_PV
    assert server._turbo_selling_ex(row, "2026-09-01") == SEPT
    assert server._turbo_selling_ex(row, "2026-11-30") == SEPT
    assert server._turbo_selling_ex(row, "2026-12-01") == DEC
    assert server._turbo_selling_ex(row, "2026-12-02") == DEC
    # City circular row
    city = {"model": "Turbo Max", "variant": "City (FB)", "exShowroom": 625000}
    assert server._turbo_selling_ex(city, "2026-12-01") == 655000
    assert server._turbo_selling_ex(city, "2026-09-15") == 640000
    # City Plus aliases resolve to City list
    plus = {"model": "Turbo Max", "variant": "City Plus (HD)", "exShowroom": 683000}
    assert server._turbo_selling_ex(plus, "2026-12-01") == 715000
    # Tippers not on the Dec circular keep Sept overlay
    tip = {"model": "Turbo Max", "variant": "City (Tipper)", "exShowroom": 750000}
    assert server._turbo_selling_ex(tip, "2026-12-01") == 765000


def test_dec_synced_master_still_peels_to_sept_and_aug():
    """After Coulson writes Dec prices, earlier billed days must not keep Dec."""
    live = {
        "model": "Turbo Max", "variant": "Maxx (PV)",
        "exShowroom": DEC, "oemSyncedAt": "2026-12-02T08:00:00+00:00",
    }
    assert server._turbo_selling_ex(live, "2026-12-02") == DEC
    assert server._turbo_selling_ex(live, "2026-10-15") == SEPT
    assert server._turbo_selling_ex(live, "2026-08-31") == OEM_MAXX_PV


@pytest.mark.asyncio
async def test_price_list_quotes_dec_circular(client, monkeypatch):
    monkeypatch.setattr(server, "today", lambda: "2026-12-02")
    body = (await client.get("/api/price-list", params={"model": "Turbo Max"})).json()
    rows = [r for g in body["models"] for r in g["rows"]]
    maxx = next(r for r in rows if r["variant"] == "Maxx (PV)")
    pm = next(r for r in (await client.get("/api/price-master", params={"model": "Turbo Max"})).json()
              if r["variant"] == "Maxx (PV)")
    assert pm["exShowroom"] == OEM_MAXX_PV  # OEM base unchanged
    assert pm["sellingExShowroom"] == DEC
    assert maxx["exShowroom"] == DEC


@pytest.mark.asyncio
async def test_december_booking_takes_dec_list(client, monkeypatch):
    monkeypatch.setattr(server, "today", lambda: "2026-12-02")
    lid = await _lead(client, "Dec Turbo", "9535020001")
    r = await client.post(f"/api/leads/{lid}/convert-booking", json={
        "bookingDate": "2026-12-01", "bookingAmount": 0})
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["exShowroom"] == DEC
    preview = (await client.get(f"/api/leads/{lid}/price-preview")).json()
    assert preview["priceStructure"]["exShowroom"] == DEC


@pytest.mark.asyncio
async def test_november_booking_keeps_sept_list_after_dec_change(client, monkeypatch):
    monkeypatch.setattr(server, "today", lambda: "2026-12-02")
    # A prior Coulson sync in the same process can leave oemSyncedAt on Maxx (PV).
    # Unsynced catalog must take the Sept +₹15k overlay for a November booking.
    await server.db.price_master.update_many(
        {"model": {"$regex": "^Turbo Max$", "$options": "i"},
         "variant": {"$regex": r"^Maxx \(PV\)$", "$options": "i"}},
        {"$set": {"exShowroom": OEM_MAXX_PV}, "$unset": {"oemSyncedAt": ""}},
    )
    lid = await _lead(client, "Nov Turbo", "9535020002")
    r = await client.post(f"/api/leads/{lid}/convert-booking", json={
        "bookingDate": "2026-11-15", "bookingAmount": 0})
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["exShowroom"] == SEPT
    preview = (await client.get(f"/api/leads/{lid}/price-preview")).json()
    assert preview["asOf"] == "2026-11-15"
    assert preview["priceStructure"]["exShowroom"] == SEPT


@pytest.mark.asyncio
async def test_dec_list_correction_keeps_cx_demand(client, monkeypatch):
    """Open Dec file stuck on Sept list → Dec circular; agreed Cx Demand stays."""
    monkeypatch.setattr(server, "today", lambda: "2026-12-02")
    lid = await _lead(client, "Dec Cx Keep", "9535020003")
    await server.db.leads.update_one({"leadId": lid}, {"$set": {
        "currentStatus": "Booked",
        "bookingDate": "2026-12-01",
        "soldDate": "2026-12-01",
        "interestedModel": TURBO[0],
        "variant": TURBO[1],
        "exShowroom": SEPT,
        "priceStructureSaved": True,
        "cxDemand": 820000,
        "useDealPrice": True,
        "customerPayable": 820000,
        "units": [{
            "sno": 1, "model": TURBO[0], "variant": TURBO[1],
            "soldDate": "2026-12-01", "exShowroom": SEPT,
            "priceStructureSaved": True, "cxDemand": 820000, "useDealPrice": True,
        }],
    }})
    preview = (await client.get(f"/api/leads/{lid}/price-preview")).json()
    assert preview["asOf"] == "2026-12-01"
    assert preview["priceStructure"]["exShowroom"] == DEC
    saved = await client.put(f"/api/leads/{lid}/price-structure", json={
        "exShowroom": SEPT, "rto": 5500, "insuranceAmount": 19000,
    })
    assert saved.status_code == 200, saved.text
    after = await server.db.leads.find_one({"leadId": lid})
    assert after["exShowroom"] == DEC
    assert after.get("useDealPrice") is True
    assert abs(float(after.get("cxDemand") or 0) - 820000) < 1


@pytest.mark.asyncio
async def test_boot_dec_migration_skips_deal_cx_and_pre_dec(client, monkeypatch):
    monkeypatch.setattr(server, "today", lambda: "2026-12-02")
    await server.db.system.delete_one({"_id": "turbo_dec_list"})
    # Pre-Dec billed — must not move
    pre = await _lead(client, "Pre Dec", "9535020004")
    await server.db.leads.update_one({"leadId": pre}, {"$set": {
        "currentStatus": "Booked", "accountStatus": "Active",
        "bookingDate": "2026-11-10", "soldDate": "2026-11-10",
        "exShowroom": SEPT, "cxDemand": 800000, "useDealPrice": True,
    }})
    # Dec list-price file on Sept figure — lift Ex only
    open_lid = await _lead(client, "Open Dec", "9535020005")
    await server.db.leads.update_one({"leadId": open_lid}, {"$set": {
        "currentStatus": "Booked", "accountStatus": "Active",
        "bookingDate": "2026-12-01", "soldDate": "2026-12-01",
        "exShowroom": SEPT, "useDealPrice": False, "cxDemand": 0,
    }})
    # Dec deal file — lift Ex, keep Cx
    deal = await _lead(client, "Deal Dec", "9535020006")
    await server.db.leads.update_one({"leadId": deal}, {"$set": {
        "currentStatus": "Booked", "accountStatus": "Active",
        "bookingDate": "2026-12-01", "soldDate": "2026-12-01",
        "exShowroom": SEPT, "useDealPrice": True, "cxDemand": 822500,
        "customerPayable": 822500,
    }})

    n = await server._apply_turbo_dec_list_to_open_leads()
    assert n >= 2
    pre_row = await server.db.leads.find_one({"leadId": pre})
    assert pre_row["exShowroom"] == SEPT
    assert abs(float(pre_row.get("cxDemand") or 0) - 800000) < 1
    open_row = await server.db.leads.find_one({"leadId": open_lid})
    assert open_row["exShowroom"] == DEC
    deal_row = await server.db.leads.find_one({"leadId": deal})
    assert deal_row["exShowroom"] == DEC
    assert abs(float(deal_row.get("cxDemand") or 0) - 822500) < 1
