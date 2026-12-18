"""Lead Register This month must line up with OEM Billing for billed files.

Kamal Sharma (Delivered, old createdDate, Dec soldDate) vanished under
status=all + month filter because lead_register_date treated "all" as a
status and fell through to createdDate. Epic cancel/rebill stays Booked
with a fresh soldDate — All + This month must still list it.
"""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "lead_register_period_parity")
os.environ.setdefault("JWT_SECRET", "lead-register-period-parity")
os.environ["ENVIRONMENT"] = "test"

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import server  # noqa: E402


@pytest_asyncio.fixture
async def client():
    await server.startup()
    await server.db.leads.delete_many({})
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={
            "email": "owner@euler.com", "password": "euler@123",
        })
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


@pytest.mark.asyncio
async def test_kamal_delivered_shows_in_this_month_all_via_sold_date(client):
    await server.db.leads.insert_one({
        "leadId": "LD26000271",
        "customerName": "Kamal Sharma",
        "mobile": "9001018526",
        "accountStatus": "Active",
        "currentStatus": "Delivered",
        "deliveryStatus": "Delivered",
        "createdDate": "2026-03-01",
        "bookingDate": "2026-03-15",
        "deliveryDate": "2026-11-20",
        "soldDate": "2026-12-14",
        "interestedModel": "Turbo Max",
        "variant": "Maxx (FB)",
        "oemBilledModel": "Turbo Max",
        "oemBilledVariant": "Maxx (FB)",
        "chassisNumber": "MD9EVGAD26M217201",
        "invoiceNumber": "AF-122-I26270320",
        "executive": "Amit",
        "customerPayable": 795000,
        "customerOutstanding": 0,
        "excessReceived": 20000,
        "refundedAmount": 0,
        "customerRefundedAmount": 0,
    })
    r = await client.get("/api/leads", params={
        "status": "all", "month": "2026-12", "q": "kamal shar",
    })
    assert r.status_code == 200, r.text
    ids = [row["leadId"] for row in r.json()]
    assert "LD26000271" in ids

    r_nov = await client.get("/api/leads", params={
        "status": "Delivered", "month": "2026-11", "q": "kamal",
    })
    assert "LD26000271" in [row["leadId"] for row in r_nov.json()]


@pytest.mark.asyncio
async def test_epic_booked_rebill_shows_in_this_month_all(client):
    await server.db.leads.insert_one({
        "leadId": "LD26000948",
        "customerName": "Epic Legands LLP",
        "mobile": "7240440014",
        "accountStatus": "Active",
        "currentStatus": "Booked",
        "createdDate": "2026-08-10",
        "bookingDate": "2026-09-01",
        "soldDate": "2026-12-18",
        "interestedModel": "Turbo Max",
        "variant": "Maxx DV220",
        "oemBilledModel": "Turbo Max",
        "oemBilledVariant": "Maxx (FB)",
        "chassisNumber": "MD9EVDAD26L217024",
        "invoiceNumber": "AF-122-I26270326",
        "executive": "Ganesh",
        "cancelCount": 1,
        "dealCancelled": False,
        "customerPayable": 845000,
        "customerOutstanding": 834000,
        "excessReceived": 0,
        "refundedAmount": 732000,
        "customerRefundedAmount": 0,
    })
    r = await client.get("/api/leads", params={
        "status": "all", "month": "2026-12", "q": "epic",
    })
    assert r.status_code == 200, r.text
    rows = r.json()
    assert any(row["leadId"] == "LD26000948" for row in rows)
    hit = next(row for row in rows if row["leadId"] == "LD26000948")
    assert hit.get("soldDate", "").startswith("2026-12")
    assert hit.get("oemBilledVariant") == "Maxx (FB)"
    assert hit.get("customerRefundedAmount") == 0
    assert hit.get("refundedAmount") == 732000


@pytest.mark.asyncio
async def test_list_backfills_customer_refunded_without_do_reverse(client):
    """Pre-deploy leads lack customerRefundedAmount — list must not treat DO reverse as cash."""
    lid = "LD26009999"
    await server.db.leads.insert_one({
        "leadId": lid,
        "customerName": "Refund Mix",
        "mobile": "9000000999",
        "accountStatus": "Active",
        "currentStatus": "Booked",
        "createdDate": "2026-12-01",
        "bookingDate": "2026-12-01",
        "soldDate": "2026-12-10",
        "cancelCount": 1,
        "dealCancelled": False,
        "refundedAmount": 500000,
        # deliberately omit customerRefundedAmount
    })
    await server.db.payments.insert_many([
        {
            "leadId": lid, "entryType": "DoReverse", "amount": -400000,
            "date": "2026-12-05", "paymentMode": "Finance",
        },
        {
            "leadId": lid, "entryType": "Refund", "amount": -100000,
            "date": "2026-12-06", "paymentMode": "NEFT",
        },
    ])
    r = await client.get("/api/leads", params={"status": "all", "month": "2026-12", "q": "Refund Mix"})
    assert r.status_code == 200, r.text
    hit = next(row for row in r.json() if row["leadId"] == lid)
    assert hit.get("customerRefundedAmount") == 100000
