"""Dealer Trade Advance — tranche register, FIFO consume on Finance receipts,
day-25 / ₹10L WhatsApp gates, and 10:30 IST daily slot. Existing finance /
payment / morning+EOD WhatsApp paths must keep working.
"""
from __future__ import annotations

import os
import sys
from datetime import date, datetime, timedelta

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "trade_advance_test")
os.environ.setdefault("JWT_SECRET", "trade-advance-secret-ok")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import botspace as wa  # noqa: E402
import commercial as ce  # noqa: E402
import server  # noqa: E402
import trade_advance as ta  # noqa: E402

OWNER_EMAIL = "ta-owner@euler.com"
OWNER_PASSWORD = "ta-owner-pass"
AUTH_DB = server.db


@pytest_asyncio.fixture
async def client(monkeypatch):
    isolated = server.client["trade_advance_isolated"]
    monkeypatch.setattr(server, "db", isolated)
    await server.startup()
    await AUTH_DB.users.update_one(
        {"email": OWNER_EMAIL},
        {"$set": {"email": OWNER_EMAIL, "name": "TA Owner", "role": "owner",
                  "userId": "ta-owner",
                  "passwordHash": server.authmod.hash_password(OWNER_PASSWORD)}},
        upsert=True)

    async def noop_sync(*a, **k):
        return {"ok": True, "operation": "skipped"}

    monkeypatch.setattr(server, "sheet_sync", noop_sync)
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


def test_due_on_is_drawn_plus_30():
    assert ta.due_on("2026-11-01") == "2026-12-01"
    assert ta.days_since_drawn("2026-11-01", "2026-11-26") == 25
    assert ta.DAY25_ALERT == 25
    assert ta.LOW_BALANCE_RS == 1_000_000.0


def test_slots_due_ta_at_1030_ist_not_before():
    before = datetime(2026, 11, 26, 10, 29, tzinfo=wa.IST)
    assert "ta" not in wa.slots_due(before)
    at = datetime(2026, 11, 26, 10, 30, tzinfo=wa.IST)
    assert "ta" in wa.slots_due(at)
    # Morning exec stays at 08:00 — TA must not ride that slot.
    morning = datetime(2026, 11, 26, 8, 30, tzinfo=wa.IST)
    assert wa.slots_due(morning) == ["morning"]


@pytest.mark.asyncio
async def test_create_consume_fifo_and_release(client):
    drawn = (date.today() - timedelta(days=2)).isoformat()
    r = await client.post("/api/trade-advances", json={
        "financer": "Shriram", "amount": 1_000_000, "drawnOn": drawn,
    })
    assert r.status_code == 200, r.text
    t1 = r.json()
    assert t1["balance"] == 1_000_000
    assert t1["dueOn"] == ta.due_on(drawn)

    r2 = await client.post("/api/trade-advances", json={
        "financer": "Shriram", "amount": 500_000, "drawnOn": date.today().isoformat(),
    })
    assert r2.status_code == 200, r2.text

    # FIFO: first tranche consumed first.
    res = await ta.consume_for_finance(
        financer="Shriram", amount=200_000, lead_id="LDTA1",
        receipt_number="RC-TA-1", customer_name="Test")
    assert res["adjusted"] == 200_000
    assert res["splits"][0]["trancheId"] == t1["trancheId"]

    open_rows = await ta.list_open("Shriram")
    by_id = {x["trancheId"]: x for x in open_rows}
    assert by_id[t1["trancheId"]]["balance"] == 800_000
    assert by_id[r2.json()["trancheId"]]["balance"] == 500_000

    released = await ta.release_for_receipt("RC-TA-1")
    assert released == 200_000
    open_rows = await ta.list_open("Shriram")
    by_id = {x["trancheId"]: x for x in open_rows}
    assert by_id[t1["trancheId"]]["balance"] == 1_000_000


async def _booked_lead(client, mobile):
    r = await client.post("/api/leads", json={
        "customerName": f"TA {mobile[-4:]}", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)", "executive": "Amit",
        "leadSource": "Walk-in"})
    assert r.status_code == 200, r.text
    lid = r.json()["leadId"]
    pv = await client.get(f"/api/leads/{lid}/price-preview")
    assert pv.json().get("found"), pv.text
    await client.put(f"/api/leads/{lid}/price-structure", json=pv.json()["priceStructure"])
    r = await client.post(f"/api/leads/{lid}/convert-booking", json={
        "bookingDate": "2026-08-09", "bookingAmount": 1000, "paymentMode": "Cash",
        "financeRequired": "Yes", "exchangeRequired": "No"})
    assert r.status_code == 200, r.text
    return lid


@pytest.mark.asyncio
async def test_finance_payment_auto_deducts_ta(client):
    drawn = date.today().isoformat()
    r = await client.post("/api/trade-advances", json={
        "financer": "Cholamandalam", "amount": 2_000_000, "drawnOn": drawn,
    })
    assert r.status_code == 200, r.text
    tranche_id = r.json()["trancheId"]

    lid = await _booked_lead(client, "9811100001")

    pay = await client.post(f"/api/leads/{lid}/payments", json={
        "amount": 150000, "paymentMode": "Finance", "date": drawn,
        "financerName": "Cholamandalam", "narration": "TA test finance",
        "allowExcess": True,
    })
    assert pay.status_code == 200, pay.text
    body = pay.json()
    assert ce.num(body.get("tradeAdvanceAdjusted")) == 150000
    assert body.get("tradeAdvanceTrancheId") == tranche_id

    open_rows = await ta.list_open("Cholamandalam")
    assert open_rows[0]["balance"] == 1_850_000
    assert open_rows[0]["consumed"] == 150000

    # Customer payable path still recorded the Finance receipt.
    assert body["paymentMode"] == "Finance"
    assert ce.num(body["amount"]) == 150000

    # Delete releases TA without breaking payment delete.
    rn = body["receiptNumber"]
    deleted = await client.delete(f"/api/payments/{rn}")
    assert deleted.status_code == 200, deleted.text
    open_rows = await ta.list_open("Cholamandalam")
    assert open_rows[0]["balance"] == 2_000_000


@pytest.mark.asyncio
async def test_repay_closes_tranche(client):
    r = await client.post("/api/trade-advances", json={
        "financer": "Mahindra", "amount": 100000, "drawnOn": date.today().isoformat(),
    })
    tid = r.json()["trancheId"]
    await ta.consume_for_finance(financer="Mahindra", amount=40000,
                                 receipt_number="RC-REP-1", lead_id="LDx")
    rep = await client.post(f"/api/trade-advances/{tid}/repay", json={"amount": 60000})
    assert rep.status_code == 200, rep.text
    assert rep.json()["status"] == "Closed"
    assert rep.json()["balance"] == 0
    assert await ta.list_open("Mahindra") == []


@pytest.mark.asyncio
async def test_whatsapp_one_message_all_open_tas(client, monkeypatch):
    """Daily slot: one ta_daily per recipient listing every open tranche."""
    today = date.today()
    # Isolate from leftover tranches created by earlier tests on this DB.
    await server.db.trade_advances.delete_many({})
    await client.post("/api/trade-advances", json={
        "financer": "Shriram", "amount": 5_000_000,
        "drawnOn": (today - timedelta(days=26)).isoformat(),
    })
    await client.post("/api/trade-advances", json={
        "financer": "Cholamandalam", "amount": 800_000,
        "drawnOn": today.isoformat(),
    })
    # Day-25 on first; low-balance on second (< ₹10L).
    await server.db.staff.delete_many({})
    await server.db.staff.insert_one({
        "staffId": "ST-TA-OWNER", "name": "TA Owner", "role": "owner",
        "mobile": "9812347777", "status": "Active", "whatsappOptIn": True,
        "reports": ["owner_eod"],
    })
    await server.db.settings.update_one(
        {"_id": "botspace"},
        {"$set": {"financeManagerMobile": "9812348888", "apiKey": "k", "channelId": "c",
                  "enabled": True}},
        upsert=True)

    sends = []

    async def fake_send(staff, kind, variables, text, body_text=""):
        sends.append({
            "mobile": wa.digits10(staff.get("mobile")),
            "kind": kind, "variables": variables, "text": text,
        })
        return {"ok": True, "templateId": kind}

    monkeypatch.setattr(wa, "_send_report", fake_send)
    await server.db.settings.delete_one({"_id": f"report_ta_{wa.today_ist()}"})
    res = await wa.run_daily_reports("ta", force=True)
    assert res.get("ok") is True

    daily = [s for s in sends if s["kind"] == "ta_daily"]
    day25 = [s for s in sends if s["kind"] == "ta_day25"]
    low = [s for s in sends if s["kind"] == "ta_low"]

    # One daily message per recipient (owner + finance manager), both listing all TAs.
    assert len(daily) == 2
    summary = daily[0]["variables"][1]
    assert "Shriram" in summary and "Cholamandalam" in summary
    assert daily[0]["mobile"] != daily[1]["mobile"]

    assert day25, "day-25 alert expected for 26-day-old tranche"
    assert all(s["variables"][0] == "Shriram" for s in day25)
    assert low, "low-balance alert expected for ₹8L tranche"
    assert all(s["variables"][0] == "Cholamandalam" for s in low)

    # Idempotent: second run same day does not re-send.
    sends.clear()
    res2 = await wa.run_daily_reports("ta", force=False)
    assert res2.get("alreadySent") or len(sends) == 0

    # Day-25 / low flags only stamp after a successful send.
    shri = await server.db.trade_advances.find_one({"financer": "Shriram"})
    chola = await server.db.trade_advances.find_one({"financer": "Cholamandalam"})
    assert shri.get("whatsappDay25SentOn")
    assert chola.get("whatsappLowBalanceSentOn")


@pytest.mark.asyncio
async def test_failed_day25_stays_eligible(client, monkeypatch):
    """If every day-25 send fails, do not stamp — next day's cron can retry."""
    await server.db.trade_advances.delete_many({})
    today = date.today()
    await client.post("/api/trade-advances", json={
        "financer": "Shriram", "amount": 2_000_000,
        "drawnOn": (today - timedelta(days=26)).isoformat(),
    })
    await server.db.staff.delete_many({})
    await server.db.staff.insert_one({
        "staffId": "ST-TA-FAIL", "name": "Fail Owner", "role": "owner",
        "mobile": "9812341111", "status": "Active", "whatsappOptIn": True,
        "reports": ["owner_eod"],
    })
    await server.db.settings.update_one(
        {"_id": "botspace"},
        {"$set": {"apiKey": "k", "channelId": "c", "enabled": True}},
        upsert=True)

    async def always_fail(*a, **k):
        return {"ok": False, "error": "template not found"}

    monkeypatch.setattr(wa, "_send_report", always_fail)
    await server.db.settings.delete_one({"_id": f"report_ta_{wa.today_ist()}"})
    await wa.run_daily_reports("ta", force=True)
    row = await server.db.trade_advances.find_one({"financer": "Shriram"})
    assert not row.get("whatsappDay25SentOn")


@pytest.mark.asyncio
async def test_ta_empty_day_marks_marker(client, monkeypatch):
    await server.db.staff.delete_many({})
    await server.db.staff.insert_one({
        "staffId": "ST-TA-EMPTY", "name": "Empty Owner", "role": "owner",
        "mobile": "9812349999", "status": "Active", "whatsappOptIn": True,
        "reports": ["owner_eod"],
    })
    await server.db.settings.update_one(
        {"_id": "botspace"}, {"$set": {"apiKey": "k", "channelId": "c", "enabled": True}},
        upsert=True)

    async def fake_send(*a, **k):
        return {"ok": True, "templateId": "x"}

    monkeypatch.setattr(wa, "_send_report", fake_send)
    day = wa.today_ist()
    await server.db.settings.delete_one({"_id": f"report_ta_{day}"})
    await server.db.trade_advances.delete_many({})
    res = await wa.run_daily_reports("ta", force=True)
    assert res.get("ok") is True
    marker = await server.db.settings.find_one({"_id": f"report_ta_{day}"})
    assert marker and marker.get("empty") is True


@pytest.mark.asyncio
async def test_draw_back_adjusts_existing_finance_outstanding(client):
    """TA drawn after open Finance files consumes uncovered outstanding immediately."""
    await server.db.trade_advances.delete_many({})
    lid = await _booked_lead(client, "9811100201")
    pay = await client.post(f"/api/leads/{lid}/payments", json={
        "amount": 200000, "paymentMode": "Finance", "date": date.today().isoformat(),
        "financerName": "Shriram", "allowExcess": True,
    })
    assert pay.status_code == 200, pay.text
    # No TA yet — consume on receipt did nothing.
    assert await ta.list_open("Shriram") == []

    draw = await client.post("/api/trade-advances", json={
        "financer": "Shriram", "amount": 1_000_000, "drawnOn": date.today().isoformat(),
    })
    assert draw.status_code == 200, draw.text
    body = draw.json()
    assert body["backAdjusted"] == 200000
    assert body["backAdjustedFiles"] == 1
    assert body["balance"] == 800000
    assert body["consumed"] == 200000

    # Second draw must not re-cover the same file.
    draw2 = await client.post("/api/trade-advances", json={
        "financer": "Shriram", "amount": 500_000, "drawnOn": date.today().isoformat(),
    })
    assert draw2.status_code == 200, draw2.text
    assert draw2.json()["backAdjusted"] == 0
    assert draw2.json()["balance"] == 500_000


@pytest.mark.asyncio
async def test_draw_back_adjust_skips_other_financer(client):
    await server.db.trade_advances.delete_many({})
    lid = await _booked_lead(client, "9811100202")
    pay = await client.post(f"/api/leads/{lid}/payments", json={
        "amount": 150000, "paymentMode": "Finance", "date": date.today().isoformat(),
        "financerName": "HDFC BANK", "allowExcess": True,
    })
    assert pay.status_code == 200, pay.text

    draw = await client.post("/api/trade-advances", json={
        "financer": "Cholamandalam", "amount": 500_000, "drawnOn": date.today().isoformat(),
    })
    assert draw.status_code == 200, draw.text
    assert draw.json()["backAdjusted"] == 0
    assert draw.json()["balance"] == 500_000


@pytest.mark.asyncio
async def test_backdated_receipt_skips_future_draw(client):
    """Finance receipt dated before a tranche's drawnOn must not consume it."""
    await server.db.trade_advances.delete_many({})
    # Unique financer with no pre-existing finance files so draw back-adjust is zero.
    await client.post("/api/trade-advances", json={
        "financer": "FutureDraw Bank", "amount": 1_000_000, "drawnOn": "2026-11-26",
    })
    res = await ta.consume_for_finance(
        financer="FutureDraw Bank", amount=100_000, receipt_number="RC-BACK",
        as_of="2026-11-25")
    assert res["adjusted"] == 0.0
    open_rows = await ta.list_open("FutureDraw Bank")
    assert open_rows[0]["balance"] == 1_000_000

    res2 = await ta.consume_for_finance(
        financer="FutureDraw Bank", amount=100_000, receipt_number="RC-OK",
        as_of="2026-11-26")
    assert res2["adjusted"] == 100_000


@pytest.mark.asyncio
async def test_lead_delete_releases_ta(client):
    await server.db.trade_advances.delete_many({})
    await client.post("/api/trade-advances", json={
        "financer": "IDFC", "amount": 500_000, "drawnOn": date.today().isoformat(),
    })
    lid = await _booked_lead(client, "9811100099")
    pay = await client.post(f"/api/leads/{lid}/payments", json={
        "amount": 50000, "paymentMode": "Finance", "date": date.today().isoformat(),
        "financerName": "IDFC", "allowExcess": True,
    })
    assert pay.status_code == 200, pay.text
    assert (await ta.list_open("IDFC"))[0]["balance"] == 450_000

    gone = await client.delete(f"/api/leads/{lid}")
    assert gone.status_code == 200, gone.text
    assert (await ta.list_open("IDFC"))[0]["balance"] == 500_000


def test_documented_ta_templates_match_sender_variable_counts():
    docs = __import__("re")
    from pathlib import Path
    import re
    doc = (Path(__file__).resolve().parents[2] / "docs" / "whatsapp-meta-templates.md").read_text()
    out = {}
    for sec in re.split(r"\n## ", doc):
        m = re.match(r"[A-Z]\.?\s*`([a-z_0-9]+)`", sec)
        blocks = re.findall(r"```\n(.*?)```", sec, re.S)
        if not m or not blocks:
            continue
        body = blocks[0].strip()
        out[m.group(1)] = sorted({int(n) for n in re.findall(r"\{\{(\d+)\}\}", body)})
    assert out["ta_daily_statement"] == [1, 2, 3]
    assert out["ta_day25_clear"] == [1, 2, 3, 4]
    assert out["ta_low_balance"] == [1, 2, 3, 4]
    assert out["sip_balance_alert"] == [1, 2, 3, 4, 5, 6, 7, 8]
    # Bodies must not start/end with a variable (Meta rule).
    for name in ("ta_daily_statement", "ta_day25_clear", "ta_low_balance", "sip_balance_alert"):
        for sec in re.split(r"\n## ", doc):
            if f"`{name}`" in sec[:80]:
                body = re.findall(r"```\n(.*?)```", sec, re.S)[0].strip()
                assert not body.startswith("{{")
                assert not body.endswith("}}")


async def _open_finance(client, mobile, financer, amount):
    lid = await _booked_lead(client, mobile)
    pay = await client.post(f"/api/leads/{lid}/payments", json={
        "amount": amount, "paymentMode": "Finance", "date": date.today().isoformat(),
        "financerName": financer, "allowExcess": True,
    })
    assert pay.status_code == 200, pay.text
    f = await server.db.finance.find_one({"leadId": lid})
    assert f, pay.text
    return lid, f["fileNumber"]


@pytest.mark.asyncio
async def test_draw_adjusts_only_selected_finance_files(client):
    await server.db.trade_advances.delete_many({})
    bank = "Selective Bank"
    lid_a, fa = await _open_finance(client, "9811100301", bank, 100000)
    lid_b, fb = await _open_finance(client, "9811100302", bank, 120000)
    _, other = await _open_finance(client, "9811100303", "Other Selective Bank", 80000)
    customer_before = (await server.db.leads.find_one({"leadId": lid_b})).get("customerOutstanding")

    preview = await client.get("/api/trade-advances/open-files", params={"financer": bank})
    assert preview.status_code == 200, preview.text
    assert {f["fileNumber"] for f in preview.json()} == {fa, fb}
    assert await server.db.trade_advances.count_documents({}) == 0

    # A file of another financer cannot be selected.
    bad = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 500000, "adjustFileNumbers": [other],
        "reviewedFileNumbers": [fa, fb]})
    assert bad.status_code == 409, bad.text
    assert await server.db.trade_advances.count_documents({}) == 0

    draw = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 500000, "adjustFileNumbers": [fa],
        "reviewedFileNumbers": [fa, fb]})
    assert draw.status_code == 200, draw.text
    body = draw.json()
    assert body["backAdjusted"] == 100000
    assert body["backAdjustedFiles"] == 1
    assert body["balance"] == 400000

    a = await server.db.finance.find_one({"fileNumber": fa})
    b = await server.db.finance.find_one({"fileNumber": fb})
    assert ta.effective_file_open(a) == 0
    assert ta.effective_file_open(b) == 120000
    assert (await server.db.leads.find_one({"leadId": lid_b})).get("customerOutstanding") == customer_before

    stored = await server.db.trade_advances.find_one({"trancheId": body["trancheId"]})
    assert stored["approvedFileNumbers"] == [fa]
    assert stored["declinedFileNumbers"] == [fb]

    # A later receipt on the declined file does not use this TA.
    later = await client.post(f"/api/leads/{lid_b}/payments", json={
        "amount": 10000, "paymentMode": "Finance", "date": date.today().isoformat(),
        "financerName": bank, "allowExcess": True,
    })
    assert later.status_code == 200, later.text
    assert ce.num(later.json().get("tradeAdvanceAdjusted")) == 0
    b = await server.db.finance.find_one({"fileNumber": fb})
    assert ta.effective_file_open(b) == 130000

    # A new finance file still consumes the remaining TA automatically.
    lid_c, fc = await _open_finance(client, "9811100304", bank, 50000)
    c = await server.db.finance.find_one({"fileNumber": fc})
    assert ta.effective_file_open(c) == 0

    # The declined file can be selected for a future TA.
    future = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 60000, "adjustFileNumbers": [fb],
        "reviewedFileNumbers": [fb]})
    assert future.status_code == 200, future.text
    assert future.json()["backAdjusted"] == 60000
    b = await server.db.finance.find_one({"fileNumber": fb})
    assert ta.effective_file_open(b) == 70000


@pytest.mark.asyncio
async def test_draw_with_all_files_declined_and_changed_file_list(client):
    await server.db.trade_advances.delete_many({})
    bank = "Declined Bank"
    _, fa = await _open_finance(client, "9811100311", bank, 90000)

    stale = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 200000, "adjustFileNumbers": [],
        "reviewedFileNumbers": []})
    assert stale.status_code == 409, stale.text
    assert await server.db.trade_advances.count_documents({}) == 0

    draw = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 200000, "adjustFileNumbers": [],
        "reviewedFileNumbers": [fa]})
    assert draw.status_code == 200, draw.text
    assert draw.json()["backAdjusted"] == 0
    assert draw.json()["balance"] == 200000
    a = await server.db.finance.find_one({"fileNumber": fa})
    assert ta.effective_file_open(a) == 90000


@pytest.mark.asyncio
async def test_delete_trade_advance_reverses_only_its_adjustments(client):
    await server.db.trade_advances.delete_many({})
    bank = "Delete Bank"
    lid_a, fa = await _open_finance(client, "9811100401", bank, 100000)
    lid_b, fb = await _open_finance(client, "9811100402", bank, 80000)

    wrong = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 60000, "adjustFileNumbers": [fa],
        "reviewedFileNumbers": [fa, fb]})
    assert wrong.status_code == 200, wrong.text
    tid = wrong.json()["trancheId"]
    assert wrong.json()["status"] == "Closed"

    other = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 30000, "adjustFileNumbers": [fa, fb],
        "reviewedFileNumbers": [fa, fb]})
    assert other.status_code == 200, other.text
    other_id = other.json()["trancheId"]

    # A new finance file automatically consumes the remaining balance.
    lid_c, fc = await _open_finance(client, "9811100403", bank, 10000)
    pay_c = await server.db.payments.find_one({"leadId": lid_c, "paymentMode": "Finance"})
    assert pay_c is not None

    before_other = await server.db.trade_advances.find_one({"trancheId": other_id})
    before_files = {fn: await server.db.finance.find_one({"fileNumber": fn}) for fn in (fa, fb, fc)}
    before_leads = {
        lid: (await server.db.leads.find_one({"leadId": lid})).get("customerOutstanding")
        for lid in (lid_a, lid_b, lid_c)
    }
    assert ta.effective_file_open(before_files[fa]) == 10000

    preview = await client.get(f"/api/trade-advances/{tid}/delete-preview")
    assert preview.status_code == 200, preview.text
    assert preview.json()["reversedAmount"] == 60000
    assert await server.db.trade_advances.find_one({"trancheId": tid})

    deleted = await client.post(f"/api/trade-advances/{tid}/delete", json={
        "reason": "Wrong amount", "revision": preview.json()["revision"]})
    assert deleted.status_code == 200, deleted.text
    assert deleted.json()["reversedAmount"] == 60000
    assert await server.db.trade_advances.find_one({"trancheId": tid}) is None

    a = await server.db.finance.find_one({"fileNumber": fa})
    assert a["taCoveredAmount"] == 30000
    assert ta.effective_file_open(a) == 70000
    assert a["fileOutstanding"] == before_files[fa]["fileOutstanding"]
    for fn in (fb, fc):
        assert await server.db.finance.find_one({"fileNumber": fn}) == before_files[fn]
    assert await server.db.trade_advances.find_one({"trancheId": other_id}) == before_other
    for lid, outstanding in before_leads.items():
        assert (await server.db.leads.find_one({"leadId": lid})).get("customerOutstanding") == outstanding

    audit = await server.db.audit_log.find_one({
        "action": "delete", "module": "trade-advance", "oldValue.trancheId": tid})
    assert audit["newValue"]["reason"] == "Wrong amount"
    assert audit["oldValue"]["drawnAmount"] == 60000

    again = await client.post(f"/api/trade-advances/{tid}/delete", json={})
    assert again.status_code == 404

    # The corrected Trade Advance can adjust the reopened file.
    open_files = (await client.get("/api/trade-advances/open-files", params={"financer": bank})).json()
    assert fa in [f["fileNumber"] for f in open_files]
    corrected = await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 70000, "adjustFileNumbers": [fa],
        "reviewedFileNumbers": [f["fileNumber"] for f in open_files]})
    assert corrected.status_code == 200, corrected.text
    a = await server.db.finance.find_one({"fileNumber": fa})
    assert ta.effective_file_open(a) == 0


@pytest.mark.asyncio
async def test_delete_trade_advance_keeps_payment_and_other_split(client):
    await server.db.trade_advances.delete_many({})
    bank = "Delete Split Bank"
    empty = {"adjustFileNumbers": [], "reviewedFileNumbers": []}
    t1 = (await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 40000, **empty})).json()["trancheId"]
    t2 = (await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 60000, **empty})).json()["trancheId"]

    # The file list changed after the first preview; deletion must not proceed.
    stale = (await client.get(f"/api/trade-advances/{t1}/delete-preview")).json()
    lid, fn = await _open_finance(client, "9811100411", bank, 100000)
    conflict = await client.post(f"/api/trade-advances/{t1}/delete", json={"revision": stale["revision"]})
    assert conflict.status_code == 409, conflict.text
    assert await server.db.trade_advances.find_one({"trancheId": t1})

    payment = await server.db.payments.find_one({"leadId": lid, "paymentMode": "Finance"})
    assert payment["tradeAdvanceAdjusted"] == 100000

    r = await client.post(f"/api/trade-advances/{t1}/delete", json={"reason": "Wrong financer"})
    assert r.status_code == 200, r.text
    f = await server.db.finance.find_one({"fileNumber": fn})
    assert f["taCoveredAmount"] == 60000
    assert ta.effective_file_open(f) == 40000
    after = await server.db.payments.find_one({"_id": payment["_id"]})
    assert after["amount"] == payment["amount"]
    assert after["tradeAdvanceAdjusted"] == 60000
    assert after["tradeAdvanceTrancheId"] == t2
    assert [s["trancheId"] for s in after["tradeAdvanceSplits"]] == [t2]

    r = await client.post(f"/api/trade-advances/{t2}/delete", json={})
    assert r.status_code == 200, r.text
    f = await server.db.finance.find_one({"fileNumber": fn})
    assert f["taCoveredAmount"] == 0
    assert ta.effective_file_open(f) == 100000
    after = await server.db.payments.find_one({"_id": payment["_id"]})
    assert after["tradeAdvanceAdjusted"] == 0


@pytest.mark.asyncio
async def test_delete_trade_advance_is_owner_only_and_resumes(client, monkeypatch):
    await server.db.trade_advances.delete_many({})
    bank = "Delete Resume Bank"
    _, fn = await _open_finance(client, "9811100421", bank, 50000)
    tid = (await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 50000, "adjustFileNumbers": [fn],
        "reviewedFileNumbers": [fn]})).json()["trancheId"]

    email = "ta-accounts-delete@euler.com"
    await AUTH_DB.users.update_one(
        {"email": email},
        {"$set": {"email": email, "name": "TA Accounts", "role": "accounts",
                  "userId": "ta-accounts-delete",
                  "passwordHash": server.authmod.hash_password(OWNER_PASSWORD)}},
        upsert=True)
    login = await client.post("/api/auth/login", json={"email": email, "password": OWNER_PASSWORD})
    assert login.status_code == 200, login.text
    headers = {"Authorization": f"Bearer {login.json()['token']}"}
    assert (await client.get(f"/api/trade-advances/{tid}/delete-preview", headers=headers)).status_code == 403
    assert (await client.post(f"/api/trade-advances/{tid}/delete", json={}, headers=headers)).status_code == 403
    assert await server.db.trade_advances.find_one({"trancheId": tid})

    original_sync = ta.sync_file_ta_cover

    async def fail_sync(_fn):
        raise RuntimeError("temporary failure")

    monkeypatch.setattr(ta, "sync_file_ta_cover", fail_sync)
    with pytest.raises(RuntimeError):
        await ta.delete_tranche(tid)
    monkeypatch.setattr(ta, "sync_file_ta_cover", original_sync)

    pending = await client.get("/api/trade-advances", params={"status": "Deleting"})
    assert [r["trancheId"] for r in pending.json()] == [tid]
    resumed = await client.post(f"/api/trade-advances/{tid}/delete", json={})
    assert resumed.status_code == 200, resumed.text
    f = await server.db.finance.find_one({"fileNumber": fn})
    assert ta.effective_file_open(f) == 50000
    assert await server.db.trade_advances.find_one({"trancheId": tid}) is None


@pytest.mark.asyncio
async def test_adjusted_files_list_by_financer(client):
    await server.db.trade_advances.delete_many({})
    bank = "Adjusted List Bank"
    lid_a, fa = await _open_finance(client, "9811100501", bank, 100000)
    _, fb = await _open_finance(client, "9811100502", bank, 80000)
    _, fo = await _open_finance(client, "9811100503", "Adjusted Other Bank", 40000)

    first = (await client.post("/api/trade-advances", json={
        "financer": bank, "amount": 60000, "adjustFileNumbers": [fa],
        "reviewedFileNumbers": [fa, fb]})).json()
    second = (await client.post("/api/trade-advances", json={
        "financer": bank.upper(), "amount": 50000, "adjustFileNumbers": [fa],
        "reviewedFileNumbers": [fa, fb]})).json()
    other = (await client.post("/api/trade-advances", json={
        "financer": "Adjusted Other Bank", "amount": 40000, "adjustFileNumbers": [fo],
        "reviewedFileNumbers": [fo]})).json()

    before = await server.db.trade_advances.find({}).to_list(None)
    r = await client.get("/api/trade-advances/adjusted-files")
    assert r.status_code == 200, r.text
    data = r.json()
    assert {(x["fileNumber"], x["trancheId"], x["adjustedAmount"]) for x in data["rows"]} == {
        (fa, first["trancheId"], 60000),
        (fa, second["trancheId"], 40000),
        (fo, other["trancheId"], 40000),
    }
    assert all(x["leadId"] == lid_a for x in data["rows"] if x["fileNumber"] == fa)
    summary = next(f for f in data["financers"] if f["financer"].lower() == bank.lower())
    assert summary["fileCount"] == 1
    assert summary["adjustedAmount"] == 100000
    assert await server.db.trade_advances.find({}).to_list(None) == before

    deleted = await client.post(f"/api/trade-advances/{first['trancheId']}/delete", json={})
    assert deleted.status_code == 200, deleted.text
    data = (await client.get("/api/trade-advances/adjusted-files")).json()
    assert {x["trancheId"] for x in data["rows"]} == {second["trancheId"], other["trancheId"]}
    assert next(x for x in data["rows"] if x["fileNumber"] == fa)["remaining"] == 60000

    email = "ta-exec-adjusted@euler.com"
    await AUTH_DB.users.update_one(
        {"email": email},
        {"$set": {"email": email, "name": "TA Executive", "role": "executive",
                  "userId": "ta-exec-adjusted",
                  "passwordHash": server.authmod.hash_password(OWNER_PASSWORD)}},
        upsert=True)
    login = await client.post("/api/auth/login", json={"email": email, "password": OWNER_PASSWORD})
    assert login.status_code == 200, login.text
    denied = await client.get("/api/trade-advances/adjusted-files",
                              headers={"Authorization": f"Bearer {login.json()['token']}"})
    assert denied.status_code == 403
