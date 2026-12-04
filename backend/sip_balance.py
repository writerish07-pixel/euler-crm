"""Family SIP bank-balance runway — isolated from Euler CRM leads/deals.

Same Mongo process, own collections only. SIP debit is assumed on the 6th;
WhatsApp fires only when a member cannot cover a future debit, 10 days prior.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timedelta, timezone
from typing import Optional

IST = timezone(timedelta(hours=5, minutes=30))
DEBIT_DAY = 6
ALERT_LEAD_DAYS = 10
SETTINGS_ID = "sip"


def now_ist() -> datetime:
    return datetime.now(IST)


def today_ist() -> str:
    return now_ist().strftime("%Y-%m-%d")


def parse_date(value) -> Optional[date]:
    raw = str(value or "").strip()[:10]
    if not raw:
        return None
    try:
        return date.fromisoformat(raw)
    except ValueError:
        return None


def require_date(value, *, field: str = "date") -> str:
    """Accept date-only (YYYY-MM-DD). Reject datetimes / free text."""
    d = parse_date(value)
    if not d:
        raise ValueError(f"{field} must be YYYY-MM-DD")
    return d.isoformat()


def add_days(iso: str, days: int) -> str:
    d = parse_date(iso) or date.today()
    return (d + timedelta(days=days)).isoformat()


def debit_dates_from(today_iso: str, day_of_month: int = DEBIT_DAY, count: int = 12) -> list[str]:
    """Next SIP debit dates on day_of_month (default 6th), starting with the next one."""
    today = parse_date(today_iso) or date.today()
    day = int(day_of_month or DEBIT_DAY)
    out: list[str] = []
    start_offset = 1 if today.day >= day else 0
    y, m = today.year, today.month
    for i in range(count):
        tm = m + start_offset + i
        ty = y
        while tm > 12:
            tm -= 12
            ty += 1
        out.append(date(ty, tm, day).isoformat())
    return out


def money(value) -> float:
    try:
        return float(value or 0)
    except (TypeError, ValueError):
        return 0.0


def compute_runway(
    balance,
    sip_amount,
    *,
    today: Optional[str] = None,
    debit_day: int = DEBIT_DAY,
    alert_lead_days: int = ALERT_LEAD_DAYS,
) -> dict:
    """monthsCovered = floor(balance / sip). Alert only when a future debit fails."""
    bal = max(0.0, money(balance))
    amt = max(0.0, money(sip_amount))
    today_iso = (parse_date(today) or parse_date(today_ist()) or date.today()).isoformat()
    months_covered = int(bal // amt) if amt > 0 else 0
    remainder = (bal % amt) if amt > 0 else bal
    dates = debit_dates_from(today_iso, debit_day, max(months_covered + 2, 6))
    left = bal
    after_each = []
    for d in dates:
        before = left
        ok = amt > 0 and before >= amt
        after = before - amt if ok else before
        left = after
        after_each.append({
            "date": d,
            "before": round(before, 2),
            "after": round(after, 2),
            "ok": ok,
        })
    first_short = next((r for r in after_each if not r["ok"]), None)
    first_short_debit = first_short["date"] if first_short else None
    # LOW = cannot cover the next 6th. A later short still schedules WhatsApp
    # 10 days before that debit — silence until then.
    is_low = months_covered == 0 and amt > 0
    alert_on = (
        add_days(first_short_debit, -int(alert_lead_days or ALERT_LEAD_DAYS))
        if first_short_debit else None
    )
    return {
        "monthsCovered": months_covered,
        "remainder": round(remainder, 2),
        "firstShortDebit": first_short_debit,
        "alertOn": alert_on,
        "isLow": is_low,
        "afterEach": after_each,
        "debitDay": int(debit_day or DEBIT_DAY),
        "alertLeadDays": int(alert_lead_days or ALERT_LEAD_DAYS),
    }


def _inr_plain(n) -> str:
    """Indian grouping, no decimals — Meta template variables must be single-line."""
    try:
        return f"{int(round(float(n or 0))):,}"
    except (TypeError, ValueError):
        return "0"


def _one_line(v) -> str:
    """Meta rejects a template variable with newline, tab, CR, or 4+ spaces."""
    return re.sub(r"\s+", " ", str(v if v is not None else "")).strip() or "-"


def alert_template_vars(member: dict, runway: dict) -> list[str]:
    """Variables for Meta template `sip_balance_alert` ({{1}}…{{8}})."""
    name = _one_line(member.get("name") or "Member")
    if name == "-":
        name = "Member"
    bank = _one_line(member.get("bank") or "Bank")
    if bank == "-":
        bank = "Bank"
    last4 = str(member.get("accountLast4") or member.get("last4") or "----")[-4:]
    bal = money(member.get("balance"))
    sip_amt = money(member.get("sipAmount"))
    months = int(runway.get("monthsCovered") or 0)
    short = _one_line(runway.get("firstShortDebit") or "upcoming debit")
    need = max(0.0, sip_amt - money(runway.get("remainder")))
    return [
        name,
        bank,
        last4,
        _inr_plain(bal),
        str(months),
        _inr_plain(sip_amt),
        short,
        _inr_plain(need),
    ]


def alert_message(member: dict, runway: dict) -> str:
    name = (member.get("name") or "Member").strip()
    bank = (member.get("bank") or "Bank").strip()
    last4 = str(member.get("accountLast4") or member.get("last4") or "----")[-4:]
    bal = money(member.get("balance"))
    sip_amt = money(member.get("sipAmount"))
    short = runway.get("firstShortDebit") or "upcoming debit"
    need = max(0.0, sip_amt - money(runway.get("remainder")))
    months = int(runway.get("monthsCovered") or 0)
    debit_day = int(runway.get("debitDay") or DEBIT_DAY)
    return (
        f"SIP Balance alert\n"
        f"Member: {name}\n"
        f"Bank: {bank} ···{last4}\n"
        f"Balance: ₹{bal:,.0f} (covers {months} month/s @ ₹{sip_amt:,.0f})\n"
        f"SIP debit day: {debit_day}th\n"
        f"Short on: {short}\n"
        f"Please deposit at least ₹{need:,.0f} before then so {name}'s SIP does not fail."
    )


def should_send_alert(runway: dict, *, today: Optional[str] = None) -> bool:
    """WhatsApp only on the alert date (10 days before first unpayable debit).

    No message when runway is healthy for that day — including members who still
    have months covered but are not yet at alertOn.
    """
    alert_on = runway.get("alertOn")
    if not alert_on or not runway.get("firstShortDebit"):
        return False
    today_iso = (parse_date(today) or parse_date(today_ist()) or date.today()).isoformat()
    return alert_on == today_iso


def normalize_phones(raw) -> list[str]:
    if raw is None:
        return []
    if isinstance(raw, str):
        parts = [p.strip() for p in raw.replace(",", "\n").splitlines()]
    elif isinstance(raw, (list, tuple)):
        parts = [str(p).strip() for p in raw]
    else:
        parts = []
    out = []
    seen = set()
    for p in parts:
        if not p:
            continue
        digits = "".join(ch for ch in p if ch.isdigit())
        key = digits[-10:] if len(digits) >= 10 else digits or p
        if key in seen:
            continue
        seen.add(key)
        out.append(p if p.startswith("+") else (f"+91{key}" if len(key) == 10 else p))
    return out


def public_member(doc: dict, *, debit_day: int = DEBIT_DAY, alert_lead_days: int = ALERT_LEAD_DAYS,
                  today: Optional[str] = None) -> dict:
    row = {k: v for k, v in (doc or {}).items() if k != "_id"}
    runway = compute_runway(
        row.get("balance"), row.get("sipAmount"),
        today=today, debit_day=debit_day, alert_lead_days=alert_lead_days,
    )
    row["runway"] = runway
    return row
