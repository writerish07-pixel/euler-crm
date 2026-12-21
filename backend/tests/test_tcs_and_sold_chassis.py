"""TCS 1% above ₹10L after discount, and Coulson Sold-tab chassis by mobile."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "tcs_sold_chassis_test")
os.environ.setdefault("JWT_SECRET", "tcs-sold-secret")
os.environ["ENVIRONMENT"] = "test"

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import commercial as ce  # noqa: E402
import oem_sync  # noqa: E402
import coulson as coulson_client  # noqa: E402
import server  # noqa: E402


@pytest_asyncio.fixture
async def client():
    await server.startup()
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": "owner@euler.com", "password": "euler@123"})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


def test_tcs_not_charged_at_exactly_10_lakh():
    assert ce.calculate_tcs(1_000_000) == 0
    assert ce.calculate_tcs(1_000_000.01) == ce.round2(1_000_000.01 * 0.01)


def test_tcs_is_1_percent_of_full_consideration():
    assert ce.calculate_tcs(1_200_000) == 12_000
    assert ce.calculate_tcs(950_000) == 0


def test_tcs_mandatory_even_when_flag_is_no():
    totals = ce.compute_commercial_totals({
        "exShowroom": 1_200_000, "insurance": 0, "tcsApplicable": "No",
    })
    assert totals["tcs"] == 12_000
    assert totals["tcsApplicable"] == "Yes"
    assert totals["tcsBase"] == 1_200_000


def test_tcs_uses_after_discount_price():
    """Discount on the invoice can bring a 12L vehicle under the threshold."""
    over = ce.compute_commercial_totals({
        "exShowroom": 1_200_000, "additionalDiscount": 100_000, "tcsApplicable": "No",
    })
    assert over["tcsBase"] == 1_100_000
    assert over["tcs"] == 11_000

    under = ce.compute_commercial_totals({
        "exShowroom": 1_200_000, "additionalDiscount": 250_000, "tcsApplicable": "Yes",
    })
    assert under["tcsBase"] == 950_000
    assert under["tcs"] == 0
    assert under["tcsApplicable"] == "No"


def test_vehicle_mobile_reads_nested_customer():
    assert oem_sync.vehicle_mobile({"customer_mobile": "919876543210"}) == "9876543210"
    assert oem_sync.vehicle_mobile({"customer_phone": "+91 98765-43210"}) == "9876543210"
    assert oem_sync.vehicle_mobile({"billed_customer_phone": "9876543210"}) == "9876543210"
    assert oem_sync.vehicle_mobile({"customer": {"phone": "+91 98765-43210"}}) == "9876543210"
    assert oem_sync.vehicle_mobile({"chassis": "X"}) == ""


def test_sold_match_score_requires_mobile():
    lead = {"mobile": "9876543210", "interestedModel": "Turbo Max", "variant": "Maxx (PV)"}
    row = {"mobile": "9876543210", "model": "Turbo Max", "variant": "Maxx (PV)"}
    assert oem_sync.sold_match_score(row, lead) >= 1
    assert oem_sync.sold_match_score({"mobile": "1111111111"}, lead) == 0


@pytest.mark.asyncio
async def test_price_list_charges_tcs_over_threshold_without_flag(client):
    await server.db.price_master.update_one(
        {"model": "Storm", "variant": {"$regex": "DV260"}},
        {"$set": {"tcsApplicable": "No", "exShowroom": 1_100_000, "rto": 0, "insurance": 0,
                  "accessories": 0, "handlingCharges": 0, "trc": 0, "fastag": 0,
                  "extendedWarranty": 0, "otherCharges": 0, "status": "active"}},
    )
    body = (await client.get("/api/price-list", params={"q": "DV260"})).json()
    rows = [r for g in body["models"] for r in g["rows"]]
    assert rows
    hit = next(r for r in rows if r["exShowroom"] >= 1_100_000)
    assert hit["tcsApplies"] is True
    assert hit["tcs"] == ce.round2(hit["exShowroom"] * 0.01)
    assert "tcsReview" not in body


@pytest.mark.asyncio
async def test_sold_chassis_autofills_when_outstanding_is_cleared(client):
    mobile = "9811100999"
    chassis = "MD9SOLDAUTO0001"
    await server.db.leads.delete_many({"mobile": mobile})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.insurance_agents.update_one(
        {"agentId": "IA-SOLD-1"},
        {"$set": {"agentId": "IA-SOLD-1", "agentName": "Sold Test Agent", "status": "Active"}},
        upsert=True,
    )
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-AUTO", "customerName": "Sold Match", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked", "bookingDate": "2026-09-02",
        "deliveryStatus": "Pending", "customerOutstanding": 0, "customerPayable": 785000,
        "totalReceived": 785000, "exShowroom": 785000, "insuranceArrangedBy": "dealer",
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-9001",
        "numberPlate": "RJ14AB9001", "model": "Turbo Max", "variant": "Maxx (PV)",
        "coulsonStatus": "SOLD",
    })

    match = (await client.get("/api/leads/LD-SOLD-AUTO/oem-sold")).json()
    assert match["matched"] is True
    assert match["chassis"] == chassis
    assert match["outstandingCleared"] is True

    r = await client.put("/api/leads/LD-SOLD-AUTO/delivery", json={
        "insurance": "Yes", "registration": "Yes", "invoice": "Yes", "pdi": "Yes",
        "rc": "Yes", "insurerName": "ICICI", "insuranceAgentId": "IA-SOLD-1",
        "invoiceNumber": "", "chassisNumber": "", "numberPlate": "",
        "delivered": "Yes", "deliveryDate": "2026-09-02",
    })
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": "LD-SOLD-AUTO"})
    assert lead["chassisNumber"] == chassis
    assert lead["invoiceNumber"] == "CINV-9001"
    assert server._is_delivered(lead) is True


@pytest.mark.asyncio
async def test_sold_chassis_not_applied_while_outstanding_remains(client):
    mobile = "9811100888"
    chassis = "MD9SOLDWAIT0002"
    await server.db.leads.delete_many({"leadId": "LD-SOLD-WAIT"})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.insurance_agents.update_one(
        {"agentId": "IA-SOLD-1"},
        {"$set": {"agentId": "IA-SOLD-1", "agentName": "Sold Test Agent", "status": "Active"}},
        upsert=True,
    )
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-WAIT", "customerName": "Still Owing", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked", "bookingDate": "2026-09-02",
        "deliveryStatus": "Pending", "customerOutstanding": 50000, "customerPayable": 785000,
        "totalReceived": 735000,
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-9002",
        "model": "Turbo Max", "variant": "Maxx (PV)", "coulsonStatus": "SOLD",
    })
    match = (await client.get("/api/leads/LD-SOLD-WAIT/oem-sold")).json()
    assert match["matched"] is True
    assert match["outstandingCleared"] is False

    r = await client.put("/api/leads/LD-SOLD-WAIT/delivery", json={
        "insurance": "Yes", "registration": "Yes", "invoice": "Yes", "pdi": "Yes",
        "rc": "Yes", "insurerName": "ICICI", "insuranceAgentId": "IA-SOLD-1",
        "invoiceNumber": "", "chassisNumber": "", "delivered": "Yes",
        "deliveryDate": "2026-09-02",
    })
    assert r.status_code == 422
    lead = await server.db.leads.find_one({"leadId": "LD-SOLD-WAIT"})
    assert not lead.get("chassisNumber")


@pytest.mark.asyncio
async def test_coulson_sync_stores_sold_by_mobile(client, monkeypatch):
    oem_models = [{
        "id": "oem-maxx-pv", "model": "Turbo", "variant": "Range Maxx", "load_body": "PV",
        "sap_product_id": "CD00001500", "sap_product_name": "TURBO RANGEMAXX PV",
        "showroom_price_non_delhi": 770000, "showroom_price_delhi": 770000,
    }]
    present = []
    sold = [{
        "chassis": "MD9SOLDSYNC0003", "model": "Turbo", "variant": "Range Maxx",
        "updated_load_body": "PV", "sap_vehicle_model_id": "oem-maxx-pv",
        "customer_mobile": "919812309876", "invoice_number": "CINV-SYNC",
        "_coulsonStatus": "SOLD",
    }]
    monkeypatch.setattr(coulson_client, "login", lambda u, p: "fake-token")
    monkeypatch.setattr(coulson_client, "fetch_sap_models", lambda token: oem_models)
    monkeypatch.setattr(coulson_client, "fetch_present_inventory", lambda token, limit=200, **k: present)
    monkeypatch.setattr(coulson_client, "fetch_sold_inventory", lambda token, limit=200, **k: sold)
    monkeypatch.setattr(coulson_client, "fetch_transit_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_held_inventory", lambda token, limit=200, **k: [])
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")
    r = await client.post("/api/integrations/coulson/sync")
    assert r.status_code == 200, r.text
    assert r.json()["soldCount"] == 1
    row = await server.db.oem_sold.find_one({"chassis": "MD9SOLDSYNC0003"})
    assert row["mobile"] == "9812309876"
    assert row["invoiceNumber"] == "CINV-SYNC"
    assert row["model"] == "Turbo Max"
    assert r.json()["leadsVehicleIds"]["updated"] == 0


@pytest.mark.asyncio
async def test_coulson_sync_writes_sold_ids_onto_matching_leads(client, monkeypatch):
    mobile = "9812301111"
    chassis = "MD9SOLDBACKFILL01"
    await server.db.leads.delete_many({"mobile": mobile})
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-BF-1", "customerName": "Backfill One", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Delivered",
        "deliveryStatus": "Delivered", "deliveryDate": "2026-09-02",
        "invoiceNumber": "WRONG-INV", "chassisNumber": "WRONG-CH",
    })
    await server.db.deliveries.insert_one({
        "leadId": "LD-SOLD-BF-1", "invoiceNumber": "WRONG-INV", "chassisNumber": "WRONG-CH",
    })
    oem_models = [{
        "id": "oem-maxx-pv", "model": "Turbo", "variant": "Range Maxx", "load_body": "PV",
        "sap_product_id": "CD00001500", "sap_product_name": "TURBO RANGEMAXX PV",
        "showroom_price_non_delhi": 770000, "showroom_price_delhi": 770000,
    }]
    sold = [{
        "chassis": chassis, "model": "Turbo", "variant": "Range Maxx",
        "updated_load_body": "PV", "sap_vehicle_model_id": "oem-maxx-pv",
        "customer_mobile": "91" + mobile, "invoice_number": "CINV-BF-1",
        "registration_number": "RJ14BF0001",
        "_coulsonStatus": "SOLD",
    }]
    monkeypatch.setattr(coulson_client, "login", lambda u, p: "fake-token")
    monkeypatch.setattr(coulson_client, "fetch_sap_models", lambda token: oem_models)
    monkeypatch.setattr(coulson_client, "fetch_present_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_sold_inventory", lambda token, limit=200, **k: sold)
    monkeypatch.setattr(coulson_client, "fetch_transit_inventory", lambda token, limit=200, **k: [])
    monkeypatch.setattr(coulson_client, "fetch_held_inventory", lambda token, limit=200, **k: [])
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")
    r = await client.post("/api/integrations/coulson/sync")
    assert r.status_code == 200, r.text
    assert r.json()["leadsVehicleIds"]["updated"] >= 1
    lead = await server.db.leads.find_one({"leadId": "LD-SOLD-BF-1"})
    assert lead["chassisNumber"] == chassis
    assert lead["invoiceNumber"] == "CINV-BF-1"
    assert lead["numberPlate"] == "RJ14BF0001"
    delivery = await server.db.deliveries.find_one({"leadId": "LD-SOLD-BF-1"})
    assert delivery["chassisNumber"] == chassis
    assert delivery["invoiceNumber"] == "CINV-BF-1"


@pytest.mark.asyncio
async def test_sold_id_backfill_skips_ambiguous_same_mobile(client):
    mobile = "9812302222"
    chassis = "MD9SOLDAMBIG0001"
    await server.db.leads.delete_many({"mobile": mobile})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-A", "customerName": "Twin A", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked",
    })
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-B", "customerName": "Twin B", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked",
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-AMB",
        "model": "Turbo Max", "variant": "Maxx (PV)",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert stats["updated"] == 0
    assert stats["skippedAmbiguous"] >= 2
    a = await server.db.leads.find_one({"leadId": "LD-SOLD-A"})
    b = await server.db.leads.find_one({"leadId": "LD-SOLD-B"})
    assert not a.get("chassisNumber")
    assert not b.get("chassisNumber")


@pytest.mark.asyncio
async def test_sold_id_backfill_prefers_delivered_when_mobile_is_shared(client):
    mobile = "9812303333"
    chassis = "MD9SOLDPREF0001"
    await server.db.leads.delete_many({"mobile": mobile})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-NEW", "customerName": "Open Twin", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "New",
    })
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-DEL", "customerName": "Delivered Twin", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Delivered",
        "deliveryStatus": "Delivered", "deliveryDate": "2026-09-02",
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-PREF",
        "model": "Turbo Max", "variant": "Maxx (PV)",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert stats["updated"] == 1
    del_lead = await server.db.leads.find_one({"leadId": "LD-SOLD-DEL"})
    new_lead = await server.db.leads.find_one({"leadId": "LD-SOLD-NEW"})
    assert del_lead["chassisNumber"] == chassis
    assert del_lead["invoiceNumber"] == "CINV-PREF"
    assert not new_lead.get("chassisNumber")


@pytest.mark.asyncio
@pytest.mark.asyncio
async def test_taken_plate_does_not_block_chassis_or_invoice(client):
    mobile = "9812304666"
    chassis = "MD9PLATEFREE0001"
    await server.db.leads.delete_many({"leadId": {"$in": ["LD-PLATE-WANT", "LD-PLATE-HAS"]}})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.leads.insert_one({
        "leadId": "LD-PLATE-WANT", "customerName": "Needs Chassis", "mobile": mobile,
        "interestedModel": "Hi-Load", "variant": "TR-NC (PV)",
        "accountStatus": "Active", "currentStatus": "Booked",
        "customerOutstanding": 430834,
    })
    await server.db.leads.insert_one({
        "leadId": "LD-PLATE-HAS", "customerName": "Has Plate", "mobile": "9812304777",
        "accountStatus": "Active", "currentStatus": "Delivered",
        "deliveryStatus": "Delivered", "deliveryDate": "2026-09-02",
        "numberPlate": "RJ14TAKEN",
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "AF-PLATE-1",
        "numberPlate": "RJ14TAKEN", "motorNumber": "MTR-PLATE-1",
        "batteryNumber": "BAT-PLATE-1", "soldDate": "2026-10-14",
        "model": "Hi-Load", "variant": "TR-NC (PV)",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    want = await server.db.leads.find_one({"leadId": "LD-PLATE-WANT"})
    assert want["chassisNumber"] == chassis
    assert want["invoiceNumber"] == "AF-PLATE-1"
    assert want.get("motorNumber") == "MTR-PLATE-1"
    assert str(want.get("numberPlate") or "") == ""
    assert stats["updated"] >= 1
    note = next(row for row in stats["filled"] if row["leadId"] == "LD-PLATE-WANT")
    assert "number plate" in note["note"]


@pytest.mark.asyncio
async def test_sold_id_backfill_does_not_steal_live_chassis(client):
    mobile = "9812304444"
    chassis = "MD9SOLDTAKEN0001"
    await server.db.leads.delete_many({"leadId": {"$in": ["LD-SOLD-WANT", "LD-SOLD-HAS"]}})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-WANT", "customerName": "Wants Chassis", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked",
    })
    await server.db.leads.insert_one({
        "leadId": "LD-SOLD-HAS", "customerName": "Already Has", "mobile": "9812305555",
        "interestedModel": "Storm", "variant": "Storm LR (PV) Reg C7 6.6kWh",
        "accountStatus": "Active", "currentStatus": "Delivered",
        "deliveryStatus": "Delivered", "deliveryDate": "2026-09-02",
        "chassisNumber": chassis, "invoiceNumber": "CINV-HAS-KEEP",
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-TAKE",
        "model": "Turbo Max", "variant": "Maxx (PV)",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    want = await server.db.leads.find_one({"leadId": "LD-SOLD-WANT"})
    has = await server.db.leads.find_one({"leadId": "LD-SOLD-HAS"})
    assert not want.get("chassisNumber")
    assert has["chassisNumber"] == chassis
    assert has["invoiceNumber"] == "CINV-HAS-KEEP"
    assert has["variant"] == "Storm LR (PV) Reg C7 6.6kWh"
    assert has.get("oemSkuNeedsReview") is True
    assert "LD-SOLD-WANT" not in {row["leadId"] for row in stats["filled"]}
    await server.db.leads.delete_many({"leadId": {"$in": ["LD-SOLD-WANT", "LD-SOLD-HAS"]}})


def test_name_match_needs_two_words():
    assert oem_sync._name_key_usable("sakil ali")
    assert oem_sync._name_key_usable("prakash chand ranwa")
    assert not oem_sync._name_key_usable("ali")
    assert not oem_sync._name_key_usable("")
    assert oem_sync._norm_person_name("Prakash  chand Ranwa") == "prakash chand ranwa"


def test_vehicle_customer_name_reads_nested():
    assert oem_sync.vehicle_customer_name({"customer_name": "Roshan Sharma"}) == "Roshan Sharma"
    assert oem_sync.vehicle_customer_name({"customer": {"name": "Sakil Ali"}}) == "Sakil Ali"
    assert oem_sync.vehicle_customer_name({"chassis": "X"}) == ""


@pytest.mark.asyncio
async def test_blank_or_wrong_mobile_fills_from_unique_sold_name(client):
    """A blank CRM mobile takes the one OEM name. A different 10-digit mobile does not."""
    rows = [
        ("LD-NM-1", "Roshan Sharma", "", "9777099101", "MD9NMROSHAN0001", "INV-NM-1"),
        ("LD-NM-2", "Prakash chand Ranwa", "9000000002", "9777099102", "MD9NMPRAKASH01", "INV-NM-2"),
        ("LD-NM-3", "Vivan point", "", "9777099103", "MD9NMVIVAN00001", "INV-NM-3"),
        ("LD-NM-4", "Sakil Ali", "NA", "9777099104", "MD9NMSAKIL00001", "INV-NM-4"),
    ]
    await server.db.leads.delete_many({"leadId": {"$in": [r[0] for r in rows]}})
    await server.db.oem_sold.delete_many({"chassis": {"$in": [r[4] for r in rows]}})
    keys = {oem_sync._norm_person_name(r[1]) for r in rows}
    async for existing in server.db.leads.find({}):
        if oem_sync._norm_person_name(existing.get("customerName")) in keys:
            await server.db.leads.delete_one({"leadId": existing["leadId"]})
    for lid, name, crm_mobile, oem_mobile, chassis, invoice in rows:
        await server.db.leads.insert_one({
            "leadId": lid, "customerName": name, "mobile": crm_mobile,
            "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
            "accountStatus": "Active", "currentStatus": "Booked",
        })
        await server.db.oem_sold.insert_one({
            "chassis": chassis, "mobile": oem_mobile, "invoiceNumber": invoice,
            "customerName": name, "model": "Turbo Max", "variant": "Maxx (PV)",
        })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert stats["mobilesUpdated"] == 3
    for lid, name, crm_mobile, oem_mobile, chassis, invoice in rows:
        lead = await server.db.leads.find_one({"leadId": lid})
        if crm_mobile == "9000000002":
            assert lead["mobile"] == "9000000002", lid
            assert not lead.get("chassisNumber"), lid
            continue
        assert lead["mobile"] == oem_mobile, lid
        assert lead["chassisNumber"] == chassis
        assert lead["invoiceNumber"] == invoice
    await server.db.leads.delete_many({"leadId": {"$in": [r[0] for r in rows]}})


@pytest.mark.asyncio
async def test_duplicate_sold_name_does_not_copy_mobile(client):
    await server.db.leads.delete_many({"leadId": "LD-NM-DUP"})
    await server.db.oem_sold.delete_many({"customerName": "Roshan Sharma"})
    await server.db.leads.insert_one({
        "leadId": "LD-NM-DUP", "customerName": "Roshan Sharma", "mobile": "",
        "accountStatus": "Active", "currentStatus": "Booked",
    })
    await server.db.oem_sold.insert_one({
        "chassis": "MD9NMDUPA", "mobile": "9811110091", "invoiceNumber": "A",
        "customerName": "Roshan Sharma",
    })
    await server.db.oem_sold.insert_one({
        "chassis": "MD9NMDUPB", "mobile": "9811110092", "invoiceNumber": "B",
        "customerName": "Roshan Sharma",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    lead = await server.db.leads.find_one({"leadId": "LD-NM-DUP"})
    assert not lead.get("chassisNumber")
    assert not lead.get("mobile")
    assert stats["updated"] == 0
    await server.db.leads.delete_many({"leadId": "LD-NM-DUP"})


@pytest.mark.asyncio
async def test_unique_mobile_still_wins_over_name(client):
    await server.db.leads.delete_many({"leadId": "LD-NM-MOB"})
    await server.db.oem_sold.delete_many({"chassis": {"$in": ["MD9NMMOB1", "MD9NMMOB2"]}})
    await server.db.leads.insert_one({
        "leadId": "LD-NM-MOB", "customerName": "Roshan Sharma", "mobile": "9811110088",
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked",
    })
    await server.db.oem_sold.insert_one({
        "chassis": "MD9NMMOB1", "mobile": "9811110088", "invoiceNumber": "MOB-WIN",
        "customerName": "Someone Else", "model": "Turbo Max", "variant": "Maxx (PV)",
    })
    await server.db.oem_sold.insert_one({
        "chassis": "MD9NMMOB2", "mobile": "9811110077", "invoiceNumber": "NAME-ROW",
        "customerName": "Roshan Sharma", "model": "Turbo Max", "variant": "Maxx (PV)",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    lead = await server.db.leads.find_one({"leadId": "LD-NM-MOB"})
    assert lead["chassisNumber"] == "MD9NMMOB1"
    assert lead["invoiceNumber"] == "MOB-WIN"
    assert lead["mobile"] == "9811110088"
    assert stats["mobilesUpdated"] == 0
    await server.db.leads.delete_many({"leadId": "LD-NM-MOB"})


def test_same_mobile_two_models_match_unique_sold_rows():
    sold = [
        {"chassis": "MD9TWOA", "mobile": "9990000001", "model": "Turbo Max", "variant": "Maxx (PV)",
         "customerName": "Fleet Co"},
        {"chassis": "MD9TWOB", "mobile": "9990000001", "model": "Storm EV", "variant": "Storm (PV)",
         "customerName": "Fleet Co"},
    ]
    turbo = {"mobile": "9990000001", "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
             "customerName": "Fleet Co"}
    storm = {"mobile": "9990000001", "interestedModel": "Storm EV", "variant": "Storm (PV)",
             "customerName": "Fleet Co"}
    assert oem_sync.match_sold_row(turbo, sold)["chassis"] == "MD9TWOA"
    assert oem_sync.match_sold_row(storm, sold)["chassis"] == "MD9TWOB"


def test_five_identical_sold_rows_stay_unmatched_until_chassis_set():
    sold = [
        {"chassis": f"MD9FIVE{i}", "mobile": "9990000002", "model": "Turbo Max",
         "variant": "Maxx (PV)", "customerName": "Repeat Buyer"}
        for i in range(5)
    ]
    lead = {"mobile": "9990000002", "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
            "customerName": "Repeat Buyer"}
    assert oem_sync.match_sold_row(lead, sold) is None
    occupied = {"MD9FIVE0"}
    owned = {**lead, "chassisNumber": "MD9FIVE0"}
    assert oem_sync.match_sold_row(owned, sold, occupied)["chassis"] == "MD9FIVE0"
    assert oem_sync.match_sold_row(lead, sold, occupied) is None


@pytest.mark.asyncio
async def test_apply_sold_same_mobile_two_models_writes_both(client):
    await server.db.leads.delete_many({"leadId": {"$in": ["LD-SM-A", "LD-SM-B"]}})
    await server.db.oem_sold.delete_many({"chassis": {"$in": ["MD9SMA", "MD9SMB"]}})
    await server.db.leads.insert_one({
        "leadId": "LD-SM-A", "customerName": "Fleet Co", "mobile": "9811110066",
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked",
    })
    await server.db.leads.insert_one({
        "leadId": "LD-SM-B", "customerName": "Fleet Co", "mobile": "9811110066",
        "interestedModel": "Storm EV", "variant": "Storm (PV)",
        "accountStatus": "Active", "currentStatus": "Booked",
    })
    await server.db.oem_sold.insert_one({
        "chassis": "MD9SMA", "mobile": "9811110066", "invoiceNumber": "INV-A",
        "customerName": "Fleet Co", "model": "Turbo Max", "variant": "Maxx (PV)",
    })
    await server.db.oem_sold.insert_one({
        "chassis": "MD9SMB", "mobile": "9811110066", "invoiceNumber": "INV-B",
        "customerName": "Fleet Co", "model": "Storm EV", "variant": "Storm (PV)",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    a = await server.db.leads.find_one({"leadId": "LD-SM-A"})
    b = await server.db.leads.find_one({"leadId": "LD-SM-B"})
    assert a["chassisNumber"] == "MD9SMA" and a["invoiceNumber"] == "INV-A"
    assert b["chassisNumber"] == "MD9SMB" and b["invoiceNumber"] == "INV-B"
    assert stats["updated"] == 2
    await server.db.leads.delete_many({"leadId": {"$in": ["LD-SM-A", "LD-SM-B"]}})


async def _booked_cleared_lead(lead_id, mobile, name="No Chassis Yet"):
    await server.db.leads.delete_many({"leadId": lead_id})
    await server.db.insurance_agents.update_one(
        {"agentId": "IA-SOLD-1"},
        {"$set": {"agentId": "IA-SOLD-1", "agentName": "Sold Test Agent", "status": "Active"}},
        upsert=True,
    )
    await server.db.leads.insert_one({
        "leadId": lead_id, "customerName": name, "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (PV)",
        "accountStatus": "Active", "currentStatus": "Booked", "bookingDate": "2026-09-02",
        "deliveryStatus": "Pending", "customerOutstanding": 0, "customerPayable": 785000,
        "totalReceived": 785000, "exShowroom": 785000, "insuranceArrangedBy": "dealer",
    })


def _delivery_yes(**over):
    body = {
        "insurance": "Yes", "registration": "Yes", "invoice": "Yes", "pdi": "Yes",
        "rc": "Yes", "insurerName": "ICICI", "insuranceAgentId": "IA-SOLD-1",
        "invoiceNumber": "", "chassisNumber": "", "numberPlate": "",
        "delivered": "Yes", "deliveryDate": "2026-09-02",
    }
    body.update(over)
    return body


@pytest.mark.asyncio
async def test_mark_delivered_without_chassis_when_oem_sold_is_empty(client):
    """TL / GM / Owner mark delivered; chassis/invoice are not a gate."""
    mobile = "9811100777"
    await _booked_cleared_lead("LD-DEL-NO-OEM", mobile)
    r = await client.put("/api/leads/LD-DEL-NO-OEM/delivery", json=_delivery_yes())
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": "LD-DEL-NO-OEM"})
    assert server._is_delivered(lead) is True
    assert not (lead.get("chassisNumber") or "").strip()
    missing = await oem_sync.delivered_missing_vehicle_ids(server.db)
    assert any(row["leadId"] == "LD-DEL-NO-OEM" for row in missing)


@pytest.mark.asyncio
async def test_delivered_lead_backfills_chassis_from_oem_sold(client):
    mobile = "9811100666"
    chassis = "MD9DELBACKFILL01"
    await _booked_cleared_lead("LD-DEL-BACKFILL", mobile, "Backfill Delivered")
    r = await client.put("/api/leads/LD-DEL-BACKFILL/delivery", json=_delivery_yes())
    assert r.status_code == 200, r.text
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-DEL-BF",
        "model": "Turbo Max", "variant": "Maxx (PV)", "coulsonStatus": "SOLD",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert stats["updated"] >= 1
    lead = await server.db.leads.find_one({"leadId": "LD-DEL-BACKFILL"})
    assert lead["chassisNumber"] == chassis
    assert lead["invoiceNumber"] == "CINV-DEL-BF"
    missing = await oem_sync.delivered_missing_vehicle_ids(server.db)
    assert not any(row["leadId"] == "LD-DEL-BACKFILL" for row in missing)


@pytest.mark.asyncio
async def test_tl_marks_delivered_without_typing_chassis(client):
    mobile = "9811100555"
    chassis = "MD9TLDELIVERY001"
    await _booked_cleared_lead("LD-TL-DELIVER", mobile, "TL Delivery")
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-TL-DEL",
        "model": "Turbo Max", "variant": "Maxx (PV)", "coulsonStatus": "SOLD",
    })
    email = "tl.delivery@euler.com"
    await server.client[os.environ["DB_NAME"]].users.delete_many({"email": email})
    created = await client.post("/api/auth/users", json={
        "email": email, "password": "euler@123", "name": "Team Leader", "role": "tl",
        "loginId": "tl.delivery"})
    assert created.status_code == 200, created.text
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as tl:
        login = await tl.post("/api/auth/login", json={"email": email, "password": "euler@123"})
        assert login.status_code == 200, login.text
        tl.headers.update({"Authorization": f"Bearer {login.json()['token']}"})
        r = await tl.put("/api/leads/LD-TL-DELIVER/delivery", json=_delivery_yes())
        assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": "LD-TL-DELIVER"})
    assert server._is_delivered(lead) is True
    assert lead["chassisNumber"] == chassis
    assert lead["invoiceNumber"] == "CINV-TL-DEL"


@pytest.mark.asyncio
async def test_empty_sold_pull_keeps_existing_oem_sold(client, monkeypatch):
    """A blank Coulson Sold response must not wipe chassis/invoice already synced."""
    chassis = "MD9KEEPEXISTING01"
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": "9811100444", "invoiceNumber": "CINV-KEEP",
        "model": "Turbo Max", "variant": "Maxx (PV)", "coulsonStatus": "SOLD",
    })
    monkeypatch.setattr(coulson_client, "login", lambda u, p: "fake-token")
    monkeypatch.setattr(coulson_client, "fetch_sold_inventory", lambda token, limit=200, **k: [])
    await server.oem_sync.save_credentials(server.db, "dealer.user", "secret")
    kept = await oem_sync.refresh_sold_inventory(server.db)
    assert kept >= 1
    row = await server.db.oem_sold.find_one({"chassis": chassis})
    assert row is not None
    assert row["invoiceNumber"] == "CINV-KEEP"


@pytest.mark.asyncio
async def test_mark_delivered_never_fills_a_different_models_chassis(client):
    """Unique mobile is not enough when the OEM billed another model.

    Repeat buyers (Storm delivered, Turbo Max booked) share one mobile. Copying
    the only Sold chassis on that mobile put the Storm's chassis on the Turbo
    Max file. A different model is now left for the desk to fill by hand."""
    mobile = "9811100333"
    chassis = "MD9UNIQUEMOBILE01"
    await _booked_cleared_lead("LD-UNIQUE-MOB", mobile, "Unique Mobile")
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-UNIQ",
        "model": "Hi-Load", "variant": "XR", "coulsonStatus": "SOLD",
    })
    r = await client.put("/api/leads/LD-UNIQUE-MOB/delivery", json=_delivery_yes())
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": "LD-UNIQUE-MOB"})
    assert server._is_delivered(lead) is True
    assert (lead.get("chassisNumber") or "") == ""
    assert (lead.get("invoiceNumber") or "") != "CINV-UNIQ"
    assert lead["interestedModel"] == "Turbo Max"
    assert lead["variant"] == "Maxx (PV)"


def test_sold_body_fields_maps_catalog_sku():
    row = {"model": "Turbo Max", "variant": "Maxx (DV220)", "oemSkuKey": "turbo.maxx.dv220"}
    fields = oem_sync.sold_body_fields(row)
    assert fields["variant"] == "Maxx (DV220)"
    assert fields["bodyType"] == "DV220"
    assert oem_sync.can_adopt_sold_body(
        {"interestedModel": "Turbo Max", "variant": "Maxx (FB)", "accountStatus": "Active"},
        row,
    )
    assert not oem_sync.can_adopt_sold_body(
        {"interestedModel": "Turbo Max", "variant": "Maxx (FB)", "accountStatus": "Active"},
        {"model": "Hi-Load", "variant": "XR"},
    )
    assert not oem_sync.lead_allows_body_adopt({
        "accountStatus": "Active", "currentStatus": "Delivered", "deliveryStatus": "Delivered",
    })


def test_sold_body_fields_converts_fb_when_updated_load_body_is_dv():
    row = {
        "model": "Turbo Max", "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb",
        "updatedLoadBody": "DV220",
    }
    fields = oem_sync.sold_body_fields(row)
    assert fields["variant"] == "Maxx (DV220)"
    assert fields["bodyType"] == "DV220"
    assert fields["oemSkuKey"] == "turbo.maxx.dv220"
    avail = oem_sync.available_body_fields(row)
    assert avail["bodyType"] == "FB"
    assert avail["variant"] == "Maxx (FB)"


def test_sku_for_sold_vehicle_prefers_converted_load_body():
    oem_by_id = {
        "oem-maxx-fb": {
            "id": "oem-maxx-fb", "model": "Turbo", "variant": "Range Maxx",
            "load_body": "FB", "sap_product_name": "TURBO RANGEMAXX FB",
        },
    }
    sku = oem_sync.sku_for_sold_vehicle({
        "model": "Turbo", "variant": "Range Maxx",
        "load_body": "FB", "updated_load_body": "DV220",
        "sap_vehicle_model_id": "oem-maxx-fb",
        "sap_product_name": "TURBO RANGEMAXX FB",
    }, oem_by_id)
    assert sku and sku.key == "turbo.maxx.dv220"


def test_fill_lead_skus_single_unit_fb_to_dv():
    lead = {
        "interestedModel": "Turbo Max", "variant": "Maxx (FB)",
        "chassisNumber": "MD9SOLO01",
        "currentStatus": "Delivered", "deliveryStatus": "Delivered",
    }
    sold = [{
        "chassis": "MD9SOLO01", "model": "Turbo Max", "variant": "Maxx (FB)",
        "oemSkuKey": "turbo.maxx.fb", "updatedLoadBody": "DV220",
    }]
    patch = oem_sync.fill_lead_skus(lead, sold)
    assert patch["interestedModel"] == "Turbo Max"
    assert patch["variant"] == "Maxx (DV220)"
    assert patch["originalVariant"] == "Maxx (FB)"
    assert patch.get("oemBodyMismatch") is False
    assert patch.get("availableBodyType") == "FB"
    assert patch.get("oemBilledBodyType") == "DV220"


def test_fill_pack_unit_skus_blank_and_fb_to_dv():
    lead = {
        "interestedModel": "Turbo Max", "variant": "Maxx (DV220)",
        "units": [
            {"sno": 1, "chassisNumber": "MD9A", "model": "Turbo Max", "variant": "Maxx (DV220)"},
            {"sno": 6, "chassisNumber": "MD9J217750", "model": "", "variant": ""},
            {"sno": 7, "chassisNumber": "MD9K217101", "model": "Turbo Max", "variant": "Maxx (FB)"},
        ],
    }
    sold = [
        {"chassis": "MD9J217750", "model": "Turbo Max", "variant": "Maxx (FB)",
         "oemSkuKey": "turbo.maxx.fb"},
        {"chassis": "MD9K217101", "model": "Turbo Max", "variant": "Maxx (FB)",
         "oemSkuKey": "turbo.maxx.fb", "updatedLoadBody": "DV220"},
    ]
    units = oem_sync.fill_pack_unit_skus(lead, sold)
    assert units[1]["model"] == "Turbo Max"
    assert units[1]["variant"] == "Maxx (FB)"
    assert units[1].get("oemSkuNeedsReview") is not True
    assert units[2]["variant"] == "Maxx (DV220)"
    assert units[2]["originalVariant"] == "Maxx (FB)"
    assert units[2].get("availableBodyType") == "FB"
    assert units[2].get("oemBilledBodyType") == "DV220"


def test_available_and_billed_body_any_conversion():
    """Yard body vs billed body — PV→DV, HD→DV, FB→PV, not only FB→DV."""
    pv = {
        "model": "Turbo Max", "variant": "Maxx (PV)", "oemSkuKey": "turbo.maxx.pv",
        "updatedLoadBody": "DV220",
    }
    billed = oem_sync.sold_body_fields(pv)
    avail = oem_sync.available_body_fields(pv)
    assert billed["variant"] == "Maxx (DV220)" and billed["bodyType"] == "DV220"
    assert avail["variant"] == "Maxx (PV)" and avail["bodyType"] == "PV"

    hd = {
        "model": "Turbo Max", "variant": "Maxx (HD)", "oemSkuKey": "turbo.maxx.hd",
        "updatedLoadBody": "DV220",
    }
    billed = oem_sync.sold_body_fields(hd)
    avail = oem_sync.available_body_fields(hd)
    assert billed["bodyType"] == "DV220"
    assert avail["bodyType"] == "HD"

    fb_pv = {
        "model": "Turbo Max", "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb",
        "updatedLoadBody": "PV",
    }
    billed = oem_sync.sold_body_fields(fb_pv)
    avail = oem_sync.available_body_fields(fb_pv)
    assert billed["variant"] == "Maxx (PV)" and billed["bodyType"] == "PV"
    assert avail["variant"] == "Maxx (FB)" and avail["bodyType"] == "FB"

    pv_fb = {
        "model": "Turbo Max", "variant": "Maxx (PV)", "oemSkuKey": "turbo.maxx.pv",
        "loadBody": "PV", "updatedLoadBody": "FB",
    }
    billed = oem_sync.sold_body_fields(pv_fb)
    avail = oem_sync.available_body_fields(pv_fb)
    assert billed["variant"] == "Maxx (FB)" and billed["bodyType"] == "FB"
    assert avail["variant"] == "Maxx (PV)" and avail["bodyType"] == "PV"

    pv_dv = {
        "model": "Turbo Max", "variant": "Maxx (PV)", "oemSkuKey": "turbo.maxx.pv",
        "loadBody": "PV", "updatedLoadBody": "DV220",
    }
    billed = oem_sync.sold_body_fields(pv_dv)
    assert billed["variant"] == "Maxx (DV220)" and billed["bodyType"] == "DV220"


def test_fill_lead_skus_pv_fb_and_dv_conversions():
    cases = (
        ("Maxx (PV)", "PV", "FB", "Maxx (FB)"),
        ("Maxx (FB)", "FB", "PV", "Maxx (PV)"),
        ("Maxx (FB)", "FB", "DV220", "Maxx (DV220)"),
        ("Maxx (PV)", "PV", "DV220", "Maxx (DV220)"),
    )
    for booked, built, billed_body, want in cases:
        lead = {
            "interestedModel": "Turbo Max", "variant": booked,
            "chassisNumber": "MD9CONV01",
            "currentStatus": "Booked",
        }
        sold = [{
            "chassis": "MD9CONV01", "model": "Turbo Max", "variant": booked,
            "loadBody": built, "updatedLoadBody": billed_body,
        }]
        patch = oem_sync.fill_lead_skus(lead, sold)
        assert patch["variant"] == want, (booked, built, billed_body, patch)
        assert patch.get("oemBilledVariant") == want


def test_sold_body_keeps_billed_sku_when_updated_body_missing():
    """Yard load body must not rewrite a chassis already mapped to the billed SKU."""
    row = {
        "model": "Turbo Max", "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb",
        "loadBody": "PV", "updatedLoadBody": "",
    }
    fields = oem_sync.sold_body_fields(row)
    assert fields["variant"] == "Maxx (FB)"


def test_sku_for_sold_vehicle_pv_to_fb_and_fb_to_pv():
    oem_by_id = {
        "oem-maxx-pv": {
            "id": "oem-maxx-pv", "model": "Turbo", "variant": "Range Maxx",
            "load_body": "PV", "sap_product_name": "TURBO RANGEMAXX PV",
        },
        "oem-maxx-fb": {
            "id": "oem-maxx-fb", "model": "Turbo", "variant": "Range Maxx",
            "load_body": "FB", "sap_product_name": "TURBO RANGEMAXX FB",
        },
    }
    pv_fb = oem_sync.sku_for_sold_vehicle({
        "model": "Turbo", "variant": "Range Maxx",
        "load_body": "PV", "updated_load_body": "FB",
        "sap_vehicle_model_id": "oem-maxx-pv",
        "sap_product_name": "TURBO RANGEMAXX PV",
    }, oem_by_id)
    assert pv_fb and pv_fb.key == "turbo.maxx.fb"
    fb_pv = oem_sync.sku_for_sold_vehicle({
        "model": "Turbo", "variant": "Range Maxx",
        "load_body": "FB", "updated_load_body": "PV",
        "sap_vehicle_model_id": "oem-maxx-fb",
        "sap_product_name": "TURBO RANGEMAXX FB",
    }, oem_by_id)
    assert fb_pv and fb_pv.key == "turbo.maxx.pv"
    pv_dv = oem_sync.sku_for_sold_vehicle({
        "model": "Turbo", "variant": "Range Maxx",
        "load_body": "PV", "updated_load_body": "DV220",
        "sap_vehicle_model_id": "oem-maxx-pv",
        "sap_product_name": "TURBO RANGEMAXX PV",
    }, oem_by_id)
    assert pv_dv and pv_dv.key == "turbo.maxx.dv220"


def test_fill_pack_stamps_available_when_unit_already_billed_dv():
    lead = {
        "interestedModel": "Turbo Max", "variant": "Maxx (DV220)",
        "units": [
            {"sno": 1, "chassisNumber": "MD9K217101",
             "model": "Turbo Max", "variant": "Maxx (DV220)"},
        ],
    }
    sold = [{
        "chassis": "MD9K217101", "model": "Turbo Max", "variant": "Maxx (FB)",
        "oemSkuKey": "turbo.maxx.fb", "updatedLoadBody": "DV220",
    }]
    units = oem_sync.fill_pack_unit_skus(lead, sold)
    assert units[0]["variant"] == "Maxx (DV220)"
    assert units[0].get("availableBodyType") == "FB"
    assert units[0].get("oemBilledBodyType") == "DV220"
    patch = oem_sync.fill_lead_skus(lead, sold)
    assert patch.get("availableBodyType") == "FB"
    assert patch.get("oemBilledBodyType") == "DV220"
    assert patch.get("interestedModel") in (None, "Turbo Max")


@pytest.mark.asyncio
async def test_sold_sync_adopts_fb_to_dv_on_active_file(client):
    mobile = "9811100221"
    chassis = "MD9BODYADOPT0001"
    await server.db.leads.delete_many({"leadId": "LD-BODY-ADOPT"})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.leads.insert_one({
        "leadId": "LD-BODY-ADOPT", "customerName": "Body Convert", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (FB)",
        "accountStatus": "Active", "currentStatus": "Booked", "bookingDate": "2026-10-10",
        "customerPayable": 760000, "exShowroom": 760000,
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-DV-1",
        "model": "Turbo Max", "variant": "Maxx (DV220)", "bodyType": "DV220",
        "oemSkuKey": "turbo.maxx.dv220", "coulsonStatus": "SOLD",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert stats["bodyAdopted"] == 1
    lead = await server.db.leads.find_one({"leadId": "LD-BODY-ADOPT"})
    assert lead["chassisNumber"] == chassis
    assert lead["variant"] == "Maxx (DV220)"
    assert lead["originalVariant"] == "Maxx (FB)"
    assert lead["oemBilledVariant"] == "Maxx (DV220)"
    assert lead.get("oemBodyMismatch") is False


@pytest.mark.asyncio
async def test_sold_sync_mismatch_only_after_delivered(client):
    mobile = "9811100222"
    chassis = "MD9BODYMISMATCH01"
    await server.db.leads.delete_many({"leadId": "LD-BODY-MISMATCH"})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.leads.insert_one({
        "leadId": "LD-BODY-MISMATCH", "customerName": "Already Out", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (FB)",
        "accountStatus": "Active", "currentStatus": "Delivered",
        "deliveryStatus": "Delivered", "deliveryDate": "2026-10-09",
        "chassisNumber": chassis,
    })
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-DV-2",
        "model": "Turbo Max", "variant": "Maxx (DV220)", "bodyType": "DV220",
        "oemSkuKey": "turbo.maxx.dv220", "coulsonStatus": "SOLD",
    })
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert stats["bodyAdopted"] == 0
    lead = await server.db.leads.find_one({"leadId": "LD-BODY-MISMATCH"})
    assert lead["variant"] == "Maxx (DV220)"
    assert lead["originalVariant"] == "Maxx (FB)"
    assert lead.get("oemBodyMismatch") is False
    assert lead["oemBilledVariant"] == "Maxx (DV220)"
    accept = await client.post("/api/leads/LD-BODY-MISMATCH/adopt-oem-body")
    assert accept.status_code == 200, accept.text
    lead = await server.db.leads.find_one({"leadId": "LD-BODY-MISMATCH"})
    assert lead["variant"] == "Maxx (DV220)"
    assert lead.get("oemBodyMismatch") is False


@pytest.mark.asyncio
async def test_sold_sync_fills_delivered_pack_blank_units_as_dv(client):
    mobile = "8980143558"
    lid = "LD-PACK-FB-DV"
    await server.db.leads.delete_many({"leadId": lid})
    await server.db.oem_sold.delete_many({"mobile": mobile})
    await server.db.leads.insert_one({
        "leadId": lid, "customerName": "MessengerSCS", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (DV220)",
        "accountStatus": "Active", "currentStatus": "Delivered",
        "deliveryStatus": "Delivered", "deliveryDate": "2026-10-10",
        "sameOrderMultiUnit": True, "chassisNumber": "MD9PACKDV01",
        "units": [
            {"sno": 1, "chassisNumber": "MD9PACKDV01", "model": "Turbo Max",
             "variant": "Maxx (DV220)"},
            {"sno": 6, "chassisNumber": "MD9PACKFB06", "model": "", "variant": ""},
            {"sno": 7, "chassisNumber": "MD9PACKFB07", "model": "Turbo Max",
             "variant": "Maxx (FB)"},
        ],
    })
    await server.db.oem_sold.insert_many([
        {"chassis": "MD9PACKDV01", "mobile": mobile, "invoiceNumber": "INV-1",
         "model": "Turbo Max", "variant": "Maxx (DV220)", "oemSkuKey": "turbo.maxx.dv220",
         "coulsonStatus": "SOLD"},
        {"chassis": "MD9PACKFB06", "mobile": mobile, "invoiceNumber": "INV-6",
         "model": "Turbo Max", "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb",
         "coulsonStatus": "SOLD"},
        {"chassis": "MD9PACKFB07", "mobile": mobile, "invoiceNumber": "INV-7",
         "model": "Turbo Max", "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb",
         "updatedLoadBody": "DV220", "coulsonStatus": "SOLD"},
    ])
    stats = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert stats["bodyUnitsFilled"] >= 1
    lead = await server.db.leads.find_one({"leadId": lid})
    by_ch = {oem_sync._norm_chassis(u.get("chassisNumber")): u for u in lead["units"]}
    assert by_ch["MD9PACKFB06"]["variant"] == "Maxx (FB)"
    assert by_ch["MD9PACKFB07"]["variant"] == "Maxx (DV220)"
    assert lead["variant"] == "Maxx (DV220)"


@pytest.mark.asyncio
async def test_each_chassis_keeps_its_oem_body_and_a_blank_invoice_waits(client):
    """Two billed months: DV and FB stay themselves. A nameless invoice is not guessed."""
    lid = "LD-MIX-BODY"
    mobile = "8386096960"
    await server.db.leads.delete_many({"leadId": lid})
    await server.db.oem_sold.delete_many({"mobile": mobile})
    await server.db.leads.insert_one({
        "leadId": lid, "customerName": "ganesh ram choudhary", "mobile": mobile,
        "interestedModel": "Turbo Max", "variant": "Maxx (DV220)",
        "accountStatus": "Active", "currentStatus": "Booked",
        "bookingDate": "2026-09-01", "sameOrderMultiUnit": True,
        "chassisNumber": "MD9GANESHDV", "exShowroom": 809999,
        "units": [
            {"sno": 1, "chassisNumber": "MD9GANESHDV", "model": "Turbo Max",
             "variant": "Maxx (DV220)", "exShowroom": 809999},
            {"sno": 2, "chassisNumber": "MD9GANESHFB", "model": "Turbo Max",
             "variant": "Maxx (DV220)", "exShowroom": 809999},
            {"sno": 3, "chassisNumber": "MD9GANESHUNK", "model": "Turbo Max",
             "variant": "Maxx (DV220)", "exShowroom": 809999},
        ],
    })
    await server.db.oem_sold.insert_many([
        {"chassis": "MD9GANESHDV", "mobile": mobile, "model": "Turbo Max",
         "variant": "Maxx (DV220)", "oemSkuKey": "turbo.maxx.dv220",
         "soldDate": "2026-09-16", "coulsonStatus": "SOLD"},
        {"chassis": "MD9GANESHFB", "mobile": mobile, "model": "Turbo Max",
         "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb",
         "soldDate": "2026-10-16", "coulsonStatus": "SOLD"},
        {"chassis": "MD9GANESHUNK", "mobile": mobile, "soldDate": "2026-11-02",
         "coulsonStatus": "SOLD"},
    ])
    await oem_sync.apply_sold_vehicle_ids_to_leads(
        server.db, on_variants_corrected=server._reprice_exact_variant_units)
    lead = await server.db.leads.find_one({"leadId": lid})
    by = {oem_sync._norm_chassis(u["chassisNumber"]): u for u in lead["units"]}
    assert by["MD9GANESHDV"]["variant"] == "Maxx (DV220)"
    assert float(by["MD9GANESHDV"].get("exShowroom") or 0) == 809999
    assert by["MD9GANESHFB"]["variant"] == "Maxx (FB)"
    # 1 Sep 2026 Turbo list price is the catalog ex-showroom plus the uplift.
    assert float(by["MD9GANESHFB"].get("exShowroom") or 0) == 760000 + server.TURBO_EXSHOWROOM_UPLIFT
    assert by["MD9GANESHUNK"]["variant"] == "Maxx (DV220)"
    assert float(by["MD9GANESHUNK"].get("exShowroom") or 0) == 809999
    assert by["MD9GANESHUNK"]["oemSkuNeedsReview"] is True
    queued = server._variant_confirm_queue([lead])
    assert any(row["chassis"] == "MD9GANESHUNK" for row in queued)
    confirmed = await client.put(f"/api/leads/{lid}/confirm-variant", json={
        "model": "Turbo Max", "variant": "Maxx (PV)", "unitSno": 3,
    })
    assert confirmed.status_code == 200, confirmed.text
    lead = await server.db.leads.find_one({"leadId": lid})
    by = {oem_sync._norm_chassis(u["chassisNumber"]): u for u in lead["units"]}
    assert by["MD9GANESHUNK"]["variant"] == "Maxx (PV)"
    assert by["MD9GANESHUNK"].get("oemSkuNeedsReview") in (False, None, "")
    assert by["MD9GANESHUNK"].get("oemSkuConfirmed") is True
    assert by["MD9GANESHFB"]["variant"] == "Maxx (FB)"
    assert by["MD9GANESHDV"]["variant"] == "Maxx (DV220)"
    assert not any(row["chassis"] == "MD9GANESHUNK" for row in server._variant_confirm_queue([lead]))
    await oem_sync.apply_sold_vehicle_ids_to_leads(
        server.db, on_variants_corrected=server._reprice_exact_variant_units)
    lead = await server.db.leads.find_one({"leadId": lid})
    by = {oem_sync._norm_chassis(u["chassisNumber"]): u for u in lead["units"]}
    assert by["MD9GANESHUNK"]["variant"] == "Maxx (PV)"
    assert by["MD9GANESHUNK"].get("oemSkuConfirmed") is True
    assert by["MD9GANESHUNK"].get("oemSkuNeedsReview") in (False, None, "")
    billed = oem_sync.classify_oem_billing([
        {"chassis": "MD9GANESHUNK", "mobile": mobile, "customerName": "ganesh ram choudhary",
         "soldDate": "2026-11-02", "coulsonStatus": "SOLD"},
    ], [lead])
    assert billed[0]["skuNeedsReview"] is False
    assert billed[0]["variant"] == "Maxx (PV)"


def test_stale_sibling_billed_label_follows_that_chassis():
    """A DV pack label must not stay on a chassis OEM billed as FB or PV.

    Live files kept Maxx (DV220) in oemBilledVariant after the working variant
    had already been corrected to the chassis's own body. The next sync
    replaces the label. It does not copy that body onto the DV sibling.
    """
    lead = {
        "leadId": "LD-STALE-LABEL",
        "interestedModel": "Turbo Max", "variant": "Maxx (DV220)",
        "chassisNumber": "MD9STALEDV", "sameOrderMultiUnit": True,
        "oemBilledModel": "Turbo Max", "oemBilledVariant": "Maxx (DV220)",
        "oemBilledBodyType": "DV220",
        "units": [
            {"sno": 1, "chassisNumber": "MD9STALEDV", "model": "Turbo Max",
             "variant": "Maxx (DV220)", "oemBilledVariant": "Maxx (DV220)",
             "oemBilledBodyType": "DV220"},
            {"sno": 2, "chassisNumber": "MD9STALEFB", "model": "Turbo Max",
             "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb",
             "oemBilledVariant": "Maxx (DV220)", "oemBilledBodyType": "DV220"},
            {"sno": 3, "chassisNumber": "MD9STALEPV", "model": "Turbo Max",
             "variant": "Maxx (DV220)", "oemBilledVariant": "Maxx (DV220)",
             "oemBilledBodyType": "DV220"},
        ],
    }
    sold = [
        {"chassis": "MD9STALEDV", "model": "Turbo Max", "variant": "Maxx (DV220)",
         "oemSkuKey": "turbo.maxx.dv220"},
        {"chassis": "MD9STALEFB", "model": "Turbo Max", "variant": "Maxx (FB)",
         "oemSkuKey": "turbo.maxx.fb"},
        {"chassis": "MD9STALEPV", "model": "Turbo Max", "variant": "Maxx (PV)",
         "oemSkuKey": "turbo.maxx.pv"},
    ]
    units = oem_sync.fill_pack_unit_skus(lead, sold)
    by = {u["chassisNumber"]: u for u in units}
    assert by["MD9STALEDV"]["variant"] == "Maxx (DV220)"
    assert by["MD9STALEDV"]["oemBilledVariant"] == "Maxx (DV220)"
    assert by["MD9STALEDV"]["oemBilledBodyType"] == "DV220"
    assert by["MD9STALEFB"]["variant"] == "Maxx (FB)"
    assert by["MD9STALEFB"]["oemBilledVariant"] == "Maxx (FB)"
    assert by["MD9STALEFB"]["oemBilledBodyType"] == "FB"
    assert by["MD9STALEPV"]["variant"] == "Maxx (PV)"
    assert by["MD9STALEPV"]["oemBilledVariant"] == "Maxx (PV)"
    assert by["MD9STALEPV"]["oemBilledBodyType"] == "PV"
    again = oem_sync.fill_pack_unit_skus({**lead, "units": units}, sold)
    assert again == units
    header = oem_sync.fill_lead_skus(lead, sold)
    assert header.get("oemBilledVariant", "Maxx (DV220)") == "Maxx (DV220)"
    assert header.get("variant", "Maxx (DV220)") == "Maxx (DV220)"


def test_confirmed_dealer_body_survives_the_oem_invoice():
    """FB on the OEM invoice does not replace a DV the dealer already confirmed.

    An unconfirmed sibling still takes its own invoice body. The invoice is
    kept as the OEM billed label, and the confirmed price is not rewritten.
    """
    lead = {
        "leadId": "LD-DEALER-DV",
        "interestedModel": "Turbo Max", "variant": "Maxx (DV220)",
        "oemSkuConfirmed": True, "chassisNumber": "MD9DEALERDV",
        "sameOrderMultiUnit": True, "exShowroom": 790000,
        "units": [
            {"sno": 1, "chassisNumber": "MD9DEALERDV", "model": "Turbo Max",
             "variant": "Maxx (DV220)", "bodyType": "DV220",
             "oemSkuConfirmed": True, "exShowroom": 790000},
            {"sno": 2, "chassisNumber": "MD9OPENFB", "model": "Turbo Max",
             "variant": "Maxx (DV220)", "exShowroom": 809999},
        ],
    }
    sold = [
        {"chassis": "MD9DEALERDV", "model": "Turbo Max", "variant": "Maxx (FB)",
         "oemSkuKey": "turbo.maxx.fb"},
        {"chassis": "MD9OPENFB", "model": "Turbo Max", "variant": "Maxx (FB)",
         "oemSkuKey": "turbo.maxx.fb"},
    ]
    units = oem_sync.fill_pack_unit_skus(lead, sold)
    by = {u["chassisNumber"]: u for u in units}
    assert by["MD9DEALERDV"]["variant"] == "Maxx (DV220)"
    assert by["MD9DEALERDV"]["bodyType"] == "DV220"
    assert by["MD9DEALERDV"]["exShowroom"] == 790000
    assert by["MD9DEALERDV"]["oemSkuConfirmed"] is True
    assert by["MD9DEALERDV"]["oemBilledVariant"] == "Maxx (FB)"
    assert by["MD9OPENFB"]["variant"] == "Maxx (FB)"
    header = oem_sync.fill_lead_skus(lead, sold)
    assert header.get("variant", "Maxx (DV220)") == "Maxx (DV220)"
    assert header.get("interestedModel", "Turbo Max") == "Turbo Max"
    assert header.get("oemBilledVariant") == "Maxx (FB)"
    assert header.get("oemBodyMismatch") is not True
    fields = oem_sync.sold_body_fields(sold[0])
    adopted = oem_sync.sold_body_adopt_patch(lead, sold[0], adopt=True)
    assert "variant" not in adopted
    assert adopted.get("oemBilledVariant") == "Maxx (FB)"
    assert adopted.get("oemBodyMismatch") is False
    rewritten = oem_sync.apply_sold_body_to_units(lead["units"], sold[0], fields, adopt=True)
    assert rewritten[0]["variant"] == "Maxx (DV220)"
    assert rewritten[0]["oemBilledVariant"] == "Maxx (FB)"


@pytest.mark.asyncio
async def test_sync_replaces_a_stale_header_label_and_leaves_a_blank_one(client):
    """OEM sync loads a projected header. The billed-body label must be in that
    projection, or a stored DV label on an already-correct FB file is invisible
    and never replaced. A header with no label stays blank.
    """
    await server.db.leads.delete_many({"leadId": {"$in": ["LD-HDR-STALE", "LD-HDR-BLANK"]}})
    await server.db.oem_sold.delete_many({"chassis": {"$in": ["MD9HDRSTALE", "MD9HDRBLANK"]}})
    await server.db.leads.insert_many([
        {
            "leadId": "LD-HDR-STALE", "customerName": "Header Stale",
            "mobile": "9811100881", "interestedModel": "Turbo Max",
            "variant": "Maxx (FB)", "chassisNumber": "MD9HDRSTALE",
            "accountStatus": "Active", "currentStatus": "Booked",
            "oemBilledModel": "Turbo Max", "oemBilledVariant": "Maxx (DV220)",
            "oemBilledBodyType": "DV220",
        },
        {
            "leadId": "LD-HDR-BLANK", "customerName": "Header Blank",
            "mobile": "9811100882", "interestedModel": "Turbo Max",
            "variant": "Maxx (FB)", "chassisNumber": "MD9HDRBLANK",
            "accountStatus": "Active", "currentStatus": "Booked",
        },
    ])
    await server.db.oem_sold.insert_many([
        {"chassis": "MD9HDRSTALE", "mobile": "9811100881", "model": "Turbo Max",
         "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb", "coulsonStatus": "SOLD"},
        {"chassis": "MD9HDRBLANK", "mobile": "9811100882", "model": "Turbo Max",
         "variant": "Maxx (FB)", "oemSkuKey": "turbo.maxx.fb", "coulsonStatus": "SOLD"},
    ])
    first = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    stale = await server.db.leads.find_one({"leadId": "LD-HDR-STALE"})
    blank = await server.db.leads.find_one({"leadId": "LD-HDR-BLANK"})
    assert stale["variant"] == "Maxx (FB)"
    assert stale["oemBilledVariant"] == "Maxx (FB)"
    assert stale["oemBilledBodyType"] == "FB"
    assert blank["variant"] == "Maxx (FB)"
    assert not str(blank.get("oemBilledVariant") or "").strip()
    assert not str(blank.get("oemBilledBodyType") or "").strip()
    assert any(row.get("leadId") == "LD-HDR-STALE" for row in first["filled"])
    second = await oem_sync.apply_sold_vehicle_ids_to_leads(server.db)
    assert not any(row.get("leadId") == "LD-HDR-STALE" for row in second["filled"])
    again = await server.db.leads.find_one({"leadId": "LD-HDR-STALE"})
    assert again["oemBilledVariant"] == "Maxx (FB)"
    assert again["oemBilledBodyType"] == "FB"


@pytest.mark.asyncio
async def test_delivery_adopts_billed_dv_body(client):
    mobile = "9811100223"
    chassis = "MD9BODYDELIV0001"
    await _booked_cleared_lead("LD-BODY-DELIV", mobile, "Deliver DV")
    await server.db.leads.update_one({"leadId": "LD-BODY-DELIV"}, {"$set": {
        "interestedModel": "Turbo Max", "variant": "Maxx (FB)", "exShowroom": 760000,
    }})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "CINV-DV-3",
        "model": "Turbo Max", "variant": "Maxx (DV220)", "bodyType": "DV220",
        "oemSkuKey": "turbo.maxx.dv220", "coulsonStatus": "SOLD",
    })
    preview = (await client.get("/api/leads/LD-BODY-DELIV/oem-sold")).json()
    assert preview["bodyDiffers"] is True
    assert preview["willAdoptBody"] is True
    r = await client.put("/api/leads/LD-BODY-DELIV/delivery", json=_delivery_yes())
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": "LD-BODY-DELIV"})
    assert server._is_delivered(lead) is True
    assert lead["chassisNumber"] == chassis
    assert lead["variant"] == "Maxx (DV220)"
    assert lead["originalVariant"] == "Maxx (FB)"


@pytest.mark.asyncio
async def test_save_delivery_uses_stored_sold_and_does_not_walk_the_book(client, monkeypatch):
    """The phone toast "Delivery update failed" was the 25s timeout.

    Save used to pull every Coulson Sold row, then stamp chassis onto every
    lead, before it answered. Owner, Sales GM, Showroom Admin and Team Leader
    all use this one request. The chassis already on screen is enough.
    """
    called = {"refresh": 0, "stamp": 0}

    async def _refresh(*_a, **_k):
        called["refresh"] += 1
        raise AssertionError("Save Delivery must not pull the Sold book")

    async def _stamp():
        called["stamp"] += 1
        raise AssertionError("Save Delivery must not walk every lead")

    monkeypatch.setattr(oem_sync, "refresh_sold_inventory", _refresh)
    monkeypatch.setattr(server, "_apply_sold_vehicle_ids", _stamp)
    mobile = "9811100551"
    chassis = "MD9ESAAD26K217030"
    await _booked_cleared_lead("LD-DEL-FAST", mobile, "Mohan Lal Yadav")
    await server.db.leads.update_one({"leadId": "LD-DEL-FAST"}, {"$set": {
        "interestedModel": "Storm", "variant": "Storm EV",
    }})
    await server.db.oem_sold.delete_many({"chassis": chassis})
    await server.db.oem_sold.insert_one({
        "chassis": chassis, "mobile": mobile, "invoiceNumber": "AF-122-I26270272",
        "numberPlate": "RJ14GV5545", "model": "Storm", "variant": "Storm EV",
        "coulsonStatus": "SOLD",
    })
    r = await client.put("/api/leads/LD-DEL-FAST/delivery", json=_delivery_yes(
        insurerName="united", deliveryDate="2026-11-05"))
    assert r.status_code == 200, r.text
    lead = await server.db.leads.find_one({"leadId": "LD-DEL-FAST"})
    assert server._is_delivered(lead) is True
    assert lead["chassisNumber"] == chassis
    assert lead["invoiceNumber"] == "AF-122-I26270272"
    assert called == {"refresh": 0, "stamp": 0}
