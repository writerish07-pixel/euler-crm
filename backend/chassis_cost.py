"""Per-chassis OEM cost lock (old vs new list) after a price hike.

Yard / transit / sold-this-month are bulk-stamped old once. Remaining advance
units are a countdown for future OEM bills. Cx Demand / deals stay untouched;
dealer earnings pick up oemBuyAdvantage = max(0, current list − costEx).
"""
from __future__ import annotations

from datetime import datetime, timezone, timedelta
from typing import Any, Optional

import commercial as ce

COLLECTION = "oem_chassis_cost"
CONFIG_ID = "chassis_cost_lock"
IST = timezone(timedelta(hours=5, minutes=30))

BASIS_OLD = "old"
BASIS_NEW = "new"


def now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def ist_today() -> str:
    return datetime.now(IST).date().isoformat()


def ist_month_start(day: Optional[str] = None) -> str:
    raw = (day or ist_today())[:10]
    try:
        d = datetime.strptime(raw, "%Y-%m-%d").date()
    except ValueError:
        d = datetime.now(IST).date()
    return d.replace(day=1).isoformat()


def sku_key(model: str = "", variant: str = "") -> str:
    return f"{(model or '').strip().lower()}|{(variant or '').strip().lower()}"


def _num(v) -> float:
    return ce.round2(ce.num(v))


async def get_config(db) -> dict:
    doc = await db["system"].find_one({"_id": CONFIG_ID}) or {}
    rates = doc.get("rates") if isinstance(doc.get("rates"), list) else []
    clean_rates = []
    for row in rates:
        if not isinstance(row, dict):
            continue
        model = str(row.get("model") or "").strip()
        variant = str(row.get("variant") or "").strip()
        old_ex = _num(row.get("oldEx"))
        new_ex = _num(row.get("newEx"))
        if not model or old_ex <= 0:
            continue
        clean_rates.append({
            "model": model,
            "variant": variant,
            "oldEx": old_ex,
            "newEx": new_ex,
            "key": sku_key(model, variant),
        })
    return {
        "hikeDate": str(doc.get("hikeDate") or "").strip()[:10],
        "oldRateUnitsLeft": max(0, int(ce.num(doc.get("oldRateUnitsLeft")))),
        "rates": clean_rates,
        "bulkMarkedAt": str(doc.get("bulkMarkedAt") or ""),
        "active": bool(doc.get("active")),
        "updatedAt": str(doc.get("updatedAt") or ""),
        "updatedBy": str(doc.get("updatedBy") or ""),
    }


async def save_config(db, *, hike_date: str = "", old_rate_units_left=None,
                      rates=None, active=None, user: str = "",
                      bulk_marked_at: Optional[str] = None) -> dict:
    cur = await get_config(db)
    patch: dict[str, Any] = {"updatedAt": now_iso(), "updatedBy": user or ""}
    if hike_date is not None and str(hike_date).strip():
        patch["hikeDate"] = str(hike_date).strip()[:10]
    if old_rate_units_left is not None:
        patch["oldRateUnitsLeft"] = max(0, int(ce.num(old_rate_units_left)))
    if rates is not None:
        patch["rates"] = rates
    if active is not None:
        patch["active"] = bool(active)
    if bulk_marked_at is not None:
        patch["bulkMarkedAt"] = bulk_marked_at
    await db["system"].update_one({"_id": CONFIG_ID}, {"$set": patch}, upsert=True)
    return await get_config(db)


def rate_for(config: dict, model: str = "", variant: str = "") -> Optional[dict]:
    rates = config.get("rates") or []
    exact = sku_key(model, variant)
    for row in rates:
        if row.get("key") == exact:
            return row
    # Model-only fallback when variant blank on rate row
    model_l = (model or "").strip().lower()
    for row in rates:
        if (row.get("model") or "").strip().lower() == model_l and not (row.get("variant") or "").strip():
            return row
    if len(rates) == 1:
        return rates[0]
    return None


def public_stamp(doc: Optional[dict]) -> dict:
    doc = doc or {}
    return {
        "chassis": str(doc.get("chassis") or "").strip().upper(),
        "costEx": _num(doc.get("costEx")),
        "priceBasis": str(doc.get("priceBasis") or "").strip().lower(),
        "source": str(doc.get("source") or ""),
        "model": str(doc.get("model") or ""),
        "variant": str(doc.get("variant") or ""),
        "stampedAt": str(doc.get("stampedAt") or ""),
    }


async def get_stamp(db, chassis: str) -> Optional[dict]:
    ch = str(chassis or "").strip().upper()
    if not ch:
        return None
    doc = await db[COLLECTION].find_one({"chassis": ch})
    return public_stamp(doc) if doc else None


async def stamps_by_chassis(db, chassis_list) -> dict:
    ids = [str(c or "").strip().upper() for c in (chassis_list or []) if str(c or "").strip()]
    if not ids:
        return {}
    out = {}
    async for doc in db[COLLECTION].find({"chassis": {"$in": ids}}):
        out[str(doc.get("chassis") or "").upper()] = public_stamp(doc)
    return out


async def upsert_stamp(db, *, chassis: str, cost_ex: float, price_basis: str,
                       source: str = "", model: str = "", variant: str = "") -> dict:
    ch = str(chassis or "").strip().upper()
    if not ch:
        raise ValueError("chassis required")
    basis = BASIS_OLD if str(price_basis or "").lower().startswith("old") else BASIS_NEW
    row = {
        "chassis": ch,
        "costEx": _num(cost_ex),
        "priceBasis": basis,
        "source": source or "",
        "model": model or "",
        "variant": variant or "",
        "stampedAt": now_iso(),
    }
    await db[COLLECTION].update_one({"chassis": ch}, {"$set": row}, upsert=True)
    return public_stamp(row)


def apply_stamp_fields(doc: dict, stamp: Optional[dict]) -> dict:
    """Copy cost fields onto an inventory / sold row (mutates and returns)."""
    if not stamp:
        return doc
    doc["costEx"] = _num(stamp.get("costEx"))
    doc["priceBasis"] = stamp.get("priceBasis") or ""
    doc["costSource"] = stamp.get("source") or ""
    return doc


async def merge_stamps_into_docs(db, docs: list) -> list:
    if not docs:
        return docs
    by = await stamps_by_chassis(db, [d.get("chassis") for d in docs])
    for d in docs:
        ch = str(d.get("chassis") or "").strip().upper()
        if ch in by:
            apply_stamp_fields(d, by[ch])
    return docs


def buy_advantage(*, cost_ex: float, list_ex: float, price_basis: str = "") -> float:
    """₹ saved vs current list when this chassis is locked below list."""
    cost = _num(cost_ex)
    lst = _num(list_ex)
    if cost <= 0 or lst <= 0:
        return 0.0
    return ce.round2(max(0.0, lst - cost))


async def list_ex_for_sku(db, model: str = "", variant: str = "") -> float:
    """Current Price Master Ex for model/variant (live list)."""
    model = (model or "").strip()
    variant = (variant or "").strip()
    if not model:
        return 0.0
    q = {"model": model, "status": {"$ne": "inactive"}}
    if variant:
        q["variant"] = variant
    row = await db.price_master.find_one(q)
    if not row and variant:
        row = await db.price_master.find_one({"model": model, "status": {"$ne": "inactive"}})
    return _num((row or {}).get("exShowroom"))


async def resolve_cost_for_basis(db, config: dict, *, model: str, variant: str,
                                 basis: str, fallback_ex: float = 0.0) -> float:
    rate = rate_for(config, model, variant)
    if basis == BASIS_OLD:
        if rate and _num(rate.get("oldEx")) > 0:
            return _num(rate["oldEx"])
        return _num(fallback_ex) if _num(fallback_ex) > 0 else await list_ex_for_sku(db, model, variant)
    if rate and _num(rate.get("newEx")) > 0:
        return _num(rate["newEx"])
    live = await list_ex_for_sku(db, model, variant)
    return live if live > 0 else _num(fallback_ex)


async def stamp_chassis(db, *, chassis: str, basis: str, source: str,
                        model: str = "", variant: str = "",
                        fallback_ex: float = 0.0, config: Optional[dict] = None) -> dict:
    cfg = config if config is not None else await get_config(db)
    cost = await resolve_cost_for_basis(
        db, cfg, model=model, variant=variant, basis=basis, fallback_ex=fallback_ex)
    return await upsert_stamp(
        db, chassis=chassis, cost_ex=cost, price_basis=basis,
        source=source, model=model, variant=variant)


async def bulk_mark_old(db, *, user: str = "", month_start: Optional[str] = None) -> dict:
    """Stamp yard + transit + sold-this-month chassis as old. Does not touch advance quota."""
    cfg = await get_config(db)
    if not cfg.get("rates") and not cfg.get("hikeDate"):
        # Allow bulk with rates optional — fall back to each row's list Ex as cost when oldEx missing
        pass
    start = month_start or ist_month_start(cfg.get("hikeDate") or ist_today())
    stamped = 0
    seen = set()

    async def _mark_row(row, source):
        nonlocal stamped
        ch = str(row.get("chassis") or "").strip().upper()
        if not ch or ch in seen:
            return
        seen.add(ch)
        await stamp_chassis(
            db, chassis=ch, basis=BASIS_OLD, source=source,
            model=row.get("model") or "", variant=row.get("variant") or "",
            fallback_ex=_num(row.get("exShowroom") or row.get("costEx")),
            config=cfg)
        stamped += 1

    for coll in ("oem_inventory", "oem_inventory_transit"):
        async for row in db[coll].find({}, {"chassis": 1, "model": 1, "variant": 1, "exShowroom": 1}):
            await _mark_row(row, f"bulk_{coll}")

    # Sold this month: leads with soldDate / deliveryDate in month
    lead_q = {
        "$or": [
            {"soldDate": {"$gte": start}},
            {"deliveryDate": {"$gte": start}},
            {"units.soldDate": {"$gte": start}},
        ]
    }
    lead_ids = []
    async for lead in db.leads.find(lead_q, {
        "leadId": 1, "chassisNumber": 1, "interestedModel": 1, "variant": 1,
        "exShowroom": 1, "units": 1, "soldDate": 1, "deliveryDate": 1,
    }):
        lead_ids.append(lead.get("leadId"))
        units = lead.get("units") if isinstance(lead.get("units"), list) else []
        if units:
            for u in units:
                if not isinstance(u, dict):
                    continue
                sd = str(u.get("soldDate") or lead.get("soldDate") or lead.get("deliveryDate") or "")
                if sd and sd[:10] < start:
                    continue
                ch = str(u.get("chassisNumber") or "").strip().upper()
                if not ch:
                    continue
                await stamp_chassis(
                    db, chassis=ch, basis=BASIS_OLD, source="bulk_sold_month",
                    model=u.get("model") or lead.get("interestedModel") or "",
                    variant=u.get("variant") or lead.get("variant") or "",
                    fallback_ex=_num(u.get("exShowroom") or lead.get("exShowroom")),
                    config=cfg)
                seen.add(ch)
                stamped += 1
        else:
            sd = str(lead.get("soldDate") or lead.get("deliveryDate") or "")
            if sd and sd[:10] < start:
                continue
            ch = str(lead.get("chassisNumber") or "").strip().upper()
            if not ch:
                continue
            await stamp_chassis(
                db, chassis=ch, basis=BASIS_OLD, source="bulk_sold_month",
                model=lead.get("interestedModel") or "",
                variant=lead.get("variant") or "",
                fallback_ex=_num(lead.get("exShowroom")),
                config=cfg)
            seen.add(ch)
            stamped += 1

    # Mirror stamps onto live inventory docs + leads
    by = await stamps_by_chassis(db, list(seen))
    for coll in ("oem_inventory", "oem_inventory_transit", "oem_sold"):
        for ch, stamp in by.items():
            await db[coll].update_many(
                {"chassis": ch},
                {"$set": {
                    "costEx": stamp["costEx"],
                    "priceBasis": stamp["priceBasis"],
                    "costSource": stamp.get("source") or "",
                }},
            )

    patched_leads = await mirror_stamps_to_leads(db, list(seen))

    cfg = await save_config(
        db, active=True, user=user, bulk_marked_at=now_iso(),
        hike_date=cfg.get("hikeDate") or start,
        old_rate_units_left=cfg.get("oldRateUnitsLeft"),
        rates=cfg.get("rates"),
    )
    return {
        "stamped": len(seen),
        "leadsPatched": patched_leads,
        "monthStart": start,
        "config": cfg,
    }


async def mirror_stamps_to_leads(db, chassis_list) -> int:
    """Write chassisCostEx / chassisPriceBasis onto matching leads. No Cx Demand changes."""
    by = await stamps_by_chassis(db, chassis_list)
    if not by:
        return 0
    n = 0
    for ch, stamp in by.items():
        patch = {
            "chassisCostEx": stamp["costEx"],
            "chassisPriceBasis": stamp["priceBasis"],
            "chassisCostSource": stamp.get("source") or "",
        }
        r = await db.leads.update_many(
            {"$or": [{"chassisNumber": ch}, {"units.chassisNumber": ch}]},
            {"$set": patch},
        )
        # Pack units: set matching unit fields
        async for lead in db.leads.find({"units.chassisNumber": ch}, {"leadId": 1, "units": 1}):
            units = list(lead.get("units") or [])
            changed = False
            for i, u in enumerate(units):
                if not isinstance(u, dict):
                    continue
                if str(u.get("chassisNumber") or "").strip().upper() != ch:
                    continue
                u = dict(u)
                u["chassisCostEx"] = stamp["costEx"]
                u["chassisPriceBasis"] = stamp["priceBasis"]
                units[i] = u
                changed = True
            if changed:
                await db.leads.update_one({"leadId": lead["leadId"]}, {"$set": {"units": units, **patch}})
        n += int(r.modified_count or 0)
    return n


async def maybe_stamp_new_chassis(db, *, chassis: str, model: str = "", variant: str = "",
                                  fallback_ex: float = 0.0, source: str = "oem_sync") -> Optional[dict]:
    """For a chassis that just appeared after go-live: consume advance or stamp new."""
    ch = str(chassis or "").strip().upper()
    if not ch:
        return None
    existing = await get_stamp(db, ch)
    if existing and existing.get("priceBasis"):
        return existing
    cfg = await get_config(db)
    if not cfg.get("active"):
        return None
    left = int(cfg.get("oldRateUnitsLeft") or 0)
    if left > 0:
        stamp = await stamp_chassis(
            db, chassis=ch, basis=BASIS_OLD, source=f"{source}_advance",
            model=model, variant=variant, fallback_ex=fallback_ex, config=cfg)
        await save_config(
            db, old_rate_units_left=left - 1, user="system",
            hike_date=cfg.get("hikeDate"), rates=cfg.get("rates"), active=True,
            bulk_marked_at=cfg.get("bulkMarkedAt") or None)
        return stamp
    return await stamp_chassis(
        db, chassis=ch, basis=BASIS_NEW, source=f"{source}_new",
        model=model, variant=variant, fallback_ex=fallback_ex, config=cfg)


async def stamp_new_docs_with_quota(db, docs: list, *, source: str) -> dict:
    """After Coulson rebuild: keep existing stamps; assign old/new to brand-new chassis."""
    if not docs:
        return {"kept": 0, "stampedOld": 0, "stampedNew": 0}
    cfg = await get_config(db)
    existing = await stamps_by_chassis(db, [d.get("chassis") for d in docs])
    kept = stamped_old = stamped_new = 0
    left = int(cfg.get("oldRateUnitsLeft") or 0)
    active = bool(cfg.get("active"))
    for d in docs:
        ch = str(d.get("chassis") or "").strip().upper()
        if not ch:
            continue
        if ch in existing:
            apply_stamp_fields(d, existing[ch])
            kept += 1
            continue
        if not active:
            continue
        model = d.get("model") or ""
        variant = d.get("variant") or ""
        fallback = _num(d.get("exShowroom"))
        if left > 0:
            stamp = await stamp_chassis(
                db, chassis=ch, basis=BASIS_OLD, source=f"{source}_advance",
                model=model, variant=variant, fallback_ex=fallback, config=cfg)
            left -= 1
            stamped_old += 1
        else:
            stamp = await stamp_chassis(
                db, chassis=ch, basis=BASIS_NEW, source=f"{source}_new",
                model=model, variant=variant, fallback_ex=fallback, config=cfg)
            stamped_new += 1
        apply_stamp_fields(d, stamp)
    if active and left != int(cfg.get("oldRateUnitsLeft") or 0):
        await save_config(
            db, old_rate_units_left=left, user="system",
            hike_date=cfg.get("hikeDate"), rates=cfg.get("rates"), active=True,
            bulk_marked_at=cfg.get("bulkMarkedAt") or None)
    return {"kept": kept, "stampedOld": stamped_old, "stampedNew": stamped_new}
