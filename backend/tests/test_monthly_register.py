"""Monthly register, OEM volume extras, export gate, OEM finance seed login."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "monthlyregister")
os.environ.setdefault("JWT_SECRET", "monthly-register-secret")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import auth as authmod  # noqa: E402
import period as periodmod  # noqa: E402
import server  # noqa: E402

TURBO = ("Turbo Max", "Maxx (PV)")
OEM_EMAIL = "monthly.oem@euler.com"
OEM_PW = "oemDesk#2026"


@pytest_asyncio.fixture
async def client():
    await server.startup()
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login",
                         json={"email": "owner@euler.com", "password": "euler@123"})
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


async def _token(email, password):
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": email, "password": password})
        assert r.status_code == 200, r.text
        return r.json()["token"]


@pytest_asyncio.fixture
async def oem(client):
    await server.db.users.delete_many({"email": OEM_EMAIL})
    r = await client.post("/api/auth/users", json={
        "email": OEM_EMAIL, "password": OEM_PW, "name": "Monthly OEM Desk",
        "role": "oem_finance"})
    assert r.status_code == 200, r.text
    tok = await _token(OEM_EMAIL, OEM_PW)
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        c.headers.update({"Authorization": f"Bearer {tok}"})
        yield c


@pytest_asyncio.fixture
async def exec_client(client):
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login",
                         json={"email": "executive@euler.com", "password": "euler@123"})
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


_seq = {"n": 0}


def next_mobile():
    _seq["n"] += 1
    return str(9544300000 + _seq["n"])


async def make_lead(c, name, *, created="2026-03-10", executive="Amit"):
    r = await c.post("/api/leads", json={
        "customerName": name, "mobile": next_mobile(),
        "interestedModel": TURBO[0], "variant": TURBO[1], "executive": executive,
        "createdDate": created})
    assert r.status_code == 200, r.text
    return r.json()["leadId"]


@pytest.mark.asyncio
async def test_seeded_oem_finance_login_exists(client):
    row = await server.db.users.find_one({"email": "oemfinance@euler.com"})
    assert row is not None
    assert row["role"] == "oem_finance"
    tok = await _token("oemfinance@euler.com", "euler@123")
    assert tok


@pytest.mark.asyncio
async def test_oem_finance_user_does_not_need_staff_name(client):
    await server.db.users.delete_many({"email": "outside.oem@euler.com"})
    r = await client.post("/api/auth/users", json={
        "email": "outside.oem@euler.com", "password": "oemOut#2026",
        "role": "oem_finance", "loginId": "oemdesk"})
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "oemdesk"
    assert r.json()["role"] == "oem_finance"


@pytest.mark.asyncio
async def test_monthly_register_counts_leads_bookings_by_month(client):
    ym = periodmod.utc_month()
    other = "2025-01-15"
    await make_lead(client, "Monthly Now", created=f"{ym}-05")
    await make_lead(client, "Monthly Old", created=other)

    all_rows = (await client.get("/api/leads", params={"followup": True})).json()
    now_rows = (await client.get("/api/leads", params={"month": ym, "followup": True})).json()
    year_rows = (await client.get("/api/leads", params={"year": "2025", "followup": True})).json()
    assert any(r["customerName"] == "Monthly Now" for r in now_rows)
    assert not any(r["customerName"] == "Monthly Old" for r in now_rows)
    assert any(r["customerName"] == "Monthly Old" for r in year_rows)
    assert any(r["customerName"] == "Monthly Now" for r in all_rows)

    d = (await client.get("/api/reports/monthly", params={"month": ym})).json()
    assert d["period"]["kind"] == "month"
    assert d["selected"]["leads"]["count"] >= 1
    assert d["mtd"]["leads"]["count"] >= 1
    assert d["ytd"]["leads"]["count"] >= 1
    assert d["focusYear"] == ym[:4]
    assert len(d["byMonth"]) == 12
    assert d["byMonth"][0]["month"] == f"{ym[:4]}-01"


@pytest.mark.asyncio
async def test_monthly_scoreboard_splits_executives_by_month(client):
    await server.db.leads.insert_many([
        {
            "leadId": "LD26SB1", "customerName": "Amit Sept", "executive": "Scoreboard Amit",
            "createdDate": "2026-09-02", "bookingDate": "2026-09-10",
            "currentStatus": "Booked", "accountStatus": "Active", "mobile": "9000000001",
        },
        {
            "leadId": "LD26SB2", "customerName": "Rahul Sept", "executive": "Scoreboard Rahul",
            "createdDate": "2026-09-03", "currentStatus": "New", "accountStatus": "Active",
            "mobile": "9000000002",
        },
        {
            "leadId": "LD26SB3", "customerName": "Amit Oct", "executive": "Scoreboard Amit",
            "createdDate": "2026-10-02", "deliveryDate": "2026-10-20",
            "deliveryStatus": "Delivered", "currentStatus": "Delivered",
            "bookingDate": "2026-10-08", "accountStatus": "Active", "mobile": "9000000003",
        },
    ])
    sept = (await client.get("/api/reports/monthly", params={"month": "2026-09"})).json()
    board = {r["executive"]: r for r in sept["byExecutive"]}
    assert board["Scoreboard Amit"]["leads"] == 1
    assert board["Scoreboard Amit"]["bookings"] == 1
    assert board["Scoreboard Amit"]["deliveries"] == 0
    assert board["Scoreboard Rahul"]["leads"] == 1
    assert board["Scoreboard Rahul"]["bookings"] == 0
    octb = (await client.get("/api/reports/monthly", params={"month": "2026-10"})).json()
    board2 = {r["executive"]: r for r in octb["byExecutive"]}
    assert board2["Scoreboard Amit"]["leads"] == 1
    assert board2["Scoreboard Amit"]["bookings"] == 1
    assert board2["Scoreboard Amit"]["deliveries"] == 1
    assert "Scoreboard Rahul" not in board2
    light = (await client.get("/api/reports/scoreboard", params={"month": "2026-09"})).json()
    assert "selected" not in light
    assert "byMonth" not in light
    light_board = {r["executive"]: r for r in light["byExecutive"]}
    assert light_board["Scoreboard Amit"]["leads"] == 1
    assert light_board["Scoreboard Amit"]["bookings"] == 1
    assert light_board["Scoreboard Rahul"]["leads"] == 1


@pytest.mark.asyncio
async def test_executive_opens_monthly_own_leads_not_export(exec_client, client):
    ym = periodmod.utc_month()
    before_exec = (await exec_client.get("/api/reports/monthly", params={"month": ym})).json()
    before_owner = (await client.get("/api/reports/monthly", params={"month": ym})).json()
    await make_lead(client, "Exec Own MTD", created=f"{ym}-05", executive="Executive")
    await make_lead(client, "Other Exec MTD", created=f"{ym}-05", executive="Sanjay")
    after_exec = (await exec_client.get("/api/reports/monthly", params={"month": ym})).json()
    after_owner = (await client.get("/api/reports/monthly", params={"month": ym})).json()
    assert after_exec["selected"]["leads"]["count"] == before_exec["selected"]["leads"]["count"] + 1
    assert after_owner["selected"]["leads"]["count"] == before_owner["selected"]["leads"]["count"] + 2
    assert after_exec["scope"]["kind"] == "own"
    board = (await exec_client.get("/api/reports/scoreboard", params={"month": ym})).json()
    assert board["scope"]["kind"] == "own"
    assert "payments" in after_exec["selected"]
    assert "earnings" not in after_exec["selected"]
    assert "scheme" not in after_exec["selected"]
    assert "extraIncome" not in after_exec["selected"]
    assert (await exec_client.get("/api/export")).status_code == 403


@pytest.mark.asyncio
async def test_field_opens_monthly_volume_only_not_export(client):
    tok = await _token("asm@euler.com", "euler@123")
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        c.headers.update({"Authorization": f"Bearer {tok}"})
        r = await c.get("/api/reports/monthly")
        assert r.status_code == 200, r.text
        d = r.json()
        assert d["scope"]["kind"] == "field"
        assert "leads" in d["selected"]
        assert "bookings" in d["selected"]
        assert "deliveries" in d["selected"]
        assert "finance" in d["selected"]
        assert "payments" not in d["selected"]
        assert "scheme" not in d["selected"]
        assert "earnings" not in d["selected"]
        assert "extraIncome" not in d["selected"]
        assert (await c.get("/api/export")).status_code == 403


@pytest.mark.asyncio
async def test_accounts_can_open_monthly_not_export(client):
    tok = await _token("accounts@euler.com", "euler@123")
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        c.headers.update({"Authorization": f"Bearer {tok}"})
        assert (await c.get("/api/reports/monthly")).status_code == 200
        assert (await c.get("/api/export")).status_code == 403


@pytest.mark.asyncio
async def test_oem_monthly_is_allowlisted_and_has_no_contacts(client, oem):
    r = await oem.get("/api/reports/oem-monthly")
    assert r.status_code == 200, r.text
    d = r.json()
    body = r.text.lower()
    assert "mobile" not in body
    assert "village" not in body
    assert "customeroutstanding" not in body
    assert "dealermargin" not in body
    assert "extraincome" not in body
    assert "earnings" not in d["selected"]
    assert "scheme" not in d["selected"]
    assert "payments" not in d["selected"]
    assert "leads" in d["selected"]
    assert "bookings" in d["selected"]
    assert "deliveries" in d["selected"]
    assert "finance" in d["selected"]
    assert (await oem.get("/api/reports/monthly")).status_code == 403
    assert (await oem.get("/api/reports/scoreboard")).status_code == 403
    assert (await oem.get("/api/leads")).status_code == 403


@pytest.mark.asyncio
async def test_oem_finance_month_filter_does_not_leak(client, oem):
    r = await oem.get("/api/reports/oem-finance", params={"month": periodmod.utc_month()})
    assert r.status_code == 200, r.text
    d = r.json()
    assert d["period"]["kind"] == "month"
    for row in d["files"]:
        assert "mobile" not in row


@pytest.mark.asyncio
async def test_lead_register_this_month_all_status_uses_event_dates(client):
    """status=all + month must use booking/delivery day, not createdDate.

    Mirrors live Kamal (created Sep, delivered Dec) and Epic (created Oct,
    rebooked Dec) missing from Lead Register This month while OEM Billing
    still listed them.
    """
    await server.db.leads.insert_many([
        {
            "leadId": "LD26KAMALREG", "customerName": "Kamal Register",
            "mobile": "9001018526", "executive": "Amit",
            "interestedModel": TURBO[0], "variant": TURBO[1],
            "createdDate": "2026-09-07", "bookingDate": "2026-12-14",
            "deliveryDate": "2026-12-14", "deliveryStatus": "Delivered",
            "currentStatus": "Delivered", "accountStatus": "Active",
            "customerPayable": 795000, "customerOutstanding": 0,
        },
        {
            "leadId": "LD26EPICREG", "customerName": "Epic Register",
            "mobile": "7240440014", "executive": "Ganesh",
            "interestedModel": TURBO[0], "variant": "Maxx (DV220)",
            "createdDate": "2026-10-25", "bookingDate": "2026-12-18",
            "soldDate": "2026-12-18", "currentStatus": "Booked",
            "accountStatus": "Active", "cancelCount": 1,
            "customerPayable": 845000, "customerOutstanding": 834000,
        },
    ])
    # Default UI tab sends status=all (not an omitted status).
    kamal = (await client.get("/api/leads", params={
        "q": "Kamal Register", "status": "all", "month": "2026-12",
    })).json()
    epic = (await client.get("/api/leads", params={
        "q": "Epic Register", "status": "all", "month": "2026-12",
    })).json()
    assert [r["leadId"] for r in kamal] == ["LD26KAMALREG"]
    assert [r["leadId"] for r in epic] == ["LD26EPICREG"]
    # Outside December they stay hidden.
    assert (await client.get("/api/leads", params={
        "q": "Kamal Register", "status": "all", "month": "2026-11",
    })).json() == []
