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


def canonical_sku(model: str = "", variant: str = "") -> tuple:
    """Price Master / catalog names so Maxx (DV200) and turbo aliases match."""
    try:
        import oem_catalog as cat
        return cat.canonical_model_variant(model, variant)
    except Exception:
        return str(model or "").strip(), str(variant or "").strip()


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
    model, variant = canonical_sku(model, variant)
    exact = sku_key(model, variant)
    for row in rates:
        row_model, row_variant = canonical_sku(row.get("model"), row.get("variant"))
        if sku_key(row_model, row_variant) == exact:
            return row
    # Model-only fallback when variant blank on rate row
    model_l = (model or "").strip().lower()
    for row in rates:
        row_model, row_variant = canonical_sku(row.get("model"), row.get("variant"))
        if (row_model or "").strip().lower() == model_l and not (row_variant or "").strip():
            return row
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


def list_ex_from_rows(price_rows, model: str = "", variant: str = "") -> float:
    """Price Master Ex from rows already loaded. Same match as list_ex_for_sku."""
    model, variant = canonical_sku(model, variant)
    model = (model or "").strip()
    variant = (variant or "").strip()
    if not model:
        return 0.0
    model_l = model.lower()
    variant_l = variant.lower()
    fallback = 0.0
    for row in price_rows or []:
        if str(row.get("status") or "active").lower() == "inactive":
            continue
        row_model, row_variant = canonical_sku(row.get("model"), row.get("variant"))
        if (row_model or "").strip().lower() != model_l:
            continue
        ex = _num(row.get("exShowroom"))
        if variant_l and (row_variant or "").strip().lower() == variant_l:
            return ex
        if not variant_l and ex > 0 and fallback <= 0:
            fallback = ex
    return fallback if not variant_l else 0.0


async def list_ex_for_sku(db, model: str = "", variant: str = "",
                          price_rows: Optional[list] = None) -> float:
    """Current Price Master Ex for model/variant (live list).

    Match is case-insensitive and catalog-canonical so a converted billed
    body (PV → FB, FB → DV220, …) reads that body's list, not a sibling.
    Pass price_rows when the caller already loaded Price Master once.
    """
    if price_rows is None:
        price_rows = await db.price_master.find({}).to_list(2000)
    return list_ex_from_rows(price_rows, model, variant)


async def resolve_cost_for_basis(db, config: dict, *, model: str, variant: str,
                                 basis: str, fallback_ex: float = 0.0,
                                 price_rows: Optional[list] = None) -> float:
    rate = rate_for(config, model, variant)
    if basis == BASIS_OLD:
        if rate and _num(rate.get("oldEx")) > 0:
            return _num(rate["oldEx"])
        if _num(fallback_ex) > 0:
            return _num(fallback_ex)
        return await list_ex_for_sku(db, model, variant, price_rows=price_rows)
    if rate and _num(rate.get("newEx")) > 0:
        return _num(rate["newEx"])
    live = await list_ex_for_sku(db, model, variant, price_rows=price_rows)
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

    # Sold this month: OEM bill date first, then lead sold / delivery.
    async for row in db.oem_sold.find(
        {"soldDate": {"$gte": start}},
        {"chassis": 1, "model": 1, "variant": 1, "exShowroom": 1, "soldDate": 1},
    ):
        await _mark_row(row, "bulk_oem_sold")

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
    seen_ids = set(lead_ids)
    async for lead in db.leads.find(
        {"$or": [{"chassisNumber": {"$in": list(seen)}}, {"units.chassisNumber": {"$in": list(seen)}}]},
        {"leadId": 1},
    ):
        if lead.get("leadId"):
            seen_ids.add(lead["leadId"])
    lead_ids = list(seen_ids)

    cfg = await save_config(
        db, active=True, user=user, bulk_marked_at=now_iso(),
        hike_date=cfg.get("hikeDate") or start,
        old_rate_units_left=cfg.get("oldRateUnitsLeft"),
        rates=cfg.get("rates"),
    )
    return {
        "stamped": len(seen),
        "leadsPatched": patched_leads,
        "leadIds": [lid for lid in lead_ids if lid],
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


def hike_month_bounds(config: Optional[dict] = None) -> tuple:
    """Inclusive YYYY-MM-DD start/end of the hike month (sold-this-month window)."""
    cfg = config or {}
    start = ist_month_start(cfg.get("hikeDate") or ist_today())
    y, m = int(start[:4]), int(start[5:7])
    if m == 12:
        end = f"{y}-12-31"
    else:
        from calendar import monthrange
        end = f"{y}-{m:02d}-{monthrange(y, m)[1]:02d}"
    return start, end


def _in_hike_month(raw, start: str, end: str) -> bool:
    d = str(raw or "").strip()[:10]
    return bool(d) and start <= d <= end


async def ensure_hike_month_sold_old(db) -> dict:
    """Keep hike-month OEM bills on the old cost, even if a later sync stamped them new.

    Bulk mark covers yard + sold-this-month once. Chassis billed after that
    attach with soldDate and must still be old for the hike month. Owner
    overrides stay as the owner set them.
    """
    cfg = await get_config(db)
    if not cfg.get("active"):
        return {"stamped": 0, "chassis": []}
    start, end = hike_month_bounds(cfg)
    stamped = []
    async for row in db.oem_sold.find(
        {"soldDate": {"$gte": start, "$lte": end}},
        {"chassis": 1, "model": 1, "variant": 1, "exShowroom": 1, "soldDate": 1},
    ):
        ch = str(row.get("chassis") or "").strip().upper()
        if not ch:
            continue
        existing = await get_stamp(db, ch)
        source = str((existing or {}).get("source") or "")
        if existing and source == "owner_override":
            continue
        if existing and existing.get("priceBasis") == BASIS_OLD and _num(existing.get("costEx")) > 0:
            stamped.append(ch)
            continue
        await stamp_chassis(
            db, chassis=ch, basis=BASIS_OLD, source="sold_hike_month",
            model=row.get("model") or "", variant=row.get("variant") or "",
            fallback_ex=_num(row.get("exShowroom")), config=cfg)
        stamped.append(ch)
    if stamped:
        by = await stamps_by_chassis(db, stamped)
        for ch, stamp in by.items():
            await db.oem_sold.update_many(
                {"chassis": ch},
                {"$set": {
                    "costEx": stamp["costEx"],
                    "priceBasis": stamp["priceBasis"],
                    "costSource": stamp.get("source") or "",
                }},
            )
        await mirror_stamps_to_leads(db, stamped)
    return {"stamped": len(stamped), "chassis": stamped}


async def refresh_after_oem_sync(db) -> list:
    """After Coulson sold/yard pull: hike-month old stamps + mirror onto leads."""
    await ensure_hike_month_sold_old(db)
    chassis = []
    async for doc in db[COLLECTION].find({}, {"chassis": 1}):
        ch = str(doc.get("chassis") or "").strip().upper()
        if ch:
            chassis.append(ch)
    if chassis:
        await mirror_stamps_to_leads(db, chassis)
    lead_ids = []
    if not chassis:
        return lead_ids
    async for lead in db.leads.find(
        {"$or": [{"chassisNumber": {"$in": chassis}}, {"units.chassisNumber": {"$in": chassis}}]},
        {"leadId": 1},
    ):
        if lead.get("leadId"):
            lead_ids.append(lead["leadId"])
    return lead_ids


def _lead_chassis_list(lead: dict) -> list:
    out = []
    ch = str((lead or {}).get("chassisNumber") or "").strip().upper()
    if ch:
        out.append(ch)
    for u in (lead or {}).get("units") or []:
        if not isinstance(u, dict):
            continue
        uch = str(u.get("chassisNumber") or "").strip().upper()
        if uch and uch not in out:
            out.append(uch)
    return out


async def _cost_for_billed_sku(db, stamp: Optional[dict], model: str, variant: str,
                               config: Optional[dict] = None,
                               price_rows: Optional[list] = None) -> tuple:
    """Locked basis stays; cost follows the billed body when that SKU has a rate."""
    stamp = stamp or {}
    basis = str(stamp.get("priceBasis") or "").strip().lower()
    cost = _num(stamp.get("costEx"))
    model, variant = canonical_sku(model, variant)
    stamp_model, stamp_variant = canonical_sku(stamp.get("model"), stamp.get("variant"))
    if basis and (stamp_variant or "").lower() != (variant or "").lower():
        cfg = config if config is not None else await get_config(db)
        billed = await resolve_cost_for_basis(
            db, cfg, model=model, variant=variant, basis=basis, fallback_ex=0.0,
            price_rows=price_rows)
        if billed > 0:
            cost = billed
    return cost, basis


async def earnings_buy_fields(db, lead: dict, *, stamps: Optional[dict] = None,
                              config: Optional[dict] = None,
                              price_rows: Optional[list] = None) -> dict:
    """Buy advantage for one lead from locked chassis cost vs current billed list."""
    lead = lead or {}
    cfg = config if config is not None else await get_config(db)
    chassis = _lead_chassis_list(lead)
    by = stamps if stamps is not None else await stamps_by_chassis(db, chassis)
    if price_rows is None:
        price_rows = await db.price_master.find({}).to_list(2000)
    units = [u for u in (lead.get("units") or []) if isinstance(u, dict)]
    pack = len(units) > 1 or bool(lead.get("sameOrderMultiUnit"))
    advantage = 0.0
    header_cost = 0.0
    header_basis = ""
    if pack and units:
        for i, u in enumerate(units):
            ch = str(u.get("chassisNumber") or "").strip().upper()
            stamp = by.get(ch) if ch else None
            model = u.get("model") or lead.get("interestedModel") or ""
            variant = u.get("variant") or lead.get("variant") or ""
            cost, basis = await _cost_for_billed_sku(
                db, stamp, model, variant, cfg, price_rows=price_rows)
            if cost <= 0:
                cost = _num(u.get("chassisCostEx") or (lead.get("chassisCostEx") if i == 0 else 0))
                basis = basis or str(u.get("chassisPriceBasis") or lead.get("chassisPriceBasis") or "")
            if i == 0:
                header_cost, header_basis = cost, basis
            if cost <= 0:
                continue
            lst = await list_ex_for_sku(db, model, variant, price_rows=price_rows)
            if lst <= 0:
                lst = _num(u.get("exShowroom") or lead.get("exShowroom"))
            advantage = ce.round2(advantage + buy_advantage(
                cost_ex=cost, list_ex=lst, price_basis=basis))
    else:
        ch = str(lead.get("chassisNumber") or "").strip().upper()
        if not ch and units:
            ch = str(units[0].get("chassisNumber") or "").strip().upper()
        stamp = by.get(ch) if ch else None
        model = lead.get("interestedModel") or ""
        variant = lead.get("variant") or ""
        if units and not variant:
            variant = units[0].get("variant") or ""
            model = units[0].get("model") or model
        cost, basis = await _cost_for_billed_sku(
            db, stamp, model, variant, cfg, price_rows=price_rows)
        if cost <= 0:
            cost = _num(lead.get("chassisCostEx"))
            basis = basis or str(lead.get("chassisPriceBasis") or "")
        header_cost, header_basis = cost, basis
        if cost > 0:
            lst = await list_ex_for_sku(db, model, variant, price_rows=price_rows)
            if lst <= 0:
                lst = _num(lead.get("exShowroom"))
            advantage = buy_advantage(cost_ex=cost, list_ex=lst, price_basis=basis)
    return {
        "oemBuyAdvantage": ce.round2(advantage),
        "chassisCostEx": header_cost,
        "chassisPriceBasis": header_basis,
    }


async def hydrate_lead_cost(db, lead: dict) -> dict:
    """Copy stamp cost onto the lead/units used by recompute. Does not write Cx Demand."""
    lead = dict(lead or {})
    fields = await earnings_buy_fields(db, lead)
    if fields.get("chassisCostEx"):
        lead["chassisCostEx"] = fields["chassisCostEx"]
        lead["chassisPriceBasis"] = fields.get("chassisPriceBasis") or lead.get("chassisPriceBasis") or ""
    units = lead.get("units") if isinstance(lead.get("units"), list) else []
    if units:
        chassis = _lead_chassis_list(lead)
        by = await stamps_by_chassis(db, chassis)
        cfg = await get_config(db)
        new_units = []
        for u in units:
            rec = dict(u) if isinstance(u, dict) else {}
            ch = str(rec.get("chassisNumber") or "").strip().upper()
            stamp = by.get(ch) if ch else None
            if stamp:
                cost, basis = await _cost_for_billed_sku(
                    db, stamp, rec.get("model") or lead.get("interestedModel") or "",
                    rec.get("variant") or lead.get("variant") or "", cfg)
                if cost > 0:
                    rec["chassisCostEx"] = cost
                    rec["chassisPriceBasis"] = basis
            new_units.append(rec)
        lead["units"] = new_units
    return lead


def dealer_earnings_date(lead: dict) -> str:
    """Month bucket for Dealer Earnings: OEM sold date, then delivery, then booking."""
    row = lead or {}
    sold = str(row.get("soldDate") or "").strip()
    for u in row.get("units") or []:
        if not isinstance(u, dict):
            continue
        ud = str(u.get("soldDate") or "").strip()
        if ud and (not sold or ud > sold):
            sold = ud
    return sold or str(row.get("deliveryDate") or "").strip() or str(row.get("bookingDate") or "").strip()
