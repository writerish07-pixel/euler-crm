"""Family SIP Balance — isolated from Euler CRM collections."""
from __future__ import annotations

import os
import sys
from datetime import date

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "sip_balance_test")
os.environ.setdefault("JWT_SECRET", "sip-balance-secret-ok")
os.environ.setdefault("ENVIRONMENT", "test")
os.environ.setdefault("CRON_TOKEN", "sip-cron-token")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import sip_balance as sip  # noqa: E402
import sip_balance_api  # noqa: E402
import server  # noqa: E402

OWNER_EMAIL = "sip-owner@euler.com"
OWNER_PASSWORD = "sip-owner-pass"
SIP_ACCOUNTS_EMAIL = "sip-cash@outside.com"
SIP_ACCOUNTS_PASSWORD = "sip-cash-pass"
EULER_ACCOUNTS_EMAIL = "euler-accounts@euler.com"
EULER_ACCOUNTS_PASSWORD = "euler-accounts-pass"
AUTH_DB = server.db


@pytest_asyncio.fixture
async def client(monkeypatch):
    isolated = server.client["sip_balance_isolated"]
    monkeypatch.setattr(server, "db", isolated)
    monkeypatch.setattr(sip_balance_api, "_DB", isolated)
    await server.startup()
    await AUTH_DB.users.update_one(
        {"email": OWNER_EMAIL},
        {"$set": {
            "email": OWNER_EMAIL, "name": "SIP Owner", "role": "owner",
            "userId": "sip-owner",
            "passwordHash": server.authmod.hash_password(OWNER_PASSWORD),
        }},
        upsert=True,
    )
    await AUTH_DB.users.update_one(
        {"email": SIP_ACCOUNTS_EMAIL},
        {"$set": {
            "email": SIP_ACCOUNTS_EMAIL, "name": "Outside SIP Cash", "role": "sip_accounts",
            "userId": "sip-cash-user", "loginId": "sipcash", "loginIdNorm": "sipcash",
            "passwordHash": server.authmod.hash_password(SIP_ACCOUNTS_PASSWORD),
        }},
        upsert=True,
    )
    await AUTH_DB.users.update_one(
        {"email": EULER_ACCOUNTS_EMAIL},
        {"$set": {
            "email": EULER_ACCOUNTS_EMAIL, "name": "Euler Accounts", "role": "accounts",
            "userId": "euler-accounts",
            "passwordHash": server.authmod.hash_password(EULER_ACCOUNTS_PASSWORD),
        }},
        upsert=True,
    )

    async def noop_sync(*a, **k):
        return {"ok": True, "operation": "skipped"}

    monkeypatch.setattr(server, "sheet_sync", noop_sync)

    async def fake_send(phone, text, name=""):
        return {"ok": True, "phone": phone, "text": text, "name": name}

    import botspace as wa
    monkeypatch.setattr(wa, "send_session_text", fake_send)

    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


@pytest_asyncio.fixture
async def sip_accounts_client(client):
    r = await client.post("/api/auth/login", json={
        "email": SIP_ACCOUNTS_EMAIL, "password": SIP_ACCOUNTS_PASSWORD,
    })
    assert r.status_code == 200, r.text
    client.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
    return client


def test_runway_floor_and_alert_day():
    # 15000 / 2000 = 7 months covered; next debit OK → not LOW; 8th short → alert 10 days prior.
    r = sip.compute_runway(15000, 2000, today="2026-12-03", debit_day=6, alert_lead_days=10)
    assert r["monthsCovered"] == 7
    assert r["isLow"] is False
    assert r["firstShortDebit"] == "2027-07-06"
    assert r["alertOn"] == "2027-06-26"
    assert sip.should_send_alert(r, today="2027-06-26") is True
    assert sip.should_send_alert(r, today="2027-06-25") is False


def test_ok_balance_never_alerts():
    r = sip.compute_runway(20000, 2000, today="2026-12-03")
    assert r["monthsCovered"] == 10
    assert r["isLow"] is False
    # On 3 Dec, next 6th is still this month — short immediately → alert was 10 days prior.
    low = sip.compute_runway(1500, 2000, today="2026-12-03")
    assert low["monthsCovered"] == 0
    assert low["isLow"] is True
    assert low["firstShortDebit"] == "2026-12-06"
    assert low["alertOn"] == "2026-11-26"
    assert sip.should_send_alert(low, today="2026-12-03") is False
    assert sip.should_send_alert(low, today="2026-11-26") is True
    # After the 6th has passed for the month, next short is next month's 6th.
    after = sip.compute_runway(1500, 2000, today="2026-12-07")
    assert after["firstShortDebit"] == "2027-01-06"
    assert after["alertOn"] == "2026-12-27"
    assert sip.should_send_alert(after, today="2026-12-27") is True


def test_date_only_validation():
    assert sip.require_date("2026-12-03") == "2026-12-03"
    with pytest.raises(ValueError):
        sip.require_date("03/12/2026")
    with pytest.raises(ValueError):
        sip.require_date("not-a-date")


def test_alert_message_names_member():
    m = {"name": "Amit", "bank": "HDFC", "accountLast4": "4821", "balance": 4000, "sipAmount": 2000}
    r = sip.compute_runway(4000, 2000, today="2026-12-03")
    text = sip.alert_message(m, r)
    assert "Member: Amit" in text
    assert "HDFC" in text
    vars_ = sip.alert_template_vars(m, r)
    assert len(vars_) == 8
    assert vars_[0] == "Amit"
    assert vars_[2] == "4821"
    assert "\n" not in "".join(vars_)


def test_alert_template_vars_strip_crlf():
    m = {
        "name": "Amit\r\nSharma", "bank": "HDFC\rBank", "accountLast4": "4821",
        "balance": 1500, "sipAmount": 2000,
    }
    r = sip.compute_runway(1500, 2000, today="2026-11-26")
    vars_ = sip.alert_template_vars(m, r)
    assert vars_[0] == "Amit Sharma"
    assert vars_[1] == "HDFC Bank"
    joined = "".join(vars_)
    assert "\n" not in joined and "\r" not in joined


@pytest.mark.asyncio
async def test_owner_member_balance_deposit_date_only(client):
    r = await client.post("/api/sip/members", json={
        "name": "Amit", "bank": "HDFC", "accountLast4": "4821",
        "sipAmount": 2000, "balance": 15000, "balanceAsOf": "2026-12-01",
    })
    assert r.status_code == 200, r.text
    m = r.json()
    assert m["balanceAsOf"] == "2026-12-01"
    assert m["runway"]["monthsCovered"] == 7
    mid = m["memberId"]

    # Reject non-date
    bad = await client.post(f"/api/sip/members/{mid}/balance", json={
        "balance": 14000, "asOfDate": "yesterday",
    })
    assert bad.status_code == 400

    bal = await client.post(f"/api/sip/members/{mid}/balance", json={
        "balance": 12000, "asOfDate": "2026-12-03", "note": "Evening check",
    })
    assert bal.status_code == 200, bal.text
    assert bal.json()["log"]["asOfDate"] == "2026-12-03"
    assert bal.json()["member"]["balance"] == 12000

    dep = await client.post(f"/api/sip/members/{mid}/deposits", json={
        "amount": 5000, "asOfDate": "2026-12-04",
    })
    assert dep.status_code == 200, dep.text
    assert dep.json()["deposit"]["asOfDate"] == "2026-12-04"
    assert dep.json()["member"]["balance"] == 17000
    assert dep.json()["member"]["balanceAsOf"] == "2026-12-04"

    hist = await client.get(f"/api/sip/members/{mid}/history")
    assert hist.status_code == 200
    assert any(x["asOfDate"] == "2026-12-03" for x in hist.json()["balances"])
    assert any(x["asOfDate"] == "2026-12-04" for x in hist.json()["deposits"])


@pytest.mark.asyncio
async def test_sip_accounts_can_log_not_manage_or_open_crm(sip_accounts_client, client):
    # Owner creates member first
    r = await client.post("/api/auth/login", json={"email": OWNER_EMAIL, "password": OWNER_PASSWORD})
    client.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
    created = await client.post("/api/sip/members", json={
        "name": "Priya", "bank": "SBI", "accountLast4": "1190",
        "sipAmount": 2000, "balance": 4000, "balanceAsOf": "2026-12-01",
    })
    assert created.status_code == 200, created.text
    mid = created.json()["memberId"]

    # Outside SIP cash-log login
    r2 = await client.post("/api/auth/login", json={
        "email": SIP_ACCOUNTS_EMAIL, "password": SIP_ACCOUNTS_PASSWORD,
    })
    client.headers.update({"Authorization": f"Bearer {r2.json()['token']}"})

    board = await client.get("/api/sip/board")
    assert board.status_code == 200
    assert board.json()["role"] == "sip_accounts"

    forbid = await client.post("/api/sip/members", json={"name": "Nope", "sipAmount": 1000})
    assert forbid.status_code == 403

    forbid_settings = await client.put("/api/sip/settings", json={"notifyPhones": ["9999999999"]})
    assert forbid_settings.status_code == 403

    ok_bal = await client.post(f"/api/sip/members/{mid}/balance", json={
        "balance": 8000, "asOfDate": "2026-12-03",
    })
    assert ok_bal.status_code == 200, ok_bal.text

    # Cannot open Euler CRM lead register
    crm = await client.get("/api/leads")
    assert crm.status_code == 403

    # Euler CRM Accounts role cannot open SIP desk
    r3 = await client.post("/api/auth/login", json={
        "email": EULER_ACCOUNTS_EMAIL, "password": EULER_ACCOUNTS_PASSWORD,
    })
    assert r3.status_code == 200, r3.text
    client.headers.update({"Authorization": f"Bearer {r3.json()['token']}"})
    blocked = await client.get("/api/sip/board")
    assert blocked.status_code == 403


def test_external_path_helper_allows_sip_prefix():
    assert server.authmod.external_path_allowed("sip_accounts", "/api/sip/board")
    assert server.authmod.external_path_allowed("sip_accounts", "/api/sip/members/x/balance")
    assert server.authmod.external_path_allowed("sip_accounts", "/api/auth/me")
    assert not server.authmod.external_path_allowed("sip_accounts", "/api/leads")
    assert "sip_accounts" in server.authmod.ALLOWED_ROLES
    assert "sip_accounts" in server.authmod.EXTERNAL_ROLES


@pytest.mark.asyncio
async def test_alerts_only_when_low_and_crm_isolation(client, monkeypatch):
    sends = []

    async def capture(phone, text, name=""):
        sends.append({"phone": phone, "text": text})
        return {"ok": True}

    import botspace as wa
    monkeypatch.setattr(wa, "send_session_text", capture)

    await client.put("/api/sip/settings", json={
        "notifyPhones": ["9876543210", "9123456780"],
        "debitDay": 6,
        "alertLeadDays": 10,
    })

    # Clear board from prior tests on shared AUTH/isolation bleed
    await sip_balance_api._DB.sip_members.delete_many({})
    await sip_balance_api._DB.sip_alert_logs.delete_many({})
    sends.clear()

    # Healthy runway (next debit OK) — force still has a distant short, so exclude by
    # using a member with monthsCovered==0 for the named alert check.
    ok = await client.post("/api/sip/members", json={
        "name": "Safe", "bank": "HDFC", "accountLast4": "1111",
        "sipAmount": 2000, "balance": 50000, "balanceAsOf": "2026-12-01",
    })
    assert ok.status_code == 200
    assert ok.json()["runway"]["isLow"] is False

    # Cannot cover next debit
    low = await client.post("/api/sip/members", json={
        "name": "Suresh", "bank": "SBI", "accountLast4": "2222",
        "sipAmount": 2000, "balance": 1500, "balanceAsOf": "2026-12-01",
    })
    assert low.status_code == 200
    low_m = low.json()
    assert low_m["runway"]["isLow"] is True
    assert low_m["runway"]["alertOn"]

    # Without force on a non-alert day: nobody sent
    quiet = await client.post("/api/sip/alerts/run")
    assert quiet.status_code == 200, quiet.text
    assert quiet.json()["sent"] == []
    assert sends == []

    # Force: both have a future short → both would send; filter assertion on Suresh text
    out = await client.post("/api/sip/alerts/run?force=true")
    assert out.status_code == 200, out.text
    sent = out.json()["sent"]
    names = {s["memberName"] for s in sent}
    assert "Suresh" in names
    suresh = next(s for s in sent if s["memberName"] == "Suresh")
    assert "Member: Suresh" in suresh["text"]
    assert any(x["phone"].endswith("9876543210") or "9876543210" in x["phone"] for x in sends)

    # CRM leads collection unchanged by SIP writes (startup may seed demo leads)
    leads_before = await server.db.leads.count_documents({})
    await client.post("/api/sip/members", json={
        "name": "Iso", "bank": "Axis", "accountLast4": "9999",
        "sipAmount": 1000, "balance": 100, "balanceAsOf": "2026-12-03",
    })
    leads_after = await server.db.leads.count_documents({})
    assert leads_after == leads_before
    # SIP uses own collections only for its data
    assert await server.db.sip_members.count_documents({}) >= 2
    assert await server.db.sip_alert_logs.count_documents({}) >= 1
    assert await server.db.sip_balance_logs.count_documents({}) >= 1

    # Cron with token
    cron = await client.post(
        f"/api/sip/cron?token=sip-cron-token&force=true",
        headers={"Authorization": ""},
    )
    # Without auth header — public route. Clear auth for this call.
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as bare:
        cron = await bare.post("/api/sip/cron?token=sip-cron-token&force=true")
        assert cron.status_code == 200, cron.text

    # Alert scheduling stays date-only on the runway object.
    assert low_m["runway"]["alertOn"]
    assert date.fromisoformat(low_m["runway"]["alertOn"])


@pytest.mark.asyncio
async def test_executive_blocked(client):
    await AUTH_DB.users.update_one(
        {"email": "sip-exec@euler.com"},
        {"$set": {
            "email": "sip-exec@euler.com", "name": "Exec", "role": "executive",
            "userId": "sip-exec",
            "passwordHash": server.authmod.hash_password("sip-exec-pass"),
        }},
        upsert=True,
    )
    r = await client.post("/api/auth/login", json={
        "email": "sip-exec@euler.com", "password": "sip-exec-pass",
    })
    assert r.status_code == 200
    client.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
    board = await client.get("/api/sip/board")
    assert board.status_code == 403
