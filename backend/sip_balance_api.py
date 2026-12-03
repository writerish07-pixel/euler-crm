"""HTTP API for Family SIP Balance — own collections, shared Mongo + auth only.

Does not read or write leads, deals, inventory, payments, or other CRM tables.
"""
from __future__ import annotations

import asyncio
import logging
import os
import uuid
from datetime import datetime, timezone
from typing import List, Optional

from fastapi import Depends, HTTPException, Request
from pydantic import BaseModel, Field

import botspace as wa
import sip_balance as sip

logger = logging.getLogger("euler.sip")

# Owner = full desk. sip_accounts = outside-org cash log only (not Euler CRM Accounts).
SIP_ROLES = ("owner", "sip_accounts")

# Late-bound so tests can monkeypatch server.db + sip_balance_api._DB together.
_DB = None


def _db():
    if _DB is not None:
        return _DB
    raise RuntimeError("sip_balance_api.register() has not run")


class MemberIn(BaseModel):
    name: str
    bank: str = ""
    accountLast4: str = ""
    sipAmount: float = 2000
    balance: float = 0
    balanceAsOf: Optional[str] = None


class MemberPatch(BaseModel):
    name: Optional[str] = None
    bank: Optional[str] = None
    accountLast4: Optional[str] = None
    sipAmount: Optional[float] = None


class BalanceIn(BaseModel):
    balance: float
    asOfDate: str  # date only YYYY-MM-DD
    note: str = ""


class DepositIn(BaseModel):
    amount: float
    asOfDate: str  # date only YYYY-MM-DD
    note: str = ""


class SettingsIn(BaseModel):
    notifyPhones: List[str] = Field(default_factory=list)
    debitDay: int = sip.DEBIT_DAY
    alertLeadDays: int = sip.ALERT_LEAD_DAYS


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat()


def register(api, public, db, current_user):
    """Attach SIP routes. Collections: sip_members, sip_balance_logs, sip_deposits,
    sip_settings, sip_alert_logs. Cron lives on the public router."""
    global _DB
    _DB = db

    async def _settings() -> dict:
        doc = await _db().sip_settings.find_one({"_id": sip.SETTINGS_ID}) or {}
        phones = sip.normalize_phones(doc.get("notifyPhones") or [])
        debit_day = int(doc.get("debitDay") or sip.DEBIT_DAY)
        lead = int(doc.get("alertLeadDays") or sip.ALERT_LEAD_DAYS)
        return {
            "notifyPhones": phones,
            "debitDay": debit_day,
            "alertLeadDays": lead,
        }

    async def sip_user(user=Depends(current_user)):
        if user.get("role") not in SIP_ROLES:
            raise HTTPException(
                403,
                "SIP Balance is for Owner and SIP Accounts only "
                "(Euler CRM Accounts cannot open this desk).",
            )
        return user

    def _owner(user):
        if user.get("role") != "owner":
            raise HTTPException(403, "Only the owner can do this on SIP Balance.")

    async def _member_or_404(member_id: str) -> dict:
        doc = await _db().sip_members.find_one({"memberId": member_id})
        if not doc:
            raise HTTPException(404, "Member not found")
        return doc

    @api.get("/sip/board")
    async def sip_board(user=Depends(sip_user)):
        cfg = await _settings()
        today = sip.today_ist()
        rows = await _db().sip_members.find({}, {"_id": 0}).sort("name", 1).to_list(500)
        members = [
            sip.public_member(
                r, debit_day=cfg["debitDay"], alert_lead_days=cfg["alertLeadDays"], today=today,
            )
            for r in rows
        ]
        low = [m for m in members if (m.get("runway") or {}).get("isLow")]
        due = [
            m for m in members
            if (m.get("runway") or {}).get("alertOn")
            and (m.get("runway") or {}).get("alertOn") <= sip.add_days(today, 14)
        ]
        return {
            "today": today,
            "settings": cfg,
            "members": members,
            "lowCount": len(low),
            "dueSoonCount": len(due),
            "okCount": len(members) - len(low),
            "role": user.get("role"),
        }

    @api.post("/sip/members")
    async def sip_add_member(body: MemberIn, user=Depends(sip_user)):
        _owner(user)
        name = (body.name or "").strip()
        if not name:
            raise HTTPException(400, "Member name is required")
        try:
            as_of = sip.require_date(body.balanceAsOf or sip.today_ist(), field="balanceAsOf")
        except ValueError as e:
            raise HTTPException(400, str(e))
        mid = f"SM{uuid.uuid4().hex[:10].upper()}"
        last4 = "".join(ch for ch in (body.accountLast4 or "") if ch.isdigit())[-4:]
        doc = {
            "memberId": mid,
            "name": name,
            "bank": (body.bank or "").strip() or "Bank",
            "accountLast4": last4 or "0000",
            "sipAmount": max(0.0, float(body.sipAmount or 0)),
            "balance": max(0.0, float(body.balance or 0)),
            "balanceAsOf": as_of,
            "createdAt": _utc_now(),
            "updatedAt": _utc_now(),
            "createdBy": user.get("userId") or user.get("email"),
        }
        await _db().sip_members.insert_one(doc)
        if doc["balance"] or body.balanceAsOf:
            await _db().sip_balance_logs.insert_one({
                "logId": f"SB{uuid.uuid4().hex[:10].upper()}",
                "memberId": mid,
                "balance": doc["balance"],
                "asOfDate": as_of,
                "note": "Opening balance",
                "byUserId": user.get("userId"),
                "byName": user.get("name") or user.get("email"),
                "notedAt": _utc_now(),
            })
        cfg = await _settings()
        return sip.public_member(
            {k: v for k, v in doc.items() if k != "_id"},
            debit_day=cfg["debitDay"], alert_lead_days=cfg["alertLeadDays"],
        )

    @api.patch("/sip/members/{member_id}")
    async def sip_patch_member(member_id: str, body: MemberPatch, user=Depends(sip_user)):
        _owner(user)
        doc = await _member_or_404(member_id)
        patch = {}
        if body.name is not None:
            name = body.name.strip()
            if not name:
                raise HTTPException(400, "Member name is required")
            patch["name"] = name
        if body.bank is not None:
            patch["bank"] = body.bank.strip() or doc.get("bank") or "Bank"
        if body.accountLast4 is not None:
            last4 = "".join(ch for ch in body.accountLast4 if ch.isdigit())[-4:]
            patch["accountLast4"] = last4 or doc.get("accountLast4") or "0000"
        if body.sipAmount is not None:
            if float(body.sipAmount) <= 0:
                raise HTTPException(400, "SIP amount must be greater than zero")
            patch["sipAmount"] = float(body.sipAmount)
        if not patch:
            raise HTTPException(400, "Nothing to update")
        patch["updatedAt"] = _utc_now()
        await _db().sip_members.update_one({"memberId": member_id}, {"$set": patch})
        fresh = await _member_or_404(member_id)
        cfg = await _settings()
        return sip.public_member(
            fresh, debit_day=cfg["debitDay"], alert_lead_days=cfg["alertLeadDays"],
        )

    @api.delete("/sip/members/{member_id}")
    async def sip_delete_member(member_id: str, user=Depends(sip_user)):
        _owner(user)
        await _member_or_404(member_id)
        await _db().sip_members.delete_one({"memberId": member_id})
        # Keep history rows for audit; they no longer appear on the board.
        return {"ok": True, "memberId": member_id}

    @api.post("/sip/members/{member_id}/balance")
    async def sip_log_balance(member_id: str, body: BalanceIn, user=Depends(sip_user)):
        await _member_or_404(member_id)
        try:
            as_of = sip.require_date(body.asOfDate, field="asOfDate")
        except ValueError as e:
            raise HTTPException(400, str(e))
        bal = max(0.0, float(body.balance))
        log = {
            "logId": f"SB{uuid.uuid4().hex[:10].upper()}",
            "memberId": member_id,
            "balance": bal,
            "asOfDate": as_of,
            "note": (body.note or "").strip(),
            "byUserId": user.get("userId"),
            "byName": user.get("name") or user.get("email"),
            "notedAt": _utc_now(),
        }
        await _db().sip_balance_logs.insert_one(log)
        await _db().sip_members.update_one(
            {"memberId": member_id},
            {"$set": {
                "balance": bal,
                "balanceAsOf": as_of,
                "updatedAt": _utc_now(),
            }},
        )
        fresh = await _member_or_404(member_id)
        cfg = await _settings()
        return {
            "member": sip.public_member(
                fresh, debit_day=cfg["debitDay"], alert_lead_days=cfg["alertLeadDays"],
            ),
            "log": {k: v for k, v in log.items() if k != "_id"},
        }

    @api.post("/sip/members/{member_id}/deposits")
    async def sip_log_deposit(member_id: str, body: DepositIn, user=Depends(sip_user)):
        doc = await _member_or_404(member_id)
        try:
            as_of = sip.require_date(body.asOfDate, field="asOfDate")
        except ValueError as e:
            raise HTTPException(400, str(e))
        amount = float(body.amount or 0)
        if amount <= 0:
            raise HTTPException(400, "Deposit amount must be greater than zero")
        new_bal = max(0.0, sip.money(doc.get("balance")) + amount)
        dep = {
            "depositId": f"SD{uuid.uuid4().hex[:10].upper()}",
            "memberId": member_id,
            "amount": amount,
            "asOfDate": as_of,
            "balanceAfter": new_bal,
            "note": (body.note or "").strip(),
            "byUserId": user.get("userId"),
            "byName": user.get("name") or user.get("email"),
            "notedAt": _utc_now(),
        }
        await _db().sip_deposits.insert_one(dep)
        await _db().sip_members.update_one(
            {"memberId": member_id},
            {"$set": {
                "balance": new_bal,
                "balanceAsOf": as_of,
                "updatedAt": _utc_now(),
            }},
        )
        fresh = await _member_or_404(member_id)
        cfg = await _settings()
        return {
            "member": sip.public_member(
                fresh, debit_day=cfg["debitDay"], alert_lead_days=cfg["alertLeadDays"],
            ),
            "deposit": {k: v for k, v in dep.items() if k != "_id"},
        }

    @api.get("/sip/members/{member_id}/history")
    async def sip_member_history(member_id: str, user=Depends(sip_user)):
        await _member_or_404(member_id)
        balances = await _db().sip_balance_logs.find(
            {"memberId": member_id}, {"_id": 0},
        ).sort("asOfDate", -1).to_list(200)
        deposits = await _db().sip_deposits.find(
            {"memberId": member_id}, {"_id": 0},
        ).sort("asOfDate", -1).to_list(200)
        return {"balances": balances, "deposits": deposits}

    @api.get("/sip/settings")
    async def sip_get_settings(user=Depends(sip_user)):
        _owner(user)
        return await _settings()

    @api.put("/sip/settings")
    async def sip_put_settings(body: SettingsIn, user=Depends(sip_user)):
        _owner(user)
        debit = int(body.debitDay or sip.DEBIT_DAY)
        if debit < 1 or debit > 28:
            raise HTTPException(400, "debitDay must be 1–28")
        lead = int(body.alertLeadDays or sip.ALERT_LEAD_DAYS)
        if lead < 0 or lead > 28:
            raise HTTPException(400, "alertLeadDays must be 0–28")
        doc = {
            "_id": sip.SETTINGS_ID,
            "notifyPhones": sip.normalize_phones(body.notifyPhones),
            "debitDay": debit,
            "alertLeadDays": lead,
            "updatedAt": _utc_now(),
            "updatedBy": user.get("userId") or user.get("email"),
        }
        await _db().sip_settings.replace_one({"_id": sip.SETTINGS_ID}, doc, upsert=True)
        return await _settings()

    @api.get("/sip/alerts")
    async def sip_list_alerts(user=Depends(sip_user)):
        _owner(user)
        rows = await _db().sip_alert_logs.find({}, {"_id": 0}).sort("sendDate", -1).to_list(100)
        return {"alerts": rows}

    async def run_alerts(*, force: bool = False, today: Optional[str] = None) -> dict:
        """Send WhatsApp only for members who are low and due today. Idempotent per member/day."""
        cfg = await _settings()
        today_iso = sip.require_date(today or sip.today_ist(), field="today")
        phones = cfg["notifyPhones"]
        members = await _db().sip_members.find({}, {"_id": 0}).to_list(500)
        sent = []
        skipped = []
        for m in members:
            runway = sip.compute_runway(
                m.get("balance"), m.get("sipAmount"),
                today=today_iso, debit_day=cfg["debitDay"], alert_lead_days=cfg["alertLeadDays"],
            )
            if not runway.get("firstShortDebit"):
                skipped.append({"memberId": m["memberId"], "reason": "ok-no-alert"})
                continue
            if not force and not sip.should_send_alert(runway, today=today_iso):
                skipped.append({
                    "memberId": m["memberId"],
                    "reason": "not-alert-day",
                    "alertOn": runway.get("alertOn"),
                })
                continue
            if not phones:
                skipped.append({"memberId": m["memberId"], "reason": "no-notify-phones"})
                continue
            dedupe = f"{m['memberId']}:{today_iso}:{runway.get('firstShortDebit')}"
            existing = await _db().sip_alert_logs.find_one({"dedupeKey": dedupe})
            if existing and not force:
                skipped.append({"memberId": m["memberId"], "reason": "already-sent"})
                continue
            text = sip.alert_message(m, runway)
            vars_ = sip.alert_template_vars(m, runway)
            wa_cfg = await wa.get_config()
            tid = (wa_cfg.get("templates") or {}).get("sipLow") or wa.DEFAULT_TEMPLATES.get("sipLow") or "sip_balance_alert"
            results = []
            for phone in phones:
                try:
                    # Prefer approved Utility template (works outside 24h session).
                    res = await wa.send_template(
                        phone, tid, vars_, name=m.get("name") or "SIP",
                    )
                    if not res.get("ok"):
                        res = await wa.send_session_text(
                            phone, text, name=m.get("name") or "SIP",
                        )
                except Exception as exc:  # noqa: BLE001 — never break the loop
                    try:
                        res = await wa.send_session_text(
                            phone, text, name=m.get("name") or "SIP",
                        )
                        res = {**(res if isinstance(res, dict) else {}), "fallback": True, "templateError": str(exc)}
                    except Exception as exc2:  # noqa: BLE001
                        res = {"ok": False, "error": str(exc2), "templateError": str(exc)}
                results.append({
                    "phone": phone,
                    "templateId": tid,
                    **(res if isinstance(res, dict) else {"ok": False}),
                })
            log = {
                "alertId": f"SA{uuid.uuid4().hex[:10].upper()}",
                "dedupeKey": dedupe,
                "memberId": m["memberId"],
                "memberName": m.get("name"),
                "sendDate": today_iso,
                "shortDebitDate": runway.get("firstShortDebit"),
                "alertOn": runway.get("alertOn"),
                "phones": phones,
                "text": text,
                "templateId": tid,
                "templateVariables": vars_,
                "results": results,
                "status": "sent" if any(r.get("ok") for r in results) else "failed",
                "createdAt": _utc_now(),
            }
            await _db().sip_alert_logs.insert_one(log)
            sent.append({k: v for k, v in log.items() if k != "_id"})
        return {
            "today": today_iso,
            "sent": sent,
            "skipped": skipped,
            "notifyPhones": phones,
        }

    @api.post("/sip/alerts/run")
    async def sip_run_alerts(force: bool = False, user=Depends(sip_user)):
        _owner(user)
        return await run_alerts(force=force)

    def _cron_ok(request: Request) -> bool:
        expected = (os.environ.get("CRON_TOKEN") or os.environ.get("BOTSPACE_CRON_TOKEN") or "").strip()
        if not expected:
            return False
        got = (request.headers.get("x-cron-token") or request.query_params.get("token") or "").strip()
        return bool(got) and got == expected

    @public.post("/sip/cron")
    async def sip_cron(request: Request, force: bool = False):
        if not _cron_ok(request):
            raise HTTPException(401, "Invalid cron token")
        return await run_alerts(force=force)

    async def scheduler_loop():
        """Daily SIP alert check — independent of CRM WhatsApp campaigns."""
        await asyncio.sleep(20)
        while True:
            try:
                day_key = f"sip_alert_{sip.today_ist()}"
                marker = await _db().sip_settings.find_one({"_id": day_key})
                if not marker:
                    out = await run_alerts(force=False)
                    await _db().sip_settings.replace_one(
                        {"_id": day_key},
                        {"_id": day_key, "ranAt": _utc_now(), "sent": len(out.get("sent") or [])},
                        upsert=True,
                    )
            except Exception:  # noqa: BLE001
                logger.exception("sip alert scheduler tick failed")
            await asyncio.sleep(15 * 60)

    # Expose for tests / startup hook (server.py starts scheduler_loop).
    register.run_alerts = run_alerts
    register.scheduler_loop = scheduler_loop
