"""Login device sessions — multi-device inventory and hard cut on delete / reset."""
import os
import sys

import pytest
import pytest_asyncio

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
os.environ.setdefault("MONGO_URL", "mongodb://localhost:27017")
os.environ.setdefault("DB_NAME", "login_devices_v1")
os.environ.setdefault("JWT_SECRET", "login-devices-secret-32chars!!")
os.environ.setdefault("OWNER_PASSWORD", "euler@123")

import motor.motor_asyncio  # noqa: E402
from mongomock_motor import AsyncMongoMockClient  # noqa: E402

motor.motor_asyncio.AsyncIOMotorClient = AsyncMongoMockClient

import httpx  # noqa: E402
import auth as authmod  # noqa: E402
import server  # noqa: E402


@pytest_asyncio.fixture
async def client():
    await server.startup()
    transport = httpx.ASGITransport(app=server.app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        r = await c.post("/api/auth/login", json={
            "email": "owner@euler.com", "password": "euler@123",
            "device": {"label": "Owner desktop", "userAgent": "pytest"},
        })
        assert r.status_code == 200, r.text
        c.headers.update({"Authorization": f"Bearer {r.json()['token']}"})
        yield c


@pytest.mark.asyncio
async def test_login_creates_session_and_owner_sees_multi_device(client):
    await server.db[authmod.SESSIONS].delete_many({"loginId": "device.exec"})
    created = await client.post("/api/auth/users", json={
        "name": "Device Exec", "loginId": "device.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]

    a = await client.post("/api/auth/login", json={
        "email": "device.exec", "password": "desk#441",
        "device": {"label": "Chrome on Android", "platform": "Linux armv8l",
                  "userAgent": "Mozilla/5.0 Android Chrome/120"},
    })
    assert a.status_code == 200, a.text
    token_a = a.json()["token"]
    sid_a = a.json()["sessionId"]
    assert sid_a

    b = await client.post("/api/auth/login", json={
        "email": "device.exec", "password": "desk#441",
        "device": {"label": "Safari on iPhone", "platform": "iPhone",
                  "userAgent": "Mozilla/5.0 iPhone Safari/605"},
    })
    assert b.status_code == 200, b.text
    sid_b = b.json()["sessionId"]
    assert sid_b != sid_a

    mine = await client.get(
        "/api/auth/sessions", headers={"Authorization": f"Bearer {token_a}"})
    assert mine.status_code == 200, mine.text
    body = mine.json()
    assert body["count"] == 2
    assert body["multiDevice"] is True
    assert {s["sessionId"] for s in body["sessions"]} == {sid_a, sid_b}

    inventory = await client.get("/api/auth/sessions/all")
    assert inventory.status_code == 200, inventory.text
    body = inventory.json()
    accounts = body["accounts"]
    # Every Settings login is listed — including people who have never signed in.
    assert body["userCount"] >= 2
    assert body["accountCount"] >= body["userCount"]
    assert "onlineCount" in body
    assert body.get("polledAt")
    row = next(a for a in accounts if a["userId"] == uid)
    assert row["signedIn"] is True
    assert row["online"] is True
    assert row["presence"] in ("online", "signed_in")
    assert row["multiDevice"] is True
    assert row["sessionCount"] == 2
    assert row.get("lastLoginAt")
    assert row.get("lastLoginLabel")
    labels = {s["label"] for s in row["sessions"]}
    assert "Chrome on Android" in labels
    assert "Safari on iPhone" in labels
    # A login with no live session still appears as offline.
    offline = await client.post("/api/auth/users", json={
        "name": "Offline Exec", "loginId": "offline.exec", "password": "desk#441",
        "role": "executive",
    })
    assert offline.status_code == 200, offline.text
    offline_id = offline.json()["userId"]
    again = await client.get("/api/auth/sessions/all")
    offline_row = next(a for a in again.json()["accounts"] if a["userId"] == offline_id)
    assert offline_row["signedIn"] is False
    assert offline_row["sessionCount"] == 0
    assert offline_row["sessions"] == []
    assert offline_row["presence"] == "offline"


@pytest.mark.asyncio
async def test_owner_can_kick_one_device_without_killing_the_other(client):
    created = await client.post("/api/auth/users", json={
        "name": "Kick Exec", "loginId": "kick.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    a = await client.post("/api/auth/login", json={
        "email": "kick.exec", "password": "desk#441",
        "device": {"label": "Phone A", "userAgent": "A"},
    })
    b = await client.post("/api/auth/login", json={
        "email": "kick.exec", "password": "desk#441",
        "device": {"label": "Phone B", "userAgent": "B"},
    })
    token_a = a.json()["token"]
    token_b = b.json()["token"]
    sid_a = a.json()["sessionId"]

    kicked = await client.delete(f"/api/auth/sessions/{sid_a}")
    assert kicked.status_code == 200, kicked.text

    dead = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token_a}"})
    assert dead.status_code == 401, dead.text
    alive = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token_b}"})
    assert alive.status_code == 200, alive.text


@pytest.mark.asyncio
async def test_password_reset_kills_existing_tokens(client):
    created = await client.post("/api/auth/users", json={
        "name": "Reset Exec", "loginId": "reset.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]
    login = await client.post("/api/auth/login", json={
        "email": "reset.exec", "password": "desk#441",
        "device": {"label": "Old phone", "userAgent": "old"},
    })
    assert login.status_code == 200, login.text
    old = login.json()["token"]

    reset = await client.put(f"/api/auth/users/{uid}/password", json={"password": "fresh#991"})
    assert reset.status_code == 200, reset.text

    blocked = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {old}"})
    assert blocked.status_code == 401, blocked.text

    again = await client.post("/api/auth/login", json={
        "email": "reset.exec", "password": "fresh#991",
        "device": {"label": "New phone", "userAgent": "new"},
    })
    assert again.status_code == 200, again.text


@pytest.mark.asyncio
async def test_delete_user_purges_sessions(client):
    created = await client.post("/api/auth/users", json={
        "name": "Purge Exec", "loginId": "purge.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]
    login = await client.post("/api/auth/login", json={
        "email": "purge.exec", "password": "desk#441",
        "device": {"label": "Doomed", "userAgent": "x"},
    })
    assert login.status_code == 200, login.text
    token = login.json()["token"]

    gone = await client.delete(f"/api/auth/users/{uid}")
    assert gone.status_code == 200, gone.text
    assert await server.db[authmod.SESSIONS].count_documents({"userId": uid}) == 0

    blocked = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert blocked.status_code == 401, blocked.text


@pytest.mark.asyncio
async def test_inactive_staff_cannot_sign_in(client):
    created = await client.post("/api/auth/users", json={
        "name": "Inactive Person", "loginId": "inactive.person", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    staff = await client.post("/api/staff", json={
        "name": "Inactive Person", "mobile": "9811000001", "email": "",
        "role": "executive", "monthlyTarget": 0, "reports": [], "whatsappOptIn": False,
        "status": "Active", "remarks": "",
    })
    assert staff.status_code == 200, staff.text
    sid = staff.json()["staffId"]

    # Sign in once so a live session exists, then mark Inactive.
    live = await client.post("/api/auth/login", json={
        "email": "inactive.person", "password": "desk#441",
        "device": {"label": "Should die", "userAgent": "x"},
    })
    assert live.status_code == 200, live.text
    old = live.json()["token"]

    off = await client.put(f"/api/staff/{sid}", json={
        "name": "Inactive Person", "mobile": "9811000001", "email": "",
        "role": "executive", "monthlyTarget": 0, "reports": [], "whatsappOptIn": False,
        "status": "Inactive", "remarks": "",
    })
    assert off.status_code == 200, off.text
    assert off.json().get("loginSessionsEnded") is True

    dead = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {old}"})
    assert dead.status_code == 401, dead.text

    blocked = await client.post("/api/auth/login", json={
        "email": "inactive.person", "password": "desk#441"})
    assert blocked.status_code == 401, blocked.text


@pytest.mark.asyncio
async def test_terminate_ambiguous_login_names_is_409(client):
    await server.db.staff.delete_many({"name": "Twin Name"})
    await client.post("/api/staff", json={
        "name": "Showroom Twin Admin", "role": "TL", "status": "Active", "mobile": "9811100099"})
    await client.post("/api/auth/users", json={
        "name": "Twin Name", "loginId": "twin.one", "password": "desk#441", "role": "executive"})
    await client.post("/api/auth/users", json={
        "name": "Twin Name", "loginId": "twin.two", "password": "desk#441", "role": "executive"})
    staff = await client.post("/api/staff", json={
        "name": "Twin Name", "role": "executive", "status": "Active", "mobile": "9811100088"})
    assert staff.status_code == 200, staff.text
    r = await client.delete(f"/api/staff/{staff.json()['staffId']}")
    assert r.status_code == 409, r.text
    assert "Multiple logins" in r.text


@pytest.mark.asyncio
async def test_ended_session_stays_in_history(client):
    created = await client.post("/api/auth/users", json={
        "name": "History Exec", "loginId": "history.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]
    login = await client.post("/api/auth/login", json={
        "email": "history.exec", "password": "desk#441",
        "device": {"label": "Old phone", "userAgent": "OldPhone/1"},
    })
    assert login.status_code == 200, login.text
    sid = login.json()["sessionId"]
    token = login.json()["token"]

    kicked = await client.delete(f"/api/auth/sessions/{sid}")
    assert kicked.status_code == 200, kicked.text
    dead = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert dead.status_code == 401

    inventory = await client.get("/api/auth/sessions/all")
    row = next(a for a in inventory.json()["accounts"] if a["userId"] == uid)
    assert row["signedIn"] is False
    assert row["presence"] == "offline"
    assert row["lastLoginAt"]
    assert row["lastLoginLabel"] == "Old phone"
    assert any(s["sessionId"] == sid and s["presence"] == "signed_out" for s in row["history"])


@pytest.mark.asyncio
async def test_legacy_token_upgrades_to_visible_session(client):
    """Old JWTs without jti still work — /auth/me must register the device."""
    created = await client.post("/api/auth/users", json={
        "name": "Legacy Exec", "loginId": "legacy.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]
    row = await server.db.users.find_one({"userId": uid})
    # Mint a pre-session token the way production used to.
    import jwt
    from datetime import datetime, timezone, timedelta
    legacy = jwt.encode({
        "sub": uid,
        "email": row.get("email") or "",
        "role": row["role"],
        "name": row.get("name") or "",
        "exp": datetime.now(timezone.utc) + timedelta(days=1),
        "type": "access",
    }, authmod._secret(), algorithm="HS256")

    me = await client.get("/api/auth/me", headers={
        "Authorization": f"Bearer {legacy}",
        "User-Agent": "LegacyBrowser/99",
    })
    assert me.status_code == 200, me.text
    assert me.json().get("sessionUpgraded") is True
    assert me.json().get("token")
    assert me.json().get("sessionId")

    inventory = await client.get("/api/auth/sessions/all")
    account = next(a for a in inventory.json()["accounts"] if a["userId"] == uid)
    assert account["signedIn"] is True
    assert account["online"] is True
    assert account["presence"] == "online"
    assert account["sessionCount"] >= 1
    assert account.get("lastLoginAt")


@pytest.mark.asyncio
async def test_heartbeat_keeps_staff_phone_online(client):
    """Staff mobiles ping heartbeat — owner Login Devices must flip Online."""
    created = await client.post("/api/auth/users", json={
        "name": "Beat Exec", "loginId": "beat.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]
    login = await client.post("/api/auth/login", json={
        "email": "beat.exec", "password": "desk#441",
        "device": {"label": "Chrome on Android", "platform": "Linux armv8l",
                  "userAgent": "Mozilla/5.0 Android Chrome/120"},
    })
    assert login.status_code == 200, login.text
    token = login.json()["token"]
    sid = login.json()["sessionId"]

    beat = await client.post(
        "/api/auth/sessions/heartbeat",
        headers={"Authorization": f"Bearer {token}"},
        json={"label": "Chrome on Android", "platform": "Linux armv8l",
              "userAgent": "Mozilla/5.0 Android Chrome/120"},
    )
    assert beat.status_code == 200, beat.text
    assert beat.json()["presence"] == "online"
    assert beat.json()["sessionId"] == sid

    inventory = await client.get("/api/auth/sessions/all")
    row = next(a for a in inventory.json()["accounts"] if a["userId"] == uid)
    assert row["online"] is True
    assert row["presence"] == "online"
    assert row["sessions"][0]["label"] == "Chrome on Android"


@pytest.mark.asyncio
async def test_legacy_token_heartbeat_upgrades_and_shows_online(client):
    """Old staff phones without jti still become Online via heartbeat."""
    created = await client.post("/api/auth/users", json={
        "name": "Beat Legacy", "loginId": "beat.legacy", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]
    row = await server.db.users.find_one({"userId": uid})
    import jwt
    from datetime import datetime, timezone, timedelta
    legacy = jwt.encode({
        "sub": uid,
        "email": row.get("email") or "",
        "role": row["role"],
        "name": row.get("name") or "",
        "exp": datetime.now(timezone.utc) + timedelta(days=1),
        "type": "access",
    }, authmod._secret(), algorithm="HS256")

    beat = await client.post(
        "/api/auth/sessions/heartbeat",
        headers={"Authorization": f"Bearer {legacy}", "User-Agent": "Android Phone/1"},
        json={"label": "Chrome on Android", "userAgent": "Android Phone/1"},
    )
    assert beat.status_code == 200, beat.text
    assert beat.json().get("token")
    assert beat.json()["presence"] == "online"

    inventory = await client.get("/api/auth/sessions/all")
    account = next(a for a in inventory.json()["accounts"] if a["userId"] == uid)
    assert account["online"] is True
    assert account["signedIn"] is True
    assert any(s.get("label") == "Chrome on Android" for s in account["sessions"])


@pytest.mark.asyncio
async def test_crm_can_heartbeat(client):
    created = await client.post("/api/auth/users", json={
        "name": "CRM Desk", "loginId": "crm.beat", "password": "desk#441",
        "role": "crm",
    })
    assert created.status_code == 200, created.text
    login = await client.post("/api/auth/login", json={
        "email": "crm.beat", "password": "desk#441",
        "device": {"label": "CRM Phone", "userAgent": "CRMPhone/1"},
    })
    assert login.status_code == 200, login.text
    token = login.json()["token"]
    beat = await client.post(
        "/api/auth/sessions/heartbeat",
        headers={"Authorization": f"Bearer {token}"},
        json={"label": "CRM Phone", "userAgent": "CRMPhone/1"},
    )
    assert beat.status_code == 200, beat.text
    assert beat.json()["presence"] == "online"


@pytest.mark.asyncio
async def test_deleted_account_cannot_stay_signed_in(client):
    """Delete a Settings login — JWT dies, sessions gone, inventory Offline."""
    created = await client.post("/api/auth/users", json={
        "name": "Gone Exec", "loginId": "gone.exec", "password": "desk#441",
        "role": "executive",
    })
    assert created.status_code == 200, created.text
    uid = created.json()["userId"]
    login = await client.post("/api/auth/login", json={
        "email": "gone.exec", "password": "desk#441",
        "device": {"label": "Doomed phone", "userAgent": "Doomed/1"},
    })
    assert login.status_code == 200, login.text
    token = login.json()["token"]
    sid = login.json()["sessionId"]

    gone = await client.delete(f"/api/auth/users/{uid}")
    assert gone.status_code == 200, gone.text
    assert await server.db[authmod.SESSIONS].count_documents({"userId": uid}) == 0
    assert await server.db[authmod.SESSIONS].count_documents({"sessionId": sid}) == 0

    blocked = await client.get("/api/auth/me", headers={"Authorization": f"Bearer {token}"})
    assert blocked.status_code == 401, blocked.text

    relogin = await client.post("/api/auth/login", json={
        "email": "gone.exec", "password": "desk#441"})
    assert relogin.status_code == 401, relogin.text

    inventory = await client.get("/api/auth/sessions/all")
    assert inventory.status_code == 200, inventory.text
    body = inventory.json()
    # Tombstone appears Offline — never Online / Signed in.
    deleted = [a for a in body["accounts"] if a.get("deleted") and (
        a.get("loginId") == "gone.exec" or a.get("userId") == uid)]
    assert deleted, body["accounts"]
    assert all(a.get("signedIn") is False for a in deleted)
    assert all(a.get("online") is False for a in deleted)
    assert all(a.get("presence") == "offline" for a in deleted)
    assert all(a.get("sessions") == [] for a in deleted)
    assert body.get("deletedCount", 0) >= 1


@pytest.mark.asyncio
async def test_orphan_sessions_for_missing_users_are_purged(client):
    """Leftover device rows from old deletes must not show as still logged in."""
    await server.db[authmod.SESSIONS].insert_one({
        "sessionId": "orphan-sess-1",
        "userId": "user-deleted-long-ago",
        "name": "Ghost Exec",
        "loginId": "ghost.exec",
        "email": "",
        "role": "executive",
        "label": "Ghost phone",
        "platform": "",
        "userAgent": "Ghost/1",
        "ip": "9.9.9.9",
        "createdAt": "2026-01-01T00:00:00+00:00",
        "lastSeenAt": "2026-12-15T10:00:00+00:00",
        "revokedAt": "",
        "tokenVersion": 0,
        "deviceFingerprint": "ghostfp",
        "presenceOnly": False,
    })
    inventory = await client.get("/api/auth/sessions/all")
    assert inventory.status_code == 200, inventory.text
    body = inventory.json()
    assert body.get("orphansPurged", 0) >= 1
    assert await server.db[authmod.SESSIONS].count_documents({"sessionId": "orphan-sess-1"}) == 0
    # No live "(removed login)" Online row for the ghost.
    ghosts = [a for a in body["accounts"]
              if a.get("userId") == "user-deleted-long-ago" or a.get("loginId") == "ghost.exec"]
    assert not any(a.get("signedIn") or a.get("online") for a in ghosts)

    again = await client.post("/api/auth/sessions/purge-orphans")
    assert again.status_code == 200, again.text
    assert again.json().get("ok") is True
