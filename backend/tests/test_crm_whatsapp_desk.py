"""CRM WhatsApp desk.

CRM sees every customer conversation, can update a lead from that conversation,
and keeps only the bookings this login converts. Existing executive WhatsApp
scope, the lead register, price, and refunds stay closed to this role.
"""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "crmwhatsapp")
os.environ.setdefault("JWT_SECRET", "crm-whatsapp-secret")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import auth as authmod  # noqa: E402
import botspace as wa  # noqa: E402
import server  # noqa: E402

TURBO = ("Turbo Max", "Maxx (PV)")
CRM_EMAIL = "crm.desk@euler.com"
CRM_PW = "crmDesk#2026"
CRM_NAME = "Neha CRM"


@pytest_asyncio.fixture
async def client():
    await server.startup()
    await server.db.whatsapp_threads.delete_many({})
    await server.db.whatsapp_messages.delete_many({})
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
async def crm(client):
    await server.db.users.delete_many({"email": CRM_EMAIL})
    r = await client.post("/api/auth/users", json={
        "email": CRM_EMAIL, "password": CRM_PW, "name": CRM_NAME, "role": "crm",
        "loginId": "nehacrm"})
    assert r.status_code == 200, r.text
    assert r.json()["role"] == "crm"
    tok = await _token(CRM_EMAIL, CRM_PW)
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        c.headers.update({"Authorization": f"Bearer {tok}"})
        yield c


async def make_lead(c, mobile, name, executive="Amit"):
    r = await c.post("/api/leads", json={
        "customerName": name, "mobile": mobile, "interestedModel": TURBO[0],
        "variant": TURBO[1], "executive": executive})
    assert r.status_code == 200, r.text
    return r.json()["leadId"]


async def inbound(lead_id, text):
    lead = await server.db.leads.find_one({"leadId": lead_id})
    return await wa._store_message(
        lead, direction="inbound", kind="text", text=text,
        phone=lead["mobile"], status="received")


def test_crm_is_not_a_sales_or_money_role():
    assert "crm" in authmod.ALLOWED_ROLES
    assert "crm" not in authmod.SALES_ROLES
    assert "crm" not in authmod.MONEY_ROLES
    assert "crm" not in authmod.EXTERNAL_ROLES
    assert "executive" in authmod.SALES_ROLES
    assert authmod.crm_path_allowed("/api/leads") is False
    assert authmod.crm_path_allowed("/api/whatsapp/threads") is True
    assert authmod.crm_path_allowed("/api/leads/LD1/crm-update") is True
    assert authmod.external_path_allowed("oem_finance", "/api/leads") is False


@pytest.mark.asyncio
async def test_crm_login_needs_a_name(client):
    r = await client.post("/api/auth/users", json={
        "email": "crm.noname@euler.com", "password": CRM_PW, "name": "",
        "role": "crm", "loginId": "crmnoname"})
    assert r.status_code == 422


@pytest.mark.asyncio
async def test_crm_sees_another_executives_reply_and_cannot_open_the_register(client, crm):
    lid = await make_lead(client, "9700091001", "CRM Reply", executive="Amit")
    await inbound(lid, "Please call me")

    threads = (await crm.get("/api/whatsapp/threads")).json()
    assert lid in {t["leadId"] for t in threads["threads"]}
    assert (await crm.get("/api/leads")).status_code == 403
    assert (await crm.get("/api/executive/dashboard")).status_code == 403
    assert (await crm.get(f"/api/leads/{lid}/360")).status_code == 200

    silent = await make_lead(client, "9700091002", "No chat", executive="Amit")
    assert (await crm.get(f"/api/leads/{silent}")).status_code == 403


@pytest.mark.asyncio
async def test_a_reply_does_not_move_the_executive(client, crm):
    lid = await make_lead(client, "9700091003", "Stay Amit", executive="Amit")
    await inbound(lid, "Interested in Turbo")
    saved = await crm.put(f"/api/leads/{lid}/crm-update", json={
        "remarks": "Wants Turbo Max", "currentStatus": "Follow-up",
        "executive": CRM_NAME,
    })
    assert saved.status_code == 200, saved.text
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["executive"] == "Amit"
    assert lead["remarks"] == "Wants Turbo Max"
    assert lead["currentStatus"] == "Follow-up"


@pytest.mark.asyncio
async def test_crm_convert_assigns_this_login_and_keeps_the_previous_executive(client, crm):
    lid = await make_lead(client, "9700091004", "CRM Books", executive="Amit")
    await inbound(lid, "I will book today")
    booked = await crm.post(f"/api/leads/{lid}/convert-booking", json={
        "bookingAmount": 5000, "executive": "Amit", "paymentMode": "Cash"})
    assert booked.status_code == 200, booked.text
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["executive"] == CRM_NAME
    assert lead["previousExecutive"] == "Amit"
    assert lead["crmConvertedBy"] == CRM_NAME

    updated = await crm.put(f"/api/leads/{lid}/crm-update", json={
        "remarks": "Advance collected on WhatsApp", "financeRequired": "Yes"})
    assert updated.status_code == 200, updated.text
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["remarks"] == "Advance collected on WhatsApp"
    assert lead["executive"] == CRM_NAME

    paid = await crm.post(f"/api/leads/{lid}/payments", json={
        "amount": 1000, "paymentMode": "Cash"})
    assert paid.status_code == 200, paid.text

    assert (await crm.put(f"/api/leads/{lid}/price-structure", json={})).status_code == 403
    assert (await crm.post(f"/api/leads/{lid}/refund", json={
        "amount": 100, "paymentMode": "Cash"})).status_code == 403
    dash = (await crm.get("/api/crm/dashboard")).json()
    assert any(row["leadId"] == lid for row in dash["bookings"])


@pytest.mark.asyncio
async def test_someone_elses_booking_stays_with_that_executive(client, crm):
    lid = await make_lead(client, "9700091005", "Already booked", executive="Amit")
    assert (await client.post(f"/api/leads/{lid}/convert-booking", json={
        "bookingAmount": 2000, "executive": "Amit"})).status_code == 200
    await inbound(lid, "When is delivery?")

    assert (await crm.get(f"/api/leads/{lid}/360")).status_code == 200
    blocked = await crm.put(f"/api/leads/{lid}/crm-update", json={"remarks": "Asked about delivery"})
    assert blocked.status_code == 409
    pay = await crm.post(f"/api/leads/{lid}/payments", json={"amount": 500, "paymentMode": "Cash"})
    assert pay.status_code == 403
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["executive"] == "Amit"


@pytest.mark.asyncio
async def test_executive_whatsapp_scope_is_unchanged(client):
    mine = await make_lead(client, "9700091006", "Mine", executive="Executive")
    other = await make_lead(client, "9700091007", "Other", executive="Sanjay")
    await inbound(mine, "mine")
    await inbound(other, "not mine")
    tok = await _token("executive@euler.com", "euler@123")
    hdr = {"Authorization": f"Bearer {tok}"}
    threads = (await client.get("/api/whatsapp/threads", headers=hdr)).json()
    ids = {t["leadId"] for t in threads["threads"]}
    assert mine in ids
    assert other not in ids
    assert (await client.get("/api/leads", headers=hdr)).status_code == 200
    assert (await client.get("/api/crm/dashboard", headers=hdr)).status_code == 403


@pytest.mark.asyncio
async def test_staff_register_accepts_crm_without_adding_an_executive(client):
    """Staff & Reports can record a CRM person. That name stays off the executive roster."""
    assert "crm" in server.STAFF_ROLES
    before = set((await client.get("/api/masters")).json().get("executives") or [])
    created = await client.post("/api/staff", json={
        "name": "Neha CRM Desk", "mobile": "9811107788", "role": "crm"})
    assert created.status_code == 200, created.text
    row = created.json()
    assert row["role"] == "crm"
    assert row["reports"] == []
    listed = (await client.get("/api/staff")).json()
    assert any(s["staffId"] == row["staffId"] and s["role"] == "crm" for s in listed)
    executives = set((await client.get("/api/masters")).json().get("executives") or [])
    assert "Neha CRM Desk" not in executives
    assert executives == before
    lead = await make_lead(client, "9700091099", "CRM Held", executive="Neha CRM Desk")
    renamed = await client.put(f"/api/staff/{row['staffId']}", json={
        "name": "Neha Renamed", "role": "crm"})
    assert renamed.status_code == 409
    assert "orphan" in renamed.json()["detail"]
    still = await server.db.leads.find_one({"leadId": lead})
    assert still["executive"] == "Neha CRM Desk"
    await server.db.leads.update_one({"leadId": lead}, {"$set": {"executive": "Amit"}})
    await client.delete(f"/api/staff/{row['staffId']}")
    gone = (await client.get("/api/staff")).json()
    assert all(s["staffId"] != row["staffId"] for s in gone)
