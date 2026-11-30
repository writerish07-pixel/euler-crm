"""Lead Register executive filter (Field scoreboard → /leads?executive=)."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "lead_executive_filter_tests")
os.environ.setdefault("JWT_SECRET", "lead-executive-filter-secret-32ch!")
os.environ.setdefault("OWNER_PASSWORD", "euler@123")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import auth as authmod  # noqa: E402
import server  # noqa: E402


@pytest_asyncio.fixture
async def client():
    await server.startup()
    for email, name, role in (
        ("owner@euler.com", "Owner", "owner"),
        ("asm@euler.com", "ASM", "asm"),
        ("executive@euler.com", "Amit", "executive"),
    ):
        existing = await server.db.users.find_one({"email": email})
        if existing:
            await server.db.users.update_one(
                {"email": email},
                {"$set": {"passwordHash": authmod.hash_password("euler@123"),
                          "role": role, "name": name}},
            )
        else:
            await server.db.users.insert_one({
                "userId": f"u-{role}",
                "email": email,
                "passwordHash": authmod.hash_password("euler@123"),
                "name": name,
                "role": role,
                "createdAt": "2026-01-01T00:00:00+00:00",
            })
    await server.db.leads.delete_many({})
    await server.db.leads.insert_many([
        {
            "leadId": "LD2600EXEC1",
            "customerName": "Amit Customer",
            "mobile": "9000000001",
            "executive": "Amit",
            "interestedModel": "Turbo",
            "variant": "Maxx",
            "currentStatus": "Booked",
            "accountStatus": "Active",
            "createdDate": "2026-11-01",
            "bookingDate": "2026-11-02",
            "customerOutstanding": 0,
        },
        {
            "leadId": "LD2600EXEC2",
            "customerName": "Devang Customer",
            "mobile": "9000000002",
            "executive": "Devang",
            "interestedModel": "HiLoad",
            "variant": "Cargo",
            "currentStatus": "Booked",
            "accountStatus": "Active",
            "createdDate": "2026-11-01",
            "bookingDate": "2026-11-03",
            "customerOutstanding": 0,
        },
    ])
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


async def _login(c, email):
    r = await c.post("/api/auth/login", json={"email": email, "password": "euler@123"})
    assert r.status_code == 200, r.text
    c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})


@pytest.mark.asyncio
async def test_owner_filters_lead_register_by_executive(client):
    await _login(client, "owner@euler.com")
    all_rows = (await client.get("/api/leads")).json()
    assert {r["leadId"] for r in all_rows} >= {"LD2600EXEC1", "LD2600EXEC2"}

    amit = (await client.get("/api/leads", params={"executive": "Amit"})).json()
    assert [r["leadId"] for r in amit] == ["LD2600EXEC1"]
    assert all(r["executive"] == "Amit" for r in amit)

    # Case / spacing fold matches cancellations filter.
    folded = (await client.get("/api/leads", params={"executive": " amit "})).json()
    assert [r["leadId"] for r in folded] == ["LD2600EXEC1"]


@pytest.mark.asyncio
async def test_field_asm_can_filter_by_executive(client):
    await _login(client, "asm@euler.com")
    rows = (await client.get("/api/leads", params={"executive": "Devang"})).json()
    assert [r["leadId"] for r in rows] == ["LD2600EXEC2"]
    # Field view still strips money — filter must not change that.
    assert "customerOutstanding" not in rows[0]
    assert "customerPayable" not in rows[0]


@pytest.mark.asyncio
async def test_executive_filter_still_scoped_to_own_leads(client):
    await _login(client, "executive@euler.com")
    # Amit cannot widen to Devang via the query param.
    rows = (await client.get("/api/leads", params={"executive": "Devang"})).json()
    assert rows == []
    own = (await client.get("/api/leads", params={"executive": "Amit"})).json()
    assert [r["leadId"] for r in own] == ["LD2600EXEC1"]
