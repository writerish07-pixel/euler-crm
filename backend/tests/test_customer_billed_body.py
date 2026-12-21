"""Customer tax invoice body vs the body Coulson still shows the dealer.

Invoice AF-122-I26270307 bills chassis MD9EVDAD26L217086 as Range MAXX DV at
₹8,55,000. Coulson sold row, SAP name, and OEM Billing stayed Maxx FB ₹7,90,000.
"""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "customer_billed_body_test")
os.environ.setdefault("JWT_SECRET", "customer-billed-body-secret")
os.environ["ENVIRONMENT"] = "test"

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import oem_catalog as cat  # noqa: E402
import oem_sync  # noqa: E402
import server  # noqa: E402


def _sku(variant):
    return cat.resolve_sku("Turbo Max", variant)


def test_invoice_amount_names_each_maxx_conversion():
    cases = [
        ("Maxx (FB)", 815000, "Maxx (PV)"),
        ("Maxx (FB)", 855000, "Maxx (DV220)"),
        ("Maxx (PV)", 790000, "Maxx (FB)"),
        ("Maxx (PV)", 855000, "Maxx (DV220)"),
    ]
    for company, amount, billed in cases:
        hit = oem_sync.customer_sku_from_invoice_amount(
            _sku(company), amount, "2026-12-02")
        assert hit is not None, (company, amount)
        assert hit.crm_variant == billed


def test_invoice_amount_does_not_remap_same_body_discount_or_near_miss():
    fb = _sku("Maxx (FB)")
    assert oem_sync.customer_sku_from_invoice_amount(fb, 790000, "2026-12-02") is None
    assert oem_sync.customer_sku_from_invoice_amount(fb, 788999, "2026-12-02") is None
    assert oem_sync.customer_sku_from_invoice_amount(fb, 854500, "2026-12-02") is None
    assert oem_sync.customer_sku_from_invoice_amount(fb, 455000, "2026-12-18") is None


def test_customer_billed_variant_wins_over_coulson_fb():
    row = {
        "model": "Turbo Max",
        "variant": "Maxx (FB)",
        "oemSkuKey": "turbo.maxx.fb",
        "updatedLoadBody": "FB",
        "sapProductName": "TURBO RANGEMAXX FB 8.3 Ft",
        "modelRegisteredName": "Turbo EV 1000 - Range MAXX_FB",
        "customerBilledModel": "Turbo Max",
        "customerBilledVariant": "Maxx (DV220)",
        "oemCompanyModel": "Turbo Max",
        "oemCompanyVariant": "Maxx (FB)",
        "oemCompanyBodyType": "FB",
        "oemCompanySkuKey": "turbo.maxx.fb",
    }
    billed = oem_sync.sold_body_fields(row)
    available = oem_sync.available_body_fields(row)
    assert billed["variant"] == "Maxx (DV220)"
    assert billed["bodyType"] == "DV220"
    assert available["variant"] == "Maxx (FB)"
    assert available["bodyType"] == "FB"
    billing = oem_sync._billing_row(row, "matched")
    assert billing["variant"] == "Maxx (DV220)"
    assert billing["billedBodyType"] == "DV220"
    assert billing["availableBodyType"] == "FB"


def test_customer_bill_patch_records_fb_to_dv_from_invoice_af_122():
    sold = {
        "chassis": "MD9EVDAD26L217086",
        "invoiceNumber": "AF-122-I26270307",
        "soldDate": "2026-12-02",
        "model": "Turbo Max",
        "variant": "Maxx (FB)",
        "bodyType": "FB",
        "oemSkuKey": "turbo.maxx.fb",
        "updatedLoadBody": "FB",
        "sapProductName": "TURBO RANGEMAXX  FB 8.3 Ft",
        "modelRegisteredName": "Turbo EV 1000 - Range MAXX_FB",
        "exShowroom": 790000,
    }
    invoice = {
        "invoiceNumber": "AF-122-I26270307",
        "chassis": "MD9EVDAD26L217086",
        "amount": 855000,
        "invoiceStatus": "CREATED",
        "soldDate": "2026-12-02",
    }
    patch = oem_sync.customer_bill_patch(sold, invoice, {})
    assert patch["$set"]["variant"] == "Maxx (DV220)"
    assert patch["$set"]["customerBilledBodyType"] == "DV220"
    assert patch["$set"]["oemCompanyBodyType"] == "FB"
    assert patch["$set"]["availableBodyType"] == "FB"
    assert patch["$set"]["exShowroom"] == 855000
    sold.update(patch["$set"])
    assert oem_sync.customer_bill_patch(sold, invoice, {}) is None


def test_earlier_months_use_that_month_list_not_december_master():
    """Price Master holds the December circular. Earlier conversions still match."""
    master = {
        ("Turbo Max", "Maxx (FB)"): 790000,
        ("Turbo Max", "Maxx (PV)"): 815000,
        ("Turbo Max", "Maxx (DV220)"): 855000,
    }
    cases = [
        ("Maxx (PV)", 760000, "2026-07-04", "Maxx (FB)"),
        ("Maxx (FB)", 749000, "2026-08-31", "Maxx (PV)"),
        ("Maxx (FB)", 785000, "2026-09-15", "Maxx (PV)"),
        ("Maxx (FB)", 824999, "2026-10-16", "Maxx (DV220)"),
        ("Maxx (PV)", 775000, "2026-11-28", "Maxx (FB)"),
        ("Maxx (PV)", 824999, "2026-11-30", "Maxx (DV220)"),
    ]
    for company, amount, sold_date, billed in cases:
        hit = oem_sync.customer_sku_from_invoice_amount(
            _sku(company), amount, sold_date, master)
        assert hit is not None, (company, amount, sold_date)
        assert hit.crm_variant == billed


def test_discount_and_june_catalog_collision_do_not_remap():
    master = {
        ("Turbo Max", "Maxx (FB)"): 790000,
        ("Turbo Max", "Maxx (PV)"): 815000,
        ("Turbo Max", "Maxx (DV220)"): 855000,
    }
    fb = _sku("Maxx (FB)")
    pv = _sku("Maxx (PV)")
    # August near-miss and catalog amount are not the August PV list.
    assert oem_sync.customer_sku_from_invoice_amount(pv, 766970, "2026-08-20", master) is None
    assert oem_sync.customer_sku_from_invoice_amount(pv, 770000, "2026-08-20", master) is None
    # September discount misses every sibling list.
    assert oem_sync.customer_sku_from_invoice_amount(fb, 774500, "2026-09-10", master) is None
    # June PV bills sit on 760000, which is the July FB catalog price. Do not convert.
    assert oem_sync.customer_sku_from_invoice_amount(pv, 760000, "2026-06-12", master) is None
    assert oem_sync.customer_sku_from_invoice_amount(pv, 760000, "2026-05-12", master) is None
    # Same-body July and August lists stay on the Coulson body.
    assert oem_sync.customer_sku_from_invoice_amount(pv, 770000, "2026-07-04", master) is None
    assert oem_sync.customer_sku_from_invoice_amount(fb, 739000, "2026-08-10", master) is None


def test_discounted_invoice_keeps_coulson_body():
    sold = {
        "chassis": "MD9KEEPFB",
        "invoiceNumber": "AF-KEEP",
        "soldDate": "2026-12-02",
        "model": "Turbo Max",
        "variant": "Maxx (FB)",
        "oemSkuKey": "turbo.maxx.fb",
        "updatedLoadBody": "FB",
        "exShowroom": 790000,
    }
    invoice = {"invoiceNumber": "AF-KEEP", "amount": 770000, "invoiceStatus": "CREATED"}
    assert oem_sync.customer_bill_patch(sold, invoice, {}) is None


@pytest_asyncio.fixture
async def client():
    await server.startup()
    await server.db.leads.delete_many({})
    await server.db.oem_sold.delete_many({})
    await server.db.oem_invoices.delete_many({})
    await server.db.price_master.delete_many({})
    await server.db.price_master.insert_many([
        {"priceId": "PM-FB", "model": "Turbo Max", "variant": "Maxx (FB)",
         "exShowroom": 790000, "status": "active"},
        {"priceId": "PM-PV", "model": "Turbo Max", "variant": "Maxx (PV)",
         "exShowroom": 815000, "status": "active"},
        {"priceId": "PM-DV", "model": "Turbo Max", "variant": "Maxx (DV220)",
         "exShowroom": 855000, "status": "active"},
    ])
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": "owner@euler.com", "password": "euler@123"})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


@pytest.mark.asyncio
async def test_oem_billing_and_earnings_follow_customer_dv_invoice(client):
    await server.db.oem_sold.insert_one({
        "chassis": "MD9EVDAD26L217086",
        "invoiceNumber": "AF-122-I26270307",
        "customerName": "shiv kumar yadav",
        "mobile": "9829490095",
        "soldDate": "2026-12-02",
        "model": "Turbo Max",
        "variant": "Maxx (FB)",
        "bodyType": "FB",
        "oemSkuKey": "turbo.maxx.fb",
        "updatedLoadBody": "FB",
        "sapProductName": "TURBO RANGEMAXX  FB 8.3 Ft",
        "modelRegisteredName": "Turbo EV 1000 - Range MAXX_FB",
        "exShowroom": 790000,
        "billedBodyType": "FB",
    })
    await server.db.oem_invoices.insert_one({
        "invoiceNumber": "AF-122-I26270307",
        "chassis": "MD9EVDAD26L217086",
        "customerName": "shiv kumar yadav",
        "mobile": "9829490095",
        "soldDate": "2026-12-02",
        "amount": 855000,
        "invoiceStatus": "CREATED",
        "model": "Turbo",
        "variant": "Range Maxx",
    })
    await server.db.leads.insert_one({
        "leadId": "LD-SHIV-DV",
        "customerName": "shiv kumar yadav",
        "mobile": "9829490095",
        "interestedModel": "Turbo Max",
        "variant": "Maxx (FB)",
        "oemBilledVariant": "Maxx (FB)",
        "chassisNumber": "MD9EVDAD26L217086",
        "invoiceNumber": "AF-122-I26270307",
        "exShowroom": 790000,
        "soldDate": "2026-12-02",
        "bookingDate": "2026-11-20",
        "accountStatus": "Active",
        "currentStatus": "Booked",
        "cxDemand": 855000,
        "budget": 855000,
        "customerPayable": 855000,
        "useDealPrice": True,
    })

    billing = await client.get("/api/oem-billing", params={"month": "2026-12", "year": "2026"})
    assert billing.status_code == 200, billing.text
    row = next(r for r in billing.json()["rows"] if r["chassis"] == "MD9EVDAD26L217086")
    assert row["variant"] == "Maxx (DV220)"
    assert row["billedBodyType"] == "DV220"
    assert row["availableBodyType"] == "FB"
    assert row["crmVariant"] == "Maxx (DV220)"

    sold = await server.db.oem_sold.find_one({"chassis": "MD9EVDAD26L217086"})
    assert sold["variant"] == "Maxx (DV220)"
    assert sold["oemCompanyVariant"] == "Maxx (FB)"
    assert float(sold["exShowroom"]) == 855000

    lead = await server.db.leads.find_one({"leadId": "LD-SHIV-DV"})
    assert lead["variant"] == "Maxx (DV220)"
    assert float(lead.get("exShowroom") or 0) == 855000

    earn = await client.get("/api/dealer-earnings", params={"month": "2026-12", "year": "2026"})
    assert earn.status_code == 200, earn.text
    erow = next(r for r in earn.json()["rows"] if r["leadId"] == "LD-SHIV-DV")
    assert erow["variant"] == "Maxx (DV220)"


@pytest.mark.asyncio
async def test_reconcile_pv_to_fb_and_fb_to_pv(client):
    await server.db.oem_sold.insert_many([
        {
            "chassis": "MD9PVFB01", "invoiceNumber": "AF-PVFB", "soldDate": "2026-12-03",
            "model": "Turbo Max", "variant": "Maxx (PV)", "bodyType": "PV",
            "oemSkuKey": "turbo.maxx.pv", "updatedLoadBody": "PV",
            "sapProductName": "TURBO RANGEMAXX PV", "exShowroom": 815000,
            "customerName": "PV billed FB", "mobile": "9829000001",
        },
        {
            "chassis": "MD9FBPV01", "invoiceNumber": "AF-FBPV", "soldDate": "2026-12-14",
            "model": "Turbo Max", "variant": "Maxx (FB)", "bodyType": "FB",
            "oemSkuKey": "turbo.maxx.fb", "updatedLoadBody": "FB",
            "sapProductName": "TURBO RANGEMAXX FB", "exShowroom": 790000,
            "customerName": "FB billed PV", "mobile": "9829000002",
        },
    ])
    await server.db.oem_invoices.insert_many([
        {"invoiceNumber": "AF-PVFB", "chassis": "MD9PVFB01", "amount": 790000,
         "invoiceStatus": "CREATED", "soldDate": "2026-12-03"},
        {"invoiceNumber": "AF-FBPV", "chassis": "MD9FBPV01", "amount": 815000,
         "invoiceStatus": "CREATED", "soldDate": "2026-12-14"},
    ])
    result = await oem_sync.reconcile_customer_billed_bodies(server.db)
    assert result["updated"] == 2
    pv = await server.db.oem_sold.find_one({"chassis": "MD9PVFB01"})
    fb = await server.db.oem_sold.find_one({"chassis": "MD9FBPV01"})
    assert pv["variant"] == "Maxx (FB)" and pv["oemCompanyVariant"] == "Maxx (PV)"
    assert fb["variant"] == "Maxx (PV)" and fb["oemCompanyVariant"] == "Maxx (FB)"
    assert oem_sync.available_body_fields(pv)["bodyType"] == "PV"
    assert oem_sync.sold_body_fields(fb)["bodyType"] == "PV"
