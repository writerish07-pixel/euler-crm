"""Per-chassis old/new OEM cost lock after a price hike."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "chassis_cost_lock_tests")
os.environ.setdefault("JWT_SECRET", "chassis-cost-secret-32chars!!xx")
os.environ.setdefault("OWNER_PASSWORD", "euler@123")
os.environ["ENVIRONMENT"] = "test"

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import chassis_cost  # noqa: E402
import commercial as ce  # noqa: E402
import server  # noqa: E402

PW = "euler@123"


@pytest_asyncio.fixture
async def client():
    await server.startup()
    await server.db.leads.delete_many({})
    await server.db.oem_inventory.delete_many({})
    await server.db.oem_inventory_transit.delete_many({})
    await server.db.oem_sold.delete_many({})
    await server.db[chassis_cost.COLLECTION].delete_many({})
    await server.db["system"].delete_many({"_id": chassis_cost.CONFIG_ID})
    await server.db.price_master.delete_many({})
    await server.db.price_master.insert_one({
        "priceId": "PM-COST-1", "model": "Turbo Max", "variant": "Maxx (PV)",
        "exShowroom": 900000, "status": "active",
    })
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": "owner@euler.com", "password": PW})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


def test_buy_advantage_is_list_minus_cost():
    assert chassis_cost.buy_advantage(cost_ex=800000, list_ex=900000) == 100000
    assert chassis_cost.buy_advantage(cost_ex=900000, list_ex=900000) == 0
    assert chassis_cost.buy_advantage(cost_ex=0, list_ex=900000) == 0


@pytest.mark.asyncio
async def test_config_save_and_bulk_mark_yard_and_sold(client):
    await server.db.oem_inventory.insert_one({
        "chassis": "CH-YARD-OLD-1", "model": "Turbo Max", "variant": "Maxx (PV)",
        "exShowroom": 900000,
    })
    await server.db.oem_inventory_transit.insert_one({
        "chassis": "CH-TRANS-OLD-1", "model": "Turbo Max", "variant": "Maxx (PV)",
        "exShowroom": 900000, "stockStatus": "transit",
    })
    await server.db.leads.insert_one({
        "leadId": "LD-COST-SOLD", "customerName": "Sold Month",
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "chassisNumber": "CH-SOLD-OLD-1", "exShowroom": 850000,
        "soldDate": chassis_cost.ist_today(),
        "accountStatus": "Active", "currentStatus": "Delivered",
        "cxDemand": 800000, "budget": 800000, "useDealPrice": True,
        "customerPayable": 800000,
    })
    cfg = await client.put("/api/chassis-cost", json={
        "hikeDate": chassis_cost.ist_month_start(),
        "oldRateUnitsLeft": 3,
        "active": True,
        "rates": [{
            "model": "Turbo Max", "variant": "Maxx (PV)",
            "oldEx": 800000, "newEx": 900000,
        }],
    })
    assert cfg.status_code == 200, cfg.text
    assert cfg.json()["oldRateUnitsLeft"] == 3
    assert cfg.json()["rates"][0]["oldEx"] == 800000

    bulk = await client.post("/api/chassis-cost/bulk-mark-old")
    assert bulk.status_code == 200, bulk.text
    body = bulk.json()
    assert body["stamped"] >= 3
    assert body["config"]["active"] is True
    # Advance quota untouched by bulk mark
    assert body["config"]["oldRateUnitsLeft"] == 3

    yard = await server.db.oem_inventory.find_one({"chassis": "CH-YARD-OLD-1"})
    assert yard["priceBasis"] == "old"
    assert yard["costEx"] == 800000
    sold_lead = await server.db.leads.find_one({"leadId": "LD-COST-SOLD"})
    assert sold_lead["chassisPriceBasis"] == "old"
    assert sold_lead["chassisCostEx"] == 800000
    # Cx Demand / deal unchanged
    assert ce.num(sold_lead.get("cxDemand")) == 800000
    assert sold_lead.get("useDealPrice") is True


@pytest.mark.asyncio
async def test_new_chassis_consumes_advance_then_stamps_new(client):
    await client.put("/api/chassis-cost", json={
        "hikeDate": "2026-12-01",
        "oldRateUnitsLeft": 1,
        "active": True,
        "rates": [{"model": "Turbo Max", "variant": "Maxx (PV)", "oldEx": 800000, "newEx": 900000}],
    })
    docs = [
        {"chassis": "CH-ADV-1", "model": "Turbo Max", "variant": "Maxx (PV)", "exShowroom": 900000},
        {"chassis": "CH-NEW-1", "model": "Turbo Max", "variant": "Maxx (PV)", "exShowroom": 900000},
    ]
    stats = await chassis_cost.stamp_new_docs_with_quota(server.db, docs, source="test")
    assert stats["stampedOld"] == 1
    assert stats["stampedNew"] == 1
    assert docs[0]["priceBasis"] == "old" and docs[0]["costEx"] == 800000
    assert docs[1]["priceBasis"] == "new" and docs[1]["costEx"] == 900000
    cfg = await chassis_cost.get_config(server.db)
    assert cfg["oldRateUnitsLeft"] == 0


@pytest.mark.asyncio
async def test_recompute_adds_buy_advantage_without_changing_cx_demand(client):
    await client.put("/api/chassis-cost", json={
        "hikeDate": "2026-12-01",
        "oldRateUnitsLeft": 0,
        "active": True,
        "rates": [{"model": "Turbo Max", "variant": "Maxx (PV)", "oldEx": 800000, "newEx": 900000}],
    })
    await server.db.leads.insert_one({
        "leadId": "LD-COST-EARN", "customerName": "Earn Adv",
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "chassisNumber": "CH-EARN-1", "exShowroom": 850000,
        "chassisCostEx": 800000, "chassisPriceBasis": "old",
        "accountStatus": "Active", "currentStatus": "Booked",
        "bookingDate": "2026-12-05", "bookingId": "BK-COST-1",
        "cxDemand": 820000, "budget": 820000, "useDealPrice": True,
        "customerPayable": 820000, "priceStructureSaved": True,
    })
    before_cx = 820000
    await server.recompute_lead("LD-COST-EARN")
    lead = await server.db.leads.find_one({"leadId": "LD-COST-EARN"})
    assert ce.num(lead.get("cxDemand")) == before_cx
    assert ce.num(lead.get("oemBuyAdvantage")) == 100000  # 900k list − 800k cost
    assert ce.num(lead.get("dealerTotalEarnings")) >= 100000

    earn = await client.get("/api/dealer-earnings")
    assert earn.status_code == 200, earn.text
    row = next(r for r in earn.json()["rows"] if r["leadId"] == "LD-COST-EARN")
    assert ce.num(row.get("oemBuyAdvantage")) == 100000
    assert row.get("chassisPriceBasis") == "old"


@pytest.mark.asyncio
async def test_rate_for_does_not_reuse_another_variant():
    cfg = {"rates": [{
        "model": "Turbo Max", "variant": "Maxx (PV)",
        "oldEx": 800000, "newEx": 900000, "key": chassis_cost.sku_key("Turbo Max", "Maxx (PV)"),
    }]}
    assert chassis_cost.rate_for(cfg, "Turbo Max", "Maxx (PV)")["oldEx"] == 800000
    assert chassis_cost.rate_for(cfg, "Turbo Max", "Maxx (FB)") is None


@pytest.mark.asyncio
async def test_sold_this_month_shows_buy_advantage_when_booked_earlier(client):
    """Dealer Earnings This month follows the OEM bill, not the old booking month."""
    await server.db.price_master.insert_one({
        "priceId": "PM-COST-FB", "model": "Turbo Max", "variant": "Maxx (FB)",
        "exShowroom": 790000, "status": "active",
    })
    await client.put("/api/chassis-cost", json={
        "hikeDate": "2026-12-01",
        "oldRateUnitsLeft": 0,
        "active": True,
        "rates": [
            {"model": "Turbo Max", "variant": "Maxx (PV)", "oldEx": 800000, "newEx": 900000},
            {"model": "Turbo Max", "variant": "Maxx (FB)", "oldEx": 740000, "newEx": 790000},
        ],
    })
    await server.db.oem_sold.insert_one({
        "chassis": "CH-SOLD-DEC-1", "model": "Turbo Max", "variant": "Maxx (FB)",
        "soldDate": "2026-12-18", "exShowroom": 790000,
        "loadBody": "PV", "updatedLoadBody": "FB",
    })
    await server.db.leads.insert_one({
        "leadId": "LD-COST-SOLD-DEC", "customerName": "Sold December",
        "interestedModel": "Turbo Max", "variant": "Maxx (FB)",
        "chassisNumber": "CH-SOLD-DEC-1", "exShowroom": 790000,
        "soldDate": "2026-12-18", "bookingDate": "2026-09-01",
        "accountStatus": "Active", "currentStatus": "Delivered",
        "cxDemand": 760000, "budget": 760000, "useDealPrice": True,
        "customerPayable": 760000,
    })
    stamped = await chassis_cost.ensure_hike_month_sold_old(server.db)
    assert stamped["stamped"] >= 1
    lead = await server.db.leads.find_one({"leadId": "LD-COST-SOLD-DEC"})
    assert lead.get("chassisPriceBasis") == "old"
    assert ce.num(lead.get("chassisCostEx")) == 740000

    earn = await client.get("/api/dealer-earnings", params={"month": "2026-12"})
    assert earn.status_code == 200, earn.text
    row = next(r for r in earn.json()["rows"] if r["leadId"] == "LD-COST-SOLD-DEC")
    # Billed FB list 790k − FB old cost 740k. Booking in September must not hide it.
    assert ce.num(row.get("oemBuyAdvantage")) == 50000
    assert row.get("chassisPriceBasis") == "old"


@pytest.mark.asyncio
async def test_converted_pv_to_fb_uses_billed_body_cost(client):
    await server.db.price_master.insert_many([
        {"priceId": "PM-COST-FB2", "model": "turbo max", "variant": "maxx (fb)",
         "exShowroom": 790000, "status": "active"},
    ])
    await client.put("/api/chassis-cost", json={
        "hikeDate": "2026-12-01",
        "active": True,
        "rates": [
            {"model": "Turbo Max", "variant": "Maxx (PV)", "oldEx": 800000, "newEx": 900000},
            {"model": "Turbo Max", "variant": "Maxx (FB)", "oldEx": 740000, "newEx": 790000},
        ],
    })
    await chassis_cost.upsert_stamp(
        server.db, chassis="CH-PV-FB", cost_ex=800000, price_basis="old",
        source="yard_sync", model="Turbo Max", variant="Maxx (PV)")
    await server.db.leads.insert_one({
        "leadId": "LD-COST-PVFB", "customerName": "Converted FB",
        "interestedModel": "Turbo Max", "variant": "Maxx (FB)",
        "chassisNumber": "CH-PV-FB", "exShowroom": 790000,
        "soldDate": "2026-12-10", "bookingDate": "2026-12-02",
        "accountStatus": "Active", "currentStatus": "Booked",
        "cxDemand": 760000, "budget": 760000, "useDealPrice": True,
        "customerPayable": 760000, "priceStructureSaved": True,
    })
    await server.recompute_lead("LD-COST-PVFB")
    lead = await server.db.leads.find_one({"leadId": "LD-COST-PVFB"})
    assert ce.num(lead.get("cxDemand")) == 760000
    assert ce.num(lead.get("oemBuyAdvantage")) == 50000
    assert ce.num(lead.get("chassisCostEx")) == 740000
