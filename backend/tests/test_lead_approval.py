"""Discounted exec/TL deals wait for GM / Owner. Exact / extra-margin create live."""
import io
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "lead_approval_tests")
os.environ.setdefault("JWT_SECRET", "lead-approval-secret-32ch!!")
os.environ.setdefault("OWNER_PASSWORD", "euler@123")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import server  # noqa: E402
import web_push  # noqa: E402

GM_EMAIL = "salesgm@euler.com"
PW = "euler@123"
MOBILE = 9611100000


def next_mobile():
    global MOBILE
    MOBILE += 1
    return str(MOBILE)


@pytest_asyncio.fixture
async def client():
    await server.startup()
    await server.db.leads.delete_many({})
    await server.db.lead_requests.delete_many({})
    await server.db.activities.delete_many({})
    await server.db.claims.delete_many({})
    await server.db[server.lead_docs.COLLECTION].delete_many({})
    await server.db.push_subscriptions.delete_many({})
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": "owner@euler.com", "password": PW})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


async def _as(email):
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={"email": email, "password": PW})
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


@pytest_asyncio.fixture
async def exec_client(client):
    async for c in _as("executive@euler.com"):
        yield c


@pytest_asyncio.fixture
async def gm_client(client):
    async for c in _as(GM_EMAIL):
        yield c


async def matching_deal_budget(model="Turbo Max", variant="Maxx (PV)"):
    deal = await server._deal_format_for(model, variant, 0)
    total = server.ce.round2(server.ce.num(deal.get("priceTotal")))
    if total > 0:
        return total
    await server.db.price_master.insert_one({
        "priceId": "PM-GM-MATCH", "model": model, "variant": variant,
        "exShowroom": 785000, "rto": 5500, "insurance": 19000, "status": "active",
    })
    deal = await server._deal_format_for(model, variant, 0)
    return server.ce.round2(server.ce.num(deal.get("priceTotal")))


async def seed_pending(payload, user=None):
    """Keep the Approvals pipeline testable now that POST /leads creates live."""
    body = server.LeadIn(**payload)
    dumped = body.model_dump()
    another = bool(dumped.pop("anotherVehicle", False))
    dumped.pop("sameOrderMultiUnit", None)
    dumped.pop("units", None)
    scheme_pass_on = server._parse_scheme_pass_on(dumped.pop("schemePassOn", None))
    deal_amount = server.ce.round2(server.ce.num(body.budget))
    deal_format = await server._deal_format_for(
        dumped.get("interestedModel"), dumped.get("variant"), deal_amount,
        dumped.get("createdDate"), scheme_pass_on)
    dumped["customerType"] = server.lead_docs.normalize_customer_type(dumped.get("customerType"))
    actor = user or {
        "email": "executive@euler.com", "name": "Executive", "role": "executive",
    }
    return await server._create_pending_lead_request(
        body, actor, deal_format=deal_format, deal_amount=deal_amount,
        scheme_pass_on=scheme_pass_on, payload=dumped, another=another)


def _enquiry(name="Wait Approve", **over):
    body = {
        "customerName": name,
        "mobile": next_mobile(),
        "interestedModel": "Turbo Max",
        "variant": "Maxx (PV)",
        "executive": "Executive",
        "budget": 185000,
        "leadSource": "Walk-in",
    }
    body.update(over)
    return body


PNG = b"\x89PNG\r\n\x1a\n" + b"kyc-scan" * 8


async def attach_kyc(client, request_id, extra=()):
    for kind in ("kyc_aadhaar_front", "kyc_aadhaar_back", "kyc_pan", "deal_sheet", *extra):
        r = await client.post(
            f"/api/lead-requests/{request_id}/documents",
            files={"file": ("scan.png", io.BytesIO(PNG), "image/png")},
            data={"kind": kind},
        )
        assert r.status_code == 200, r.text


@pytest.mark.asyncio
async def test_executive_without_mobile_is_rejected(exec_client):
    r = await exec_client.post("/api/leads", json=_enquiry(mobile=""))
    assert r.status_code == 422, r.text
    assert "mobile" in r.text.lower()
    assert await server.db.lead_requests.count_documents({}) == 0
    short = await exec_client.post("/api/leads", json=_enquiry(mobile="98765"))
    assert short.status_code == 422, short.text


@pytest.mark.asyncio
async def test_executive_without_deal_amount_creates_live_enquiry(exec_client):
    r = await exec_client.post("/api/leads", json=_enquiry("Zero Budget", budget=0))
    assert r.status_code == 200, r.text
    assert r.json().get("leadId")
    assert not r.json().get("pending")
    assert await server.db.leads.count_documents({"customerName": "Zero Budget"}) == 1
    assert await server.db.lead_requests.count_documents({}) == 0


@pytest.mark.asyncio
async def test_executive_exact_deal_creates_live(exec_client):
    budget = await matching_deal_budget("Storm Exact Live", "No Disc LR")
    r = await exec_client.post("/api/leads", json=_enquiry(
        "Exact Live", budget=budget,
        interestedModel="Storm Exact Live", variant="No Disc LR"))
    assert r.status_code == 200, r.text
    assert r.json().get("leadId")
    assert not r.json().get("pending")
    assert await server.db.leads.count_documents({"customerName": "Exact Live"}) == 1
    assert await server.db.lead_requests.count_documents(
        {"payload.customerName": "Exact Live"}) == 0


@pytest.mark.asyncio
async def test_executive_discount_create_is_pending_not_live(exec_client, client):
    payload = _enquiry("Pending Cust")
    r = await exec_client.post("/api/leads", json=payload)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body.get("pending") is True
    assert body.get("requestId")
    assert not body.get("leadId")
    leads = (await client.get("/api/leads")).json()
    assert not any(l.get("customerName") == "Pending Cust" for l in leads)
    waiting = (await exec_client.get("/api/lead-requests", params={"status": "pending"})).json()
    assert any(x["requestId"] == body["requestId"] for x in waiting)
    summary = (await client.get("/api/lead-requests/summary")).json()
    assert summary["pending"] >= 1
    assert summary["canApprove"] is True


@pytest.mark.asyncio
async def test_owner_approve_creates_the_live_lead(exec_client, client):
    seeded = await seed_pending(_enquiry("Approved Cust"))
    rid = seeded["requestId"]
    await attach_kyc(exec_client, rid)
    ap = await client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 200, ap.text
    lid = ap.json()["leadId"]
    assert lid.startswith("LD26")
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["customerName"] == "Approved Cust"
    assert server.ce.num(lead.get("budget")) == 185000
    assert lead.get("bookingDealApprovedAt")
    assert server.ce.num(lead.get("bookingDealCxDemand")) == 185000
    listed = (await exec_client.get("/api/leads", params={"followup": True})).json()
    assert any(l["leadId"] == lid for l in listed)
    assert not any(l["leadId"] == lid for l in (await exec_client.get("/api/leads")).json())
    again = await client.post(f"/api/lead-requests/{rid}/approve")
    assert again.status_code == 200
    assert again.json().get("already") is True
    assert again.json()["leadId"] == lid
    act = await server.db.activities.find_one({"leadId": lid})
    assert "approval" in (act.get("discussion") or "").lower()


@pytest.mark.asyncio
async def test_approve_without_deal_sheet_is_rejected(exec_client, client):
    seeded = await seed_pending(_enquiry("No Deal Sheet"))
    rid = seeded["requestId"]
    for kind in ("kyc_aadhaar_front", "kyc_aadhaar_back", "kyc_pan"):
        up = await exec_client.post(
            f"/api/lead-requests/{rid}/documents",
            files={"file": ("scan.png", io.BytesIO(PNG), "image/png")},
            data={"kind": kind},
        )
        assert up.status_code == 200, up.text
    listed = (await client.get("/api/lead-requests", params={"status": "pending"})).json()
    row = next(x for x in listed if x["requestId"] == rid)
    assert row["dealSheetMissing"] is True
    ap = await client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 422, ap.text
    assert "deal sheet" in ap.json()["detail"].lower()
    assert await server.db.leads.count_documents({"customerName": "No Deal Sheet"}) == 0
    req = await server.db.lead_requests.find_one({"requestId": rid})
    assert req["status"] == "pending"


@pytest.mark.asyncio
async def test_sales_gm_can_approve(exec_client, gm_client, client):
    """Exact deals create live. GM can still approve a request already in queue."""
    budget = await matching_deal_budget("Storm Gm Queue", "Exact LR")
    rid = "LR26GMEXACT"
    payload = _enquiry("GM Approves", budget=budget,
                       interestedModel="Storm Gm Queue", variant="Exact LR")
    await server.db.lead_requests.insert_one({
        "requestId": rid,
        "status": "pending",
        "payload": payload,
        "dealAmount": budget,
        "dealFormat": await server._deal_format_for(
            "Storm Gm Queue", "Exact LR", budget),
        "createdAt": "2026-09-09T00:00:00+00:00",
        "submittedBy": "executive@euler.com",
        "submittedByName": "Executive",
    })
    await attach_kyc(exec_client, rid)
    ap = await gm_client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 200, ap.text
    lid = ap.json()["leadId"]
    assert await server.db.leads.find_one({"leadId": lid})


@pytest.mark.asyncio
async def test_reject_creates_no_lead(exec_client, client):
    seeded = await seed_pending(_enquiry("Rejected Cust"))
    rid = seeded["requestId"]
    rej = await client.post(f"/api/lead-requests/{rid}/reject", json={"reason": "price too low"})
    assert rej.status_code == 200, rej.text
    assert await server.db.leads.count_documents({"customerName": "Rejected Cust"}) == 0
    listed = (await client.get("/api/lead-requests", params={"status": "rejected"})).json()
    row = next(x for x in listed if x["requestId"] == rid)
    assert row["rejectReason"] == "price too low"
    assert (await client.post(f"/api/lead-requests/{rid}/approve")).status_code == 409


@pytest.mark.asyncio
async def test_executive_cannot_approve_or_reject(exec_client, client):
    seeded = await seed_pending(_enquiry("No Self Approve"))
    rid = seeded["requestId"]
    assert (await exec_client.post(f"/api/lead-requests/{rid}/approve")).status_code == 403
    assert (await exec_client.post(f"/api/lead-requests/{rid}/reject")).status_code == 403
    assert await server.db.leads.count_documents({"customerName": "No Self Approve"}) == 0


@pytest.mark.asyncio
async def test_duplicate_pending_mobile_is_blocked(exec_client):
    mobile = next_mobile()
    first = await exec_client.post("/api/leads", json=_enquiry("First", mobile=mobile))
    assert first.status_code == 200, first.text
    second = await exec_client.post("/api/leads", json=_enquiry("Second", mobile=mobile))
    assert second.status_code == 409, second.text


@pytest.mark.asyncio
async def test_rejected_request_frees_mobile_for_recreate(exec_client, client):
    """Owner reject means that enquiry is out of the CRM — same mobile is a new create."""
    mobile = next_mobile()
    first = await exec_client.post("/api/leads", json=_enquiry("Rejected Then Back", mobile=mobile))
    assert first.status_code == 200, first.text
    assert first.json().get("pending") is True
    rid = first.json()["requestId"]
    rej = await client.post(f"/api/lead-requests/{rid}/reject", json={"reason": "not this deal"})
    assert rej.status_code == 200, rej.text
    matches = await exec_client.get("/api/leads/mobile-matches", params={"mobile": mobile})
    assert matches.status_code == 200, matches.text
    assert matches.json()["pending"] == []
    assert matches.json()["existing"] == []
    again = await exec_client.post("/api/leads", json=_enquiry("Rejected Then Back", mobile=mobile))
    assert again.status_code == 200, again.text
    assert again.json().get("pending") is True
    assert again.json()["requestId"] != rid
    assert await server.db.leads.count_documents({"mobile": mobile}) == 0


@pytest.mark.asyncio
async def test_owner_and_gm_still_create_live_leads(client, gm_client):
    owner = await client.post("/api/leads", json=_enquiry("Owner Direct", executive="Amit"))
    assert owner.status_code == 200, owner.text
    assert owner.json()["leadId"].startswith("LD26")
    gm = await gm_client.post("/api/leads", json=_enquiry("GM Direct", executive="Sales GM"))
    assert gm.status_code == 200, gm.text
    assert gm.json()["leadId"].startswith("LD26")
    assert await server.db.lead_requests.count_documents({"payload.customerName": "Owner Direct"}) == 0


@pytest.mark.asyncio
async def test_approve_duplicate_live_mobile_stays_pending(exec_client, client):
    mobile = next_mobile()
    live = await client.post("/api/leads", json=_enquiry("Already Live", mobile=mobile, executive="Amit"))
    assert live.status_code == 200
    pending = await exec_client.post("/api/leads", json=_enquiry("Clash", mobile=mobile))
    # live mobile is already taken at submit
    assert pending.status_code == 409, pending.text


@pytest.mark.asyncio
async def test_push_vapid_and_subscribe_are_approver_only(client, exec_client, gm_client):
    vapid = await client.get("/api/push/vapid-public")
    assert vapid.status_code == 200, vapid.text
    assert vapid.json().get("publicKey")
    sub = {
        "endpoint": "https://push.example/owner",
        "keys": {"p256dh": "abc", "auth": "def"},
    }
    assert (await client.post("/api/push/subscribe", json=sub)).status_code == 200
    assert (await gm_client.post("/api/push/subscribe", json={
        "endpoint": "https://push.example/gm", "keys": {"p256dh": "g", "auth": "h"},
    })).status_code == 200
    assert (await exec_client.post("/api/push/subscribe", json=sub)).status_code == 403
    sent = await web_push.notify_lead_approvers(
        server.db, title="t", body="b", url="/approvals")
    # Fake endpoints fail send; notify must swallow that.
    assert sent >= 0


@pytest.mark.asyncio
async def test_notify_never_breaks_submit(exec_client, monkeypatch):
    async def boom(*_a, **_k):
        raise RuntimeError("push down")

    monkeypatch.setattr(server.web_push, "notify_lead_approvers", boom)
    r = await exec_client.post("/api/leads", json=_enquiry("Push Fail"))
    assert r.status_code == 200, r.text
    assert r.json().get("pending") is True
    assert r.json().get("requestId")
    assert await server.db.leads.count_documents({"customerName": "Push Fail"}) == 0


@pytest.mark.asyncio
async def test_approval_oem_extra_support_lands_on_scheme(exec_client, client):
    seeded = await seed_pending(_enquiry(
        "Extra Cust", oemExtraSupportReceived=7000,
        interestedModel="No Price Van", variant="X"))
    rid = seeded["requestId"]
    waiting = (await exec_client.get("/api/lead-requests", params={"status": "pending"})).json()
    row = next(x for x in waiting if x["requestId"] == rid)
    assert row["oemExtraSupportReceived"] == 7000

    upd = await exec_client.put(f"/api/lead-requests/{rid}", json={
        "budget": 185000, "interestedModel": "No Price Van", "variant": "X",
        "oemExtraSupportReceived": 8500,
    })
    assert upd.status_code == 200, upd.text
    assert upd.json()["oemExtraSupportReceived"] == 8500

    await attach_kyc(exec_client, rid, extra=("oem_extra_support",))
    waiting = (await client.get("/api/lead-requests", params={"status": "pending"})).json()
    row = next(x for x in waiting if x["requestId"] == rid)
    assert row["oemExtraProofMissing"] is False
    ap = await client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 200, ap.text
    lid = ap.json()["leadId"]
    lead = await server.db.leads.find_one({"leadId": lid})
    assert lead["oemExtraSupportReceived"] == 8500
    assert server.ce.num(lead.get("oemExtraSupportPassed")) == 0
    got = (await client.get(f"/api/leads/{lid}")).json()
    assert got["oemExtraSupportReceived"] == 8500


@pytest.mark.asyncio
async def test_gm_approve_copies_lead_oem_extra_onto_scheme(gm_client, client):
    live = await client.post("/api/leads", json=_enquiry(
        "Already Extra", executive="Amit", oemExtraSupportReceived=5000))
    assert live.status_code == 200, live.text
    lid = live.json()["leadId"]
    lead = await server.db.leads.find_one({"leadId": lid})
    assert server.ce.num(lead.get("oemExtraSupportReceived")) == 5000

    rid = "LR26OEMX1"
    budget = await matching_deal_budget()
    await server.db.lead_requests.insert_one({
        "requestId": rid,
        "status": "pending",
        "askedForApproval": True,
        "existingLeadId": lid,
        "payload": {
            "customerName": "Already Extra",
            "mobile": lead["mobile"],
            "interestedModel": "Turbo Max",
            "variant": "Maxx (PV)",
            "executive": "Amit",
            "budget": budget,
        },
        "dealAmount": budget,
        "createdAt": "2026-09-09T00:00:00+00:00",
        "submittedBy": "executive@euler.com",
        "submittedByName": "Executive",
    })
    listed = (await client.get("/api/lead-requests", params={"status": "pending"})).json()
    row = next(x for x in listed if x["requestId"] == rid)
    assert row["oemExtraSupportReceived"] == 5000
    opened = await client.get(f"/api/lead-requests/{rid}")
    assert opened.json()["oemExtraSupportReceived"] == 5000

    await attach_kyc(client, rid, extra=("oem_extra_support",))
    ap = await gm_client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 200, ap.text
    assert ap.json()["leadId"] == lid
    after = await server.db.leads.find_one({"leadId": lid})
    assert after["oemExtraSupportReceived"] == 5000


@pytest.mark.asyncio
async def test_approval_autofills_oem_extra_from_existing_claim(client):
    live = await client.post("/api/leads", json=_enquiry("Claim Extra", executive="Amit"))
    assert live.status_code == 200, live.text
    lid = live.json()["leadId"]
    await server.db.claims.insert_one({
        "claimId": f"CLM-{lid}-oemExtraSupport",
        "leadId": lid,
        "componentKey": "oemExtraSupport",
        "component": "OEM Extra Support",
        "claimAmount": 4000,
        "eligibleClaim": 4000,
        "claimStatus": "Pending",
    })
    rid = "LR26OEMX2"
    await server.db.lead_requests.insert_one({
        "requestId": rid,
        "status": "pending",
        "askedForApproval": True,
        "existingLeadId": lid,
        "payload": {
            "customerName": "Claim Extra",
            "mobile": (await server.db.leads.find_one({"leadId": lid}))["mobile"],
            "interestedModel": "Turbo Max",
            "variant": "Maxx (PV)",
            "executive": "Amit",
            "budget": 185000,
        },
        "dealAmount": 185000,
        "createdAt": "2026-09-09T00:00:00+00:00",
        "submittedBy": "executive@euler.com",
        "submittedByName": "Executive",
    })
    listed = (await client.get("/api/lead-requests", params={"status": "pending"})).json()
    row = next(x for x in listed if x["requestId"] == rid)
    assert row["oemExtraSupportReceived"] == 4000

    await attach_kyc(client, rid, extra=("oem_extra_support",))
    ap = await client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 200, ap.text
    after = await server.db.leads.find_one({"leadId": lid})
    assert after["oemExtraSupportReceived"] == 4000


@pytest.mark.asyncio
async def test_approval_oem_extra_without_proof_is_allowed(exec_client, client):
    """OEM Extra Support proof waits until Mark Delivered — Approve still goes through."""
    seeded = await seed_pending(_enquiry(
        "No Proof Extra", oemExtraSupportReceived=6000))
    rid = seeded["requestId"]
    await attach_kyc(exec_client, rid)
    listed = (await client.get("/api/lead-requests", params={"status": "pending"})).json()
    row = next(x for x in listed if x["requestId"] == rid)
    assert row["oemExtraProofMissing"] is True
    ap = await client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 200, ap.text
    lid = ap.json()["leadId"]
    live = await server.db.leads.find_one({"leadId": lid})
    assert live["customerName"] == "No Proof Extra"
    assert server.ce.num(live.get("oemExtraSupportReceived")) == 6000
    req = await server.db.lead_requests.find_one({"requestId": rid})
    assert req["status"] == "approved"


@pytest.mark.asyncio
async def test_approved_create_books_without_second_approval(exec_client, client):
    """Request a lead → Approve → Convert to Booking must Confirm Booking, not re-queue."""
    payload = _enquiry("Once Approve", budget=185000)
    r = await exec_client.post("/api/leads", json=payload)
    assert r.status_code == 200, r.text
    assert r.json().get("pending") is True
    rid = r.json()["requestId"]
    await attach_kyc(exec_client, rid)
    ap = await client.post(f"/api/lead-requests/{rid}/approve")
    assert ap.status_code == 200, ap.text
    lid = ap.json()["leadId"]
    live = await server.db.leads.find_one({"leadId": lid})
    assert live.get("bookingDealApprovedAt")
    assert server.ce.num(live.get("bookingDealCxDemand")) == 185000
    docs = await server.db[server.lead_docs.COLLECTION].count_documents({"leadId": lid})
    assert docs >= 4
    booked = await exec_client.post(
        f"/api/leads/{lid}/convert-booking",
        json={
            "bookingAmount": 0, "executive": "Executive", "bookingDate": "2026-10-10",
            "budget": 185000,
        })
    assert booked.status_code == 200, booked.text
    assert booked.json().get("bookingId")
    assert await server.db.lead_requests.count_documents({
        "existingLeadId": lid, "requestKind": "booking_deal",
    }) == 0
    after = await server.db.leads.find_one({"leadId": lid})
    assert after["currentStatus"] == "Booked"
