"""Dealer Trade Advance (TA) — tranche register + finance auto-consume.

A TA draw credits the dealer from a financer (e.g. Shriram ₹1 Cr). Each
Finance-mode receipt on a lead for that financer consumes the oldest open
tranche (FIFO). WhatsApp daily / day-25 / low-balance alerts read this
collection; they never change customer payable by themselves.
"""
from __future__ import annotations

import hashlib
import json
import logging
import uuid
from datetime import date, datetime, timedelta, timezone
from typing import Optional

import commercial as ce

logger = logging.getLogger("euler.trade_advance")

COLLECTION = "trade_advances"
TENURE_DAYS = 30
DAY25_ALERT = 25
LOW_BALANCE_RS = 1_000_000.0  # ₹10 lakh per tranche
STATUS_OPEN = "Open"
STATUS_CLOSED = "Closed"


def _db():
    import server
    return server.db


def today_iso() -> str:
    import server
    return server.today()


def _parse_day(raw) -> Optional[date]:
    s = str(raw or "").strip()[:10]
    if len(s) != 10 or s[4] != "-" or s[7] != "-":
        return None
    try:
        return date.fromisoformat(s)
    except ValueError:
        return None


def due_on(drawn_on: str) -> str:
    d = _parse_day(drawn_on) or date.today()
    return (d + timedelta(days=TENURE_DAYS)).isoformat()


def days_since_drawn(drawn_on: str, on: Optional[str] = None) -> int:
    start = _parse_day(drawn_on)
    end = _parse_day(on) or date.today()
    if not start:
        return 0
    return max(0, (end - start).days)


def balance_of(doc: dict) -> float:
    drawn = ce.round2(ce.num(doc.get("drawnAmount")))
    consumed = ce.round2(ce.num(doc.get("consumed")))
    repaid = ce.round2(ce.num(doc.get("repaid")))
    return ce.round2(max(0.0, drawn - consumed - repaid))


def public_row(doc: dict, on: Optional[str] = None) -> dict:
    if not doc:
        return {}
    if doc.get("pendingDeletion"):
        return {
            **public_row(doc["pendingDeletion"]["original"], on=on),
            "status": "Deleting",
        }
    bal = balance_of(doc)
    drawn_on = str(doc.get("drawnOn") or "")[:10]
    return {
        "trancheId": doc.get("trancheId"),
        "financer": doc.get("financer") or "",
        "drawnAmount": ce.round2(ce.num(doc.get("drawnAmount"))),
        "drawnOn": drawn_on,
        "dueOn": str(doc.get("dueOn") or due_on(drawn_on))[:10],
        "consumed": ce.round2(ce.num(doc.get("consumed"))),
        "repaid": ce.round2(ce.num(doc.get("repaid"))),
        "balance": bal,
        "status": doc.get("status") or STATUS_OPEN,
        "reference": doc.get("reference") or "",
        "daysSinceDrawn": days_since_drawn(drawn_on, on),
        "daysLeft": max(0, TENURE_DAYS - days_since_drawn(drawn_on, on)),
        "whatsappDay25SentOn": doc.get("whatsappDay25SentOn") or "",
        "whatsappLowBalanceSentOn": doc.get("whatsappLowBalanceSentOn") or "",
    }


async def list_tranches(*, status: Optional[str] = None, financer: Optional[str] = None) -> list:
    filt = {}
    if status:
        filt["status"] = status
    if financer:
        filt["financer"] = str(financer).strip()
    rows = await _db()[COLLECTION].find(filt).sort([("drawnOn", 1), ("createdAt", 1)]).to_list(500)
    on = today_iso()
    return [public_row(r, on) for r in rows]


async def list_open(financer: Optional[str] = None) -> list:
    rows = await list_tranches(status=STATUS_OPEN, financer=financer)
    return [r for r in rows if r.get("balance", 0) > 0.01]


class FinanceFilesChanged(ValueError):
    """The open finance files changed after the user reviewed them."""


def _is_open_finance_for(f: dict, name: str) -> bool:
    if str(f.get("financer") or "").strip().lower() != name:
        return False
    if str(f.get("status") or "") == "Received":
        return False
    return ce.round2(ce.num(f.get("fileOutstanding"))) > 0.01


async def open_finance_files(financer: str) -> list:
    """Open finance files of one financer with outstanding not yet covered by TA."""
    name = str(financer or "").strip().lower()
    if not name:
        return []
    files = await _db().finance.find({}).sort(
        [("lastUpdated", 1), ("fileNumber", 1)]).to_list(1000)
    candidates = [f for f in files if _is_open_finance_for(f, name)]
    if not candidates:
        return []
    covered_by = {}
    async for t in _db()[COLLECTION].find(
            {"adjustments.0": {"$exists": True}}, {"adjustments": 1}):
        for adj in (t.get("adjustments") or []):
            fn = str(adj.get("financeFileNumber") or "").strip()
            if fn:
                covered_by[fn] = ce.round2(covered_by.get(fn, 0.0) + ce.num(adj.get("amount")))
    out = []
    for f in candidates:
        fn = str(f.get("fileNumber") or "").strip()
        outstanding = ce.round2(ce.num(f.get("fileOutstanding")))
        covered = covered_by.get(fn, 0.0) if fn else 0.0
        uncovered = ce.round2(max(0.0, outstanding - covered))
        if uncovered <= 0.01:
            continue
        out.append({
            "fileNumber": fn,
            "leadId": f.get("leadId") or "",
            "customerName": f.get("customerName") or "",
            "financer": f.get("financer") or "",
            "fileOutstanding": outstanding,
            "taCoveredAmount": covered,
            "outstanding": uncovered,
        })
    return out


def _adjustment_day(adj: dict, tranche: dict) -> str:
    as_of = str(adj.get("asOf") or "")[:10]
    if _parse_day(as_of):
        return as_of
    at = str(adj.get("at") or "")
    if at:
        try:
            dt = datetime.fromisoformat(at.replace("Z", "+00:00"))
            if dt.tzinfo is not None:
                dt = dt.astimezone(timezone(timedelta(hours=5, minutes=30)))
            return dt.date().isoformat()
        except ValueError:
            pass
    return str(tranche.get("drawnOn") or "")[:10]


async def adjusted_finance_files() -> dict:
    """Read-only list of files adjusted against each financer's Trade Advances."""
    tranches = await _db()[COLLECTION].find({}).sort(
        [("drawnOn", 1), ("createdAt", 1)]).to_list(None)
    tranches = [t for t in tranches if not t.get("pendingDeletion")]

    file_numbers = set()
    lead_ids = set()
    for t in tranches:
        for adj in (t.get("adjustments") or []):
            fn = str(adj.get("financeFileNumber") or "").strip()
            if fn:
                file_numbers.add(fn)
            elif adj.get("leadId"):
                lead_ids.add(adj["leadId"])

    files_by_number = {}
    files_by_lead = {}
    if file_numbers:
        async for f in _db().finance.find({"fileNumber": {"$in": list(file_numbers)}}):
            files_by_number[str(f.get("fileNumber") or "").strip()] = f
    if lead_ids:
        async for f in _db().finance.find({"leadId": {"$in": list(lead_ids)}}):
            files_by_lead.setdefault(f.get("leadId"), f)

    financers = {}
    rows = []
    for t in tranches:
        financer = str(t.get("financer") or "").strip()
        key = financer.lower()
        summary = financers.setdefault(key, {
            "financer": financer, "drawnAmount": 0.0, "adjustedAmount": 0.0,
            "balance": 0.0, "fileCount": 0,
        })
        summary["drawnAmount"] = ce.round2(summary["drawnAmount"] + ce.num(t.get("drawnAmount")))
        summary["balance"] = ce.round2(
            summary["balance"] + (balance_of(t) if (t.get("status") or STATUS_OPEN) == STATUS_OPEN else 0.0))

        grouped = {}
        for i, adj in enumerate(t.get("adjustments") or []):
            amount = ce.round2(ce.num(adj.get("amount")))
            if amount <= 0:
                continue
            fn = str(adj.get("financeFileNumber") or "").strip()
            lead_id = adj.get("leadId") or ""
            f = files_by_number.get(fn) if fn else files_by_lead.get(lead_id)
            f = f or {}
            display_fn = fn or str(f.get("fileNumber") or "").strip()
            group_key = display_fn or lead_id or f"adjustment-{i}"
            day = _adjustment_day(adj, t)
            if group_key not in grouped:
                grouped[group_key] = {
                    "id": f"{t.get('trancheId')}-{i}",
                    "financer": financer,
                    "trancheId": t.get("trancheId") or "",
                    "drawnOn": str(t.get("drawnOn") or "")[:10],
                    "drawnAmount": ce.round2(ce.num(t.get("drawnAmount"))),
                    "reference": t.get("reference") or "",
                    "taStatus": t.get("status") or STATUS_OPEN,
                    "fileNumber": display_fn,
                    "leadId": lead_id or f.get("leadId") or "",
                    "customerName": f.get("customerName") or adj.get("customerName") or "",
                    "adjustedAmount": 0.0,
                    "adjustedOn": day,
                    "fileOutstanding": ce.round2(ce.num(f.get("fileOutstanding"))) if f else None,
                    "remaining": effective_file_open(f) if f else None,
                    "fileStatus": f.get("status") or "",
                }
                rows.append(grouped[group_key])
            r = grouped[group_key]
            r["adjustedAmount"] = ce.round2(r["adjustedAmount"] + amount)
            if day > r["adjustedOn"]:
                r["adjustedOn"] = day
            summary["adjustedAmount"] = ce.round2(summary["adjustedAmount"] + amount)

    for key, summary in financers.items():
        summary["fileCount"] = len({
            r["fileNumber"] or r["leadId"] or r["id"]
            for r in rows if r["financer"].lower() == key
        })
    return {
        "financers": sorted(financers.values(), key=lambda x: x["financer"].lower()),
        "rows": rows,
    }


async def create_tranche(*, financer: str, amount: float, drawn_on: Optional[str] = None,
                         reference: str = "", act: Optional[dict] = None,
                         adjust_file_numbers: Optional[list] = None,
                         reviewed_file_numbers: Optional[list] = None) -> dict:
    financer = str(financer or "").strip()
    amount = ce.round2(max(0.0, ce.num(amount)))
    if not financer:
        raise ValueError("Financer is required for Trade Advance")
    if amount <= 0:
        raise ValueError("Trade Advance amount must be greater than zero")
    drawn = str(drawn_on or today_iso())[:10]
    if not _parse_day(drawn):
        raise ValueError("drawnOn must be YYYY-MM-DD")
    selection = {}
    if adjust_file_numbers is not None:
        chosen = list(dict.fromkeys(str(fn or "").strip() for fn in adjust_file_numbers))
        eligible = await open_finance_files(financer)
        by_file = {f["fileNumber"]: f for f in eligible}
        if reviewed_file_numbers is not None:
            reviewed = {str(fn or "").strip() for fn in reviewed_file_numbers}
            if any(fn not in reviewed for fn in by_file):
                raise FinanceFilesChanged(
                    "Open finance files changed. Review the files again before saving.")
        if any(not fn or fn not in by_file for fn in chosen):
            raise FinanceFilesChanged(
                "A selected finance file is no longer open for this financer. Review the files again before saving.")
        chosen_set = set(chosen)
        declined = [f for f in eligible if f["fileNumber"] not in chosen_set]
        selection = {
            "selectiveAdjustment": True,
            "approvedFileNumbers": chosen,
            "declinedFileNumbers": [f["fileNumber"] for f in declined],
            "declinedLeadIds": [f["leadId"] for f in declined if f.get("leadId")],
        }
    tranche_id = f"TA{uuid.uuid4().hex[:10].upper()}"
    doc = {
        "trancheId": tranche_id,
        "financer": financer,
        "drawnAmount": amount,
        "drawnOn": drawn,
        "dueOn": due_on(drawn),
        "consumed": 0.0,
        "repaid": 0.0,
        "status": STATUS_OPEN,
        "reference": str(reference or "").strip(),
        "adjustments": [],
        **selection,
        "whatsappDay25SentOn": "",
        "whatsappLowBalanceSentOn": "",
        "createdAt": datetime.now(timezone.utc).isoformat(),
        "createdBy": (act or {}).get("email") or "",
        "lastUpdated": datetime.now(timezone.utc).isoformat(),
    }
    await _db()[COLLECTION].insert_one(doc)
    # If Finance files for this financer already have outstanding, consume this
    # new tranche against them immediately (same dealer-OD ledger as receipt path).
    back = await consume_existing_finance_for_tranche(tranche_id)
    fresh = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
    row = public_row(fresh or doc)
    row["backAdjusted"] = back.get("adjusted", 0.0)
    row["backAdjustedFiles"] = back.get("files", 0)
    return row


async def _ta_covered_for_file(file_number: str) -> float:
    """Sum of TA adjustments already tagged to this finance file (any tranche)."""
    fn = str(file_number or "").strip()
    if not fn:
        return 0.0
    rows = await _db()[COLLECTION].find({"adjustments.financeFileNumber": fn}).to_list(200)
    total = 0.0
    for r in rows:
        for adj in (r.get("adjustments") or []):
            if str(adj.get("financeFileNumber") or "").strip() == fn:
                total = ce.round2(total + ce.num(adj.get("amount")))
    return total


def effective_file_open(file_doc) -> float:
    """Amount still open from the financer after cash, finance settle, and TA cover.

    fileOutstanding on disk stays sanctioned − received (− settled). TA cover is
    dealer OD allocated against that open slice — it is not a financer receipt.
    """
    f = file_doc or {}
    raw = ce.num(f.get("fileOutstanding"))
    if raw <= 0 and "sanctionedAmount" in f:
        raw = ce.round2(max(
            0.0,
            ce.num(f.get("sanctionedAmount"))
            - ce.num(f.get("receivedAgainstFile"))
            - ce.num(f.get("settledInFinanceAmount"))))
    covered = ce.num(f.get("taCoveredAmount"))
    return ce.round2(max(0.0, raw - covered))


async def sync_file_ta_cover(file_number: str) -> float:
    """Persist taCoveredAmount on the finance file from TA adjustments."""
    fn = str(file_number or "").strip()
    if not fn:
        return 0.0
    covered = await _ta_covered_for_file(fn)
    f = await _db().finance.find_one({"fileNumber": fn})
    if not f:
        return covered
    if abs(ce.num(f.get("taCoveredAmount")) - covered) > 0.005:
        await _db().finance.update_one(
            {"fileNumber": fn},
            {"$set": {"taCoveredAmount": covered, "lastUpdated": (
                f.get("lastUpdated") or "")}},
        )
    return covered


async def heal_all_file_ta_covers() -> int:
    """Stamp taCoveredAmount on every FN that has TA adjustments (idempotent)."""
    rows = await _db()[COLLECTION].find({"adjustments.0": {"$exists": True}}).to_list(2000)
    files = set()
    for r in rows:
        for adj in (r.get("adjustments") or []):
            fn = str(adj.get("financeFileNumber") or "").strip()
            if fn:
                files.add(fn)
    for fn in files:
        await sync_file_ta_cover(fn)
    return len(files)


async def consume_existing_finance_for_tranche(tranche_id: str) -> dict:
    """FIFO-consume this tranche against open Finance file outstanding for its financer.

    Does not change customer payable or fileOutstanding — dealer OD only.
    Skips exposure already covered by prior TA adjustments on the same file.
    """
    row = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
    if not row or balance_of(row) <= 0.01:
        return {"adjusted": 0.0, "files": 0, "splits": []}
    financer = str(row.get("financer") or "").strip()
    name = financer.lower()
    if not name:
        return {"adjusted": 0.0, "files": 0, "splits": []}

    files = await _db().finance.find({}).sort(
        [("lastUpdated", 1), ("fileNumber", 1)]).to_list(1000)
    open_files = []
    for f in files:
        if str(f.get("financer") or "").strip().lower() != name:
            continue
        if str(f.get("status") or "") == "Received":
            continue
        outstanding = ce.round2(ce.num(f.get("fileOutstanding")))
        if outstanding <= 0.01:
            continue
        open_files.append(f)

    adjusted = 0.0
    splits = []
    for f in open_files:
        row = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
        if not row or balance_of(row) <= 0.01:
            break
        fn = str(f.get("fileNumber") or "").strip()
        if row.get("selectiveAdjustment") and fn not in (row.get("approvedFileNumbers") or []):
            continue
        outstanding = ce.round2(ce.num(f.get("fileOutstanding")))
        covered = await _ta_covered_for_file(fn)
        uncovered = ce.round2(max(0.0, outstanding - covered))
        take = ce.round2(min(balance_of(row), uncovered))
        if take <= 0.01:
            continue
        adj = {
            "at": datetime.now(timezone.utc).isoformat(),
            "amount": take,
            "leadId": f.get("leadId") or "",
            "receiptNumber": "",
            "financeFileNumber": fn,
            "customerName": f.get("customerName") or "",
            "source": "existing-finance",
            "asOf": str(row.get("drawnOn") or "")[:10],
        }
        if await _try_consume_one(row, take, adj):
            adjusted = ce.round2(adjusted + take)
            splits.append({"trancheId": tranche_id, "fileNumber": fn,
                           "leadId": f.get("leadId") or "", "amount": take})
            await sync_file_ta_cover(fn)
    return {"adjusted": adjusted, "files": len(splits), "splits": splits}


async def _open_fifo(financer: str, as_of: Optional[str] = None) -> list:
    """Oldest open tranches for this financer with remaining balance.

    as_of (YYYY-MM-DD): only tranches drawn on or before that business date —
    a backdated Finance receipt must not consume a draw that did not exist yet.
    """
    name = str(financer or "").strip().lower()
    if not name:
        return []
    as_day = _parse_day(as_of) if as_of else None
    rows = await _db()[COLLECTION].find({"status": STATUS_OPEN}).sort(
        [("drawnOn", 1), ("createdAt", 1)]).to_list(200)
    out = []
    for r in rows:
        if str(r.get("financer") or "").strip().lower() != name:
            continue
        if as_day:
            drawn = _parse_day(r.get("drawnOn"))
            if drawn and drawn > as_day:
                continue
        if balance_of(r) <= 0.01:
            continue
        out.append(r)
    return out


async def _try_consume_one(row: dict, take: float, adj: dict) -> bool:
    """Atomic consume with optimistic lock on consumed+repaid. Returns True if applied."""
    take = ce.round2(take)
    if take <= 0.01:
        return False
    res = await _db()[COLLECTION].update_one(
        {
            "trancheId": row["trancheId"],
            "status": STATUS_OPEN,
            # Same snapshot the caller read — concurrent consume/repay loses and retries.
            "consumed": ce.num(row.get("consumed")),
            "repaid": ce.num(row.get("repaid")),
        },
        {
            "$inc": {"consumed": take},
            "$push": {"adjustments": adj},
            "$set": {"lastUpdated": datetime.now(timezone.utc).isoformat()},
        },
    )
    if not res.modified_count:
        return False
    fresh = await _db()[COLLECTION].find_one({"trancheId": row["trancheId"]})
    if fresh and balance_of(fresh) <= 0.01:
        await _db()[COLLECTION].update_one(
            {"trancheId": row["trancheId"], "pendingDeletion": {"$exists": False}},
            {"$set": {"status": STATUS_CLOSED, "closedAt": datetime.now(timezone.utc).isoformat(),
                      "closedReason": "consumed"}},
        )
    return True


async def consume_for_finance(*, financer: str, amount: float, lead_id: str = "",
                              receipt_number: str = "", finance_file_number: str = "",
                              customer_name: str = "", as_of: Optional[str] = None) -> dict:
    """FIFO-consume open TA for this financer. Does not touch customer payable.

    Returns {adjusted, trancheId, remainingOnTranche, openBalanceForFinancer}.
    """
    want = ce.round2(max(0.0, ce.num(amount)))
    if want <= 0 or not str(financer or "").strip():
        return {"adjusted": 0.0, "trancheId": "", "splits": []}
    left = want
    splits = []
    # A few full FIFO passes so a lost optimistic lock can land on the refreshed balance.
    for _pass in range(3):
        if left <= 0.01:
            break
        progressed = False
        for row in await _open_fifo(financer, as_of=as_of):
            if left <= 0.01:
                break
            if row.get("selectiveAdjustment"):
                fn = str(finance_file_number or "").strip()
                if fn:
                    if fn in (row.get("declinedFileNumbers") or []):
                        continue
                elif lead_id and lead_id in (row.get("declinedLeadIds") or []):
                    continue
            bal = balance_of(row)
            take = ce.round2(min(bal, left))
            if take <= 0.01:
                continue
            adj = {
                "at": datetime.now(timezone.utc).isoformat(),
                "amount": take,
                "leadId": lead_id,
                "receiptNumber": receipt_number,
                "financeFileNumber": finance_file_number,
                "customerName": customer_name,
                "asOf": str(as_of or "")[:10],
            }
            if await _try_consume_one(row, take, adj):
                splits.append({"trancheId": row["trancheId"], "amount": take})
                left = ce.round2(left - take)
                progressed = True
        if not progressed:
            break
    adjusted = ce.round2(want - left)
    fn = str(finance_file_number or "").strip()
    if fn and adjusted > 0.01:
        await sync_file_ta_cover(fn)
    open_bal = ce.round2(sum(r["balance"] for r in await list_open(financer)))
    return {
        "adjusted": adjusted,
        "trancheId": (splits[0]["trancheId"] if splits else ""),
        "splits": splits,
        "openBalanceForFinancer": open_bal,
    }


async def _release_adjustments(rows: list, match_fn) -> float:
    """Give back consumed amounts whose adjustments match match_fn(adj)."""
    released = 0.0
    for row in rows or []:
        keep = []
        give_back = 0.0
        for adj in (row.get("adjustments") or []):
            if match_fn(adj):
                give_back = ce.round2(give_back + ce.num(adj.get("amount")))
            else:
                keep.append(adj)
        if give_back <= 0:
            continue
        # Optimistic: only if consumed still matches what we read.
        new_consumed = ce.round2(max(0.0, ce.num(row.get("consumed")) - give_back))
        res = await _db()[COLLECTION].update_one(
            {"trancheId": row["trancheId"], "consumed": ce.num(row.get("consumed")), "pendingDeletion": {"$exists": False}},
            {"$set": {
                "consumed": new_consumed,
                "adjustments": keep,
                "lastUpdated": datetime.now(timezone.utc).isoformat(),
                "status": STATUS_OPEN,
            }, "$unset": {"closedAt": "", "closedReason": ""}},
        )
        if res.modified_count:
            released = ce.round2(released + give_back)
        else:
            # Concurrent update — retry once from a fresh read of this tranche.
            fresh = await _db()[COLLECTION].find_one({"trancheId": row["trancheId"]})
            if not fresh:
                continue
            keep2, give2 = [], 0.0
            for adj in (fresh.get("adjustments") or []):
                if match_fn(adj):
                    give2 = ce.round2(give2 + ce.num(adj.get("amount")))
                else:
                    keep2.append(adj)
            if give2 <= 0:
                continue
            new_c = ce.round2(max(0.0, ce.num(fresh.get("consumed")) - give2))
            await _db()[COLLECTION].update_one(
                {"trancheId": fresh["trancheId"], "pendingDeletion": {"$exists": False}},
                {"$set": {
                    "consumed": new_c, "adjustments": keep2,
                    "lastUpdated": datetime.now(timezone.utc).isoformat(),
                    "status": STATUS_OPEN,
                }, "$unset": {"closedAt": "", "closedReason": ""}},
            )
            released = ce.round2(released + give2)
    return released


async def _file_numbers_from_rows(rows, match_fn) -> set:
    files = set()
    for row in rows or []:
        for adj in (row.get("adjustments") or []):
            if match_fn(adj):
                fn = str(adj.get("financeFileNumber") or "").strip()
                if fn:
                    files.add(fn)
    return files


async def release_for_receipt(receipt_number: str) -> float:
    """Undo TA consume when a Finance receipt is deleted. Returns amount released."""
    rn = str(receipt_number or "").strip()
    if not rn:
        return 0.0
    rows = await _db()[COLLECTION].find({"adjustments.receiptNumber": rn}).to_list(50)
    if not rows:
        return 0.0
    match = lambda adj: str(adj.get("receiptNumber") or "") == rn
    files = await _file_numbers_from_rows(rows, match)
    released = await _release_adjustments(rows, match)
    for fn in files:
        await sync_file_ta_cover(fn)
    return released


async def release_for_lead(lead_id: str) -> float:
    """Undo every TA consume tied to a lead (lead delete cascade)."""
    lid = str(lead_id or "").strip()
    if not lid:
        return 0.0
    rows = await _db()[COLLECTION].find({"adjustments.leadId": lid}).to_list(100)
    if not rows:
        return 0.0
    match = lambda adj: str(adj.get("leadId") or "") == lid
    files = await _file_numbers_from_rows(rows, match)
    released = await _release_adjustments(rows, match)
    for fn in files:
        await sync_file_ta_cover(fn)
    return released


async def release_for_file_amount(finance_file_number: str, amount: float) -> float:
    """Release up to `amount` of TA consume tagged to this finance file (LIFO).

    Used when finance shortfall is converted to customer collectable — the
    reversed commitment should free the same OD that was consumed against the file.
    Partial peel on the newest matching adjustment when needed.
    """
    fn = str(finance_file_number or "").strip()
    left = ce.round2(max(0.0, ce.num(amount)))
    if not fn or left <= 0.01:
        return 0.0
    rows = await _db()[COLLECTION].find({"adjustments.financeFileNumber": fn}).to_list(100)
    if not rows:
        return 0.0
    # Newest draws first so older receipt links stay intact when only a slice reverses.
    rows = sorted(
        rows,
        key=lambda r: (str(r.get("drawnOn") or ""), str(r.get("createdAt") or "")),
        reverse=True,
    )
    released = 0.0
    for row in rows:
        if left <= 0.01:
            break
        for _attempt in range(3):
            fresh = await _db()[COLLECTION].find_one({"trancheId": row["trancheId"]})
            if not fresh:
                break
            adjs = list(fresh.get("adjustments") or [])
            keep = []
            give_back = 0.0
            still = left
            for adj in reversed(adjs):
                if still <= 0.01 or str(adj.get("financeFileNumber") or "") != fn:
                    keep.insert(0, adj)
                    continue
                adj_amt = ce.round2(ce.num(adj.get("amount")))
                take = ce.round2(min(adj_amt, still))
                if take + 0.01 >= adj_amt:
                    give_back = ce.round2(give_back + adj_amt)
                    still = ce.round2(still - adj_amt)
                else:
                    shrunk = dict(adj)
                    shrunk["amount"] = ce.round2(adj_amt - take)
                    keep.insert(0, shrunk)
                    give_back = ce.round2(give_back + take)
                    still = ce.round2(still - take)
            if give_back <= 0.01:
                break
            new_consumed = ce.round2(max(0.0, ce.num(fresh.get("consumed")) - give_back))
            res = await _db()[COLLECTION].update_one(
                {"trancheId": fresh["trancheId"], "consumed": ce.num(fresh.get("consumed")), "pendingDeletion": {"$exists": False}},
                {"$set": {
                    "consumed": new_consumed,
                    "adjustments": keep,
                    "lastUpdated": datetime.now(timezone.utc).isoformat(),
                    "status": STATUS_OPEN,
                }, "$unset": {"closedAt": "", "closedReason": ""}},
            )
            if res.modified_count:
                released = ce.round2(released + give_back)
                left = still
                break
    if released > 0.01:
        await sync_file_ta_cover(fn)
    return released


async def repay_tranche(tranche_id: str, amount: float, *, act: Optional[dict] = None) -> dict:
    """Dealer pays leftover TA back to the financer (clear for new draw)."""
    pay = ce.round2(max(0.0, ce.num(amount)))
    if pay <= 0:
        raise ValueError("Repay amount must be greater than zero")
    for _attempt in range(3):
        row = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
        if not row:
            raise ValueError("Trade Advance tranche not found")
        if row.get("pendingDeletion"):
            raise ValueError("Trade Advance deletion is pending")
        bal = balance_of(row)
        if pay > bal + 0.01:
            raise ValueError(f"Repay ₹{pay} exceeds balance ₹{bal}")
        res = await _db()[COLLECTION].update_one(
            {
                "trancheId": tranche_id,
                "consumed": ce.num(row.get("consumed")),
                "repaid": ce.num(row.get("repaid")),
                "pendingDeletion": {"$exists": False},
            },
            {"$inc": {"repaid": pay}, "$set": {
                "lastUpdated": datetime.now(timezone.utc).isoformat(),
                "lastRepaidBy": (act or {}).get("email") or "",
            }},
        )
        if not res.modified_count:
            continue
        fresh = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
        if fresh and balance_of(fresh) <= 0.01:
            await _db()[COLLECTION].update_one(
                {"trancheId": tranche_id, "pendingDeletion": {"$exists": False}},
                {"$set": {"status": STATUS_CLOSED, "closedAt": datetime.now(timezone.utc).isoformat(),
                          "closedReason": "repaid"}},
            )
            fresh = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
        return public_row(fresh)
    raise ValueError("Trade Advance was updated by someone else — retry the repay")


class TradeAdvanceNotFound(ValueError):
    pass


class TradeAdvanceChanged(ValueError):
    pass


def _deletion_revision(row: dict) -> str:
    data = {
        "trancheId": row.get("trancheId"),
        "financer": row.get("financer"),
        "drawnAmount": row.get("drawnAmount"),
        "consumed": row.get("consumed"),
        "repaid": row.get("repaid"),
        "adjustments": row.get("adjustments") or [],
    }
    return hashlib.sha256(json.dumps(data, sort_keys=True, default=str).encode()).hexdigest()


def _deletion_preview(row: dict) -> dict:
    pending = row.get("pendingDeletion")
    original = pending.get("original") if pending else row
    adjustments = [dict(a) for a in (original.get("adjustments") or [])]
    return {
        **public_row(original),
        "adjustments": adjustments,
        "reversedAmount": ce.round2(sum(ce.num(a.get("amount")) for a in adjustments)),
        "revision": _deletion_revision(original),
        "deletionPending": bool(pending),
    }


async def deletion_preview(tranche_id: str) -> dict:
    row = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
    if not row:
        raise TradeAdvanceNotFound("Trade Advance tranche not found")
    return _deletion_preview(row)


async def _reverse_payment_ta_metadata(tranche_id: str):
    """Remove this TA's adjustment from payment metadata; keep every payment."""
    query = {"$or": [
        {"tradeAdvanceTrancheId": tranche_id},
        {"tradeAdvanceSplits.trancheId": tranche_id},
    ]}
    payments = await _db().payments.find(query).to_list(None)
    for p in payments:
        splits = list(p.get("tradeAdvanceSplits") or [])
        if splits:
            remaining = [s for s in splits if s.get("trancheId") != tranche_id]
            removed = ce.round2(sum(
                ce.num(s.get("amount")) for s in splits if s.get("trancheId") == tranche_id))
            adjusted = ce.round2(max(0.0, ce.num(p.get("tradeAdvanceAdjusted")) - removed))
            if not remaining:
                adjusted = 0.0
        else:
            remaining = []
            adjusted = 0.0
        await _db().payments.update_one({"_id": p["_id"]}, {"$set": {
            "tradeAdvanceAdjusted": adjusted,
            "tradeAdvanceTrancheId": (remaining[0].get("trancheId") or "") if remaining else "",
            "tradeAdvanceSplits": remaining,
        }})


async def delete_tranche(tranche_id: str, *, reason: str = "", revision: Optional[str] = None,
                         act: Optional[dict] = None) -> dict:
    """Delete a wrongly recorded TA and reverse only the adjustments made by it."""
    import server

    row = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
    if not row:
        raise TradeAdvanceNotFound("Trade Advance tranche not found")

    if not row.get("pendingDeletion"):
        if revision and revision != _deletion_revision(row):
            raise TradeAdvanceChanged(
                "This Trade Advance changed. Review its adjustments again before deleting.")
        original = {k: v for k, v in row.items() if k != "_id"}
        snapshot = {"trancheId": tranche_id, "pendingDeletion": {"$exists": False}}
        for key in ("consumed", "repaid", "adjustments", "status"):
            snapshot[key] = row[key] if key in row else {"$exists": False}
        now = datetime.now(timezone.utc).isoformat()
        res = await _db()[COLLECTION].update_one(snapshot, {"$set": {
            "status": "Deleting",
            "consumed": 0.0,
            "adjustments": [],
            "lastUpdated": now,
            "pendingDeletion": {
                "original": original,
                "reason": str(reason or "").strip(),
                "actor": dict(act or {}),
                "at": now,
                "auditId": f"AUD{uuid.uuid4().hex[:14]}",
            },
        }})
        if not res.modified_count:
            raise TradeAdvanceChanged(
                "This Trade Advance changed. Review its adjustments again before deleting.")
        row = await _db()[COLLECTION].find_one({"trancheId": tranche_id})
        if not row:
            raise TradeAdvanceNotFound("Trade Advance tranche not found")

    pending = row["pendingDeletion"]
    original = pending["original"]
    preview = _deletion_preview(row)
    files = list(dict.fromkeys(
        str(a.get("financeFileNumber") or "").strip()
        for a in (original.get("adjustments") or [])
        if str(a.get("financeFileNumber") or "").strip()
    ))
    for fn in files:
        await sync_file_ta_cover(fn)
    await _reverse_payment_ta_metadata(tranche_id)

    if not pending.get("audited"):
        await server.write_audit(
            pending.get("actor") or {}, "delete", "trade-advance",
            old=original,
            new={
                "trancheId": tranche_id,
                "reason": pending.get("reason") or "",
                "reversedAmount": preview["reversedAmount"],
                "reversedFiles": files,
            },
            auditId=pending["auditId"],
        )
        await _db()[COLLECTION].update_one(
            {"trancheId": tranche_id}, {"$set": {"pendingDeletion.audited": True}})

    await _db()[COLLECTION].delete_one({
        "trancheId": tranche_id, "pendingDeletion.auditId": pending["auditId"]})
    return {
        "ok": True,
        "trancheId": tranche_id,
        "reversedAmount": preview["reversedAmount"],
        "reversedFiles": files,
    }


def format_open_summary(rows: list) -> str:
    """Single-line summary for WhatsApp template variables (no newlines)."""
    parts = []
    for r in rows or []:
        parts.append(
            f"{r.get('financer') or '—'} drawn {r.get('drawnOn')} due {r.get('dueOn')} "
            f"drawn Rs {ce.round2(r.get('drawnAmount')):,.0f} "
            f"consumed Rs {ce.round2(r.get('consumed')):,.0f} "
            f"bal Rs {ce.round2(r.get('balance')):,.0f} "
            f"days left {r.get('daysLeft')}"
        )
    return " | ".join(parts) if parts else "No open Trade Advance"


async def mark_whatsapp(tranche_id: str, field: str, day: str):
    if field not in ("whatsappDay25SentOn", "whatsappLowBalanceSentOn"):
        return
    await _db()[COLLECTION].update_one(
        {"trancheId": tranche_id},
        {"$set": {field: day, "lastUpdated": datetime.now(timezone.utc).isoformat()}},
    )


async def ensure_indexes():
    try:
        await _db()[COLLECTION].create_index("trancheId", unique=True)
        await _db()[COLLECTION].create_index([("status", 1), ("financer", 1), ("drawnOn", 1)])
        await _db()[COLLECTION].create_index("adjustments.receiptNumber")
        await _db()[COLLECTION].create_index("adjustments.leadId")
        await _db()[COLLECTION].create_index("adjustments.financeFileNumber")
    except Exception:
        logger.exception("trade_advance index ensure failed")
