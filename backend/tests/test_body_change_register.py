"""Register of chassis whose customer bill body differs from the company bill."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "body_change_register_test")
os.environ.setdefault("JWT_SECRET", "body-change-register-secret")
os.environ["ENVIRONMENT"] = "test"

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import oem_sync  # noqa: E402
import server  # noqa: E402


@pytest_asyncio.fixture
async def client():
    await server.startup()
    await server.db.leads.delete_many({})
    await server.db.oem_sold.delete_many({})
    await server.db.oem_invoices.delete_many({})
    await server.db.price_master.delete_many({})
    await server.db.price_master.insert_many([
        {"priceId": "PM-FB", "model": "Turbo Max", "variant": "Maxx (FB)",
         "exShowroom": 790000, "status": "active"},
        {"priceId": "PM-PV", "model": "Turbo Max", "variant": "Maxx (PV)",
         "exShowroom": 815000, "status": "active"},
        {"priceId": "PM-DV", "model": "Turbo Max", "variant": "Maxx (DV220)",
         "exShowroom": 855000, "status": "active"},
    ])
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": "owner@euler.com", "password": "euler@123"})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


@pytest.mark.asyncio
async def test_register_lists_customer_body_change_and_skips_discount(client):
    await server.db.oem_sold.insert_many([
        {
            "chassis": "MD9EVDAD26L217086",
            "invoiceNumber": "AF-122-I26270307",
            "customerName": "shiv kumar yadav",
            "mobile": "9829490095",
            "soldDate": "2026-12-02",
            "model": "Turbo Max",
            "variant": "Maxx (FB)",
            "bodyType": "FB",
            "oemSkuKey": "turbo.maxx.fb",
            "updatedLoadBody": "FB",
            "exShowroom": 790000,
        },
        {
            "chassis": "MD9KEEPFB0001",
            "invoiceNumber": "AF-KEEP",
            "customerName": "Same body",
            "soldDate": "2026-12-03",
            "model": "Turbo Max",
            "variant": "Maxx (FB)",
            "bodyType": "FB",
            "oemSkuKey": "turbo.maxx.fb",
            "updatedLoadBody": "FB",
            "exShowroom": 790000,
        },
    ])
    await server.db.oem_invoices.insert_many([
        {"invoiceNumber": "AF-122-I26270307", "chassis": "MD9EVDAD26L217086",
         "amount": 855000, "invoiceStatus": "CREATED", "soldDate": "2026-12-02",
         "customerName": "shiv kumar yadav"},
        {"invoiceNumber": "AF-KEEP", "chassis": "MD9KEEPFB0001",
         "amount": 770000, "invoiceStatus": "CREATED", "soldDate": "2026-12-03"},
    ])
    await server.db.leads.insert_one({
        "leadId": "LD-SHIV-DV",
        "customerName": "shiv kumar yadav",
        "mobile": "9829490095",
        "interestedModel": "Turbo Max",
        "variant": "Maxx (FB)",
        "chassisNumber": "MD9EVDAD26L217086",
        "accountStatus": "Active",
        "currentStatus": "Booked",
    })

    listed = await client.get("/api/body-change-register", params={"month": "2026-12", "year": "2026"})
    assert listed.status_code == 200, listed.text
    rows = listed.json()["rows"]
    assert [r["chassis"] for r in rows] == ["MD9EVDAD26L217086"]
    row = rows[0]
    assert row["companyVariant"] == "Maxx (FB)"
    assert row["companyBodyType"] == "FB"
    assert row["customerVariant"] == "Maxx (DV220)"
    assert row["customerBodyType"] == "DV220"
    assert row["bodyChange"] == "FB → DV220"
    assert row["invoiceAmount"] == 855000
    assert row["leadId"] == "LD-SHIV-DV"
    # Register load records the Sold body and moves a live CRM file onto it.
    lead = await server.db.leads.find_one({"leadId": "LD-SHIV-DV"})
    assert lead["variant"] == "Maxx (DV220)"
    assert row["crmVariant"] == "Maxx (DV220)"

    sold = await server.db.oem_sold.find_one({"chassis": "MD9EVDAD26L217086"})
    assert sold["customerBilledVariant"] == "Maxx (DV220)"
    assert sold["oemCompanyVariant"] == "Maxx (FB)"

    kept = await oem_sync.list_body_change_register(server.db)
    assert all(r["chassis"] != "MD9KEEPFB0001" for r in kept)


@pytest.mark.asyncio
async def test_register_all_includes_october_conversion_and_skips_august_discount(client):
    await server.db.oem_sold.insert_many([
        {
            "chassis": "MD9OCTDV01",
            "invoiceNumber": "AF-OCT-DV",
            "customerName": "October DV",
            "soldDate": "2026-10-16",
            "model": "Turbo Max",
            "variant": "Maxx (FB)",
            "bodyType": "FB",
            "oemSkuKey": "turbo.maxx.fb",
            "updatedLoadBody": "FB",
            "exShowroom": 775000,
        },
        {
            "chassis": "MD9AUGKEEP",
            "invoiceNumber": "AF-AUG-KEEP",
            "customerName": "August discount",
            "soldDate": "2026-08-20",
            "model": "Turbo Max",
            "variant": "Maxx (PV)",
            "bodyType": "PV",
            "oemSkuKey": "turbo.maxx.pv",
            "updatedLoadBody": "PV",
            "exShowroom": 749000,
        },
        {
            "chassis": "MD9JUNKEEP",
            "invoiceNumber": "AF-JUN-KEEP",
            "customerName": "June PV",
            "soldDate": "2026-06-12",
            "model": "Turbo Max",
            "variant": "Maxx (PV)",
            "bodyType": "PV",
            "oemSkuKey": "turbo.maxx.pv",
            "updatedLoadBody": "PV",
            "exShowroom": 760000,
        },
    ])
    await server.db.oem_invoices.insert_many([
        {"invoiceNumber": "AF-OCT-DV", "chassis": "MD9OCTDV01",
         "amount": 824999, "invoiceStatus": "CREATED", "soldDate": "2026-10-16"},
        {"invoiceNumber": "AF-AUG-KEEP", "chassis": "MD9AUGKEEP",
         "amount": 766970, "invoiceStatus": "CREATED", "soldDate": "2026-08-20"},
        {"invoiceNumber": "AF-JUN-KEEP", "chassis": "MD9JUNKEEP",
         "amount": 760000, "invoiceStatus": "CREATED", "soldDate": "2026-06-12"},
    ])
    listed = await client.get("/api/body-change-register")
    assert listed.status_code == 200, listed.text
    rows = listed.json()["rows"]
    assert [r["chassis"] for r in rows] == ["MD9OCTDV01"]
    assert rows[0]["companyVariant"] == "Maxx (FB)"
    assert rows[0]["customerVariant"] == "Maxx (DV220)"
    assert rows[0]["invoiceAmount"] == 824999
    kept_aug = await server.db.oem_sold.find_one({"chassis": "MD9AUGKEEP"})
    kept_jun = await server.db.oem_sold.find_one({"chassis": "MD9JUNKEEP"})
    assert not kept_aug.get("customerBilledVariant")
    assert not kept_jun.get("customerBilledVariant")


@pytest.mark.asyncio
async def test_body_change_register_executive_forbidden(client):
    email = "exec.bodychange@euler.com"
    await server.client[os.environ["DB_NAME"]].users.delete_many({"email": email})
    created = await client.post("/api/auth/users", json={
        "email": email, "password": "euler@123", "name": "Exec", "role": "executive",
        "loginId": "exec.bodychange"})
    assert created.status_code == 200, created.text
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as ex:
        login = await ex.post("/api/auth/login", json={"email": email, "password": "euler@123"})
        assert login.status_code == 200, login.text
        ex.headers.update({"Authorization": f"Bearer {login.json()['token']}"})
        denied = await ex.get("/api/body-change-register")
        assert denied.status_code == 403
