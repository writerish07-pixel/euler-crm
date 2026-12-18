"""Cancelled deal with a finance DO: reverse the DO on the finance file.

A cash or NEFT refund is the wrong book entry when the money still sitting on
the lead is a finance delivery order. DO reverse takes that commitment off the
customer ledger and shrinks the finance file, without reopening outstanding.
"""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "do_reverse_refund")
os.environ.setdefault("JWT_SECRET", "do-reverse-secret")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import commercial as ce  # noqa: E402
import server  # noqa: E402

OWNER_EMAIL = "do-reverse-owner@euler.com"
OWNER_PASSWORD = "do-reverse-pass"
AUTH_DB = server.db


@pytest_asyncio.fixture
async def client(monkeypatch):
    isolated = server.client["do_reverse_isolated"]
    monkeypatch.setattr(server, "db", isolated)
    await server.startup()
    await AUTH_DB.users.update_one(
        {"email": OWNER_EMAIL},
        {"$set": {"email": OWNER_EMAIL, "name": "DO Reverse Owner", "role": "owner",
                  "userId": "do-reverse-owner",
                  "passwordHash": server.authmod.hash_password(OWNER_PASSWORD)}},
        upsert=True)

    async def noop_sync(*_a, **_k):
        return {"ok": True, "operation": "skipped"}

    monkeypatch.setattr(server, "sheet_sync", noop_sync)
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


async def _paid_with_do(client, mobile):
    r = await client.post("/api/leads", json={
        "customerName": f"DO Cancel {mobile[-4:]}", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)", "executive": "Amit",
        "leadSource": "Walk-in"})
    assert r.status_code == 200, r.text
    lid = r.json()["leadId"]
    pv = await client.get(f"/api/leads/{lid}/price-preview")
    assert pv.json().get("found"), pv.text
    await client.put(f"/api/leads/{lid}/price-structure", json=pv.json()["priceStructure"])
    r = await client.post(f"/api/leads/{lid}/convert-booking", json={
        "bookingDate": "2026-12-01", "bookingAmount": 1000, "paymentMode": "Cash",
        "financeRequired": "Yes", "exchangeRequired": "No"})
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": lid})
    due = ce.num(lead.get("customerOutstanding"))
    do_amount = ce.round2(max(1000.0, due - 5000.0)) if due > 6000 else ce.round2(due)
    cash = ce.round2(due - do_amount)
    if cash > 0.01:
        paid = await client.post(f"/api/leads/{lid}/payments", json={
            "amount": cash, "paymentMode": "NEFT", "date": "2026-12-02",
            "paymentReference": f"UTR-{mobile[-4:]}"})
        assert paid.status_code == 200, paid.text
    fin = await client.post(f"/api/leads/{lid}/payments", json={
        "amount": do_amount, "paymentMode": "Finance", "date": "2026-12-03",
        "financerName": "Shriram"})
    assert fin.status_code == 200, fin.text
    file_number = fin.json().get("financeFileNumber")
    assert file_number
    return lid, do_amount, cash, file_number


@pytest.mark.asyncio
async def test_cancelled_do_can_be_reversed_then_customer_cash_refunded(client):
    lid, do_amount, cash, file_number = await _paid_with_do(client, "9711000001")
    before = (await client.get(f"/api/leads/{lid}/refund-position")).json()
    assert before["financeDos"] == []

    live = await client.post(f"/api/leads/{lid}/refund", json={
        "amount": do_amount, "paymentMode": "DO reverse", "date": "2026-12-10",
        "financeFileNumber": file_number})
    assert live.status_code == 422, live.text

    cancelled = await client.post(f"/api/leads/{lid}/cancel", json={
        "cancelReason": "Not reachable", "cancelDate": "2026-12-08"})
    assert cancelled.status_code == 200, cancelled.text

    pos = (await client.get(f"/api/leads/{lid}/refund-position")).json()
    assert pos["dealCancelled"] is True
    assert pos["doHeld"] == do_amount
    assert pos["customerHeld"] == ce.round2(pos["excessReceived"] - do_amount)
    assert pos["customerHeld"] >= cash
    assert pos["financeDos"][0]["financeFileNumber"] == file_number

    too_much = await client.post(f"/api/leads/{lid}/refund", json={
        "amount": do_amount + 1, "paymentMode": "DO reverse", "date": "2026-12-10",
        "financeFileNumber": file_number})
    assert too_much.status_code == 422

    rev = await client.post(f"/api/leads/{lid}/refund", json={
        "amount": do_amount, "paymentMode": "DO reverse", "date": "2026-12-10",
        "financeFileNumber": file_number, "reference": "DO-REV-1"})
    assert rev.status_code == 200, rev.text
    body = rev.json()
    assert body["refund"]["entryType"] == "DoReverse"
    assert body["refund"]["financeFileNumber"] == file_number
    assert body["refund"]["financerName"] == "Shriram"
    assert body["doHeld"] == 0
    assert body["excessReceived"] == body["customerHeld"]
    assert body["customerHeld"] >= cash
    assert body["refundedAmount"] == do_amount

    lead = await server.db.leads.find_one({"leadId": lid})
    assert ce.num(lead.get("customerOutstanding")) == 0
    assert ce.num(lead.get("refundedAmount")) == do_amount
    # DO reverse is not a customer cash refund — Lead Register must not show it as "refunded"
    # on a live rebooked file (Epic cancel → reverse → rebill).
    assert ce.num(lead.get("customerRefundedAmount") or 0) == 0.0
    fin = await server.db.finance.find_one({"fileNumber": file_number})
    assert ce.num(fin.get("sanctionedAmount")) == 0

    customer_left = ce.num(body["customerHeld"])
    if customer_left > 0.01:
        cash_back = await client.post(f"/api/leads/{lid}/refund", json={
            "amount": customer_left, "paymentMode": "NEFT", "date": "2026-12-10",
            "reference": "UTR-REFUND-1"})
        assert cash_back.status_code == 200, cash_back.text
        assert cash_back.json()["excessReceived"] == 0

    queue = (await client.get("/api/accounts/dashboard")).json()
    ids = [r["leadId"] for r in queue.get("cancelledRefundQueue") or []]
    assert lid not in ids


@pytest.mark.asyncio
async def test_do_reverse_blocked_after_financer_disbursement(client):
    lid, do_amount, _cash, file_number = await _paid_with_do(client, "9711000002")
    cancelled = await client.post(f"/api/leads/{lid}/cancel", json={
        "cancelReason": "Not reachable", "cancelDate": "2026-12-08"})
    assert cancelled.status_code == 200, cancelled.text
    paid = await client.post(f"/api/finance/{file_number}/receipt", json={
        "amount": do_amount, "date": "2026-12-09", "reference": "FIN-DISB-1"})
    assert paid.status_code == 200, paid.text
    rev = await client.post(f"/api/leads/{lid}/refund", json={
        "amount": do_amount, "paymentMode": "DO reverse", "date": "2026-12-10",
        "financeFileNumber": file_number})
    assert rev.status_code == 422, rev.text
    assert "disbursed" in rev.json()["detail"]
    lead = await server.db.leads.find_one({"leadId": lid})
    assert ce.num(lead.get("customerOutstanding")) == 0
    assert ce.num(lead.get("excessReceived")) >= ce.round2(do_amount + _cash)


@pytest.mark.asyncio
async def test_deleting_do_reverse_restores_the_finance_file(client):
    lid, do_amount, _cash, file_number = await _paid_with_do(client, "9711000003")
    await client.post(f"/api/leads/{lid}/cancel", json={
        "cancelReason": "Not reachable", "cancelDate": "2026-12-08"})
    rev = await client.post(f"/api/leads/{lid}/refund", json={
        "amount": do_amount, "paymentMode": "DO reverse", "date": "2026-12-10",
        "financeFileNumber": file_number})
    assert rev.status_code == 200, rev.text
    receipt = rev.json()["refund"]["receiptNumber"]
    deleted = await client.delete(f"/api/payments/{receipt}")
    assert deleted.status_code == 200, deleted.text
    fin = await server.db.finance.find_one({"fileNumber": file_number})
    assert ce.num(fin.get("sanctionedAmount")) == do_amount
    pos = (await client.get(f"/api/leads/{lid}/refund-position")).json()
    assert pos["doHeld"] == do_amount
    lead = await server.db.leads.find_one({"leadId": lid})
    assert ce.num(lead.get("customerOutstanding")) == 0
