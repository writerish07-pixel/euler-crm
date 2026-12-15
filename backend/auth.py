"""JWT email+password auth — Owner / Sales GM / TL / Executive / Accounts / ASM / RM / OEM (Bearer)."""
import hashlib
import logging
import os
import re
import uuid
from typing import Optional
from datetime import datetime, timezone, timedelta

import bcrypt
import jwt
from fastapi import APIRouter, HTTPException, Depends, Request
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from pydantic import BaseModel

log = logging.getLogger("auth")

JWT_ALGORITHM = "HS256"
bearer = HTTPBearer(auto_error=False)

# Dealership staff + company field managers + money desk + the OEM's finance desk
ALLOWED_ROLES = (
    "owner", "sales_gm", "tl", "team_lead", "executive", "accounts", "asm", "rm", "oem_finance",
    # Outside org — Family SIP cash log only. Not Euler CRM Accounts.
    "sip_accounts",
    # WhatsApp desk. Not a sales role: replies on any chat, updates the lead from
    # that conversation, and keeps only the bookings this login converts.
    "crm",
)
# `tl` is Showroom Admin — the old full-desk Team Leader (whole showroom).
# `team_lead` is a working TL: same sidebar as an executive, deal steps on the
# lead (price / scheme / deliver), scoped to their team. Not money or OEM claims.
# Executives feed the funnel. Showroom Admin / team_lead finish the deal.
# Sales GM runs the whole showroom: same funnel as an executive, same close-the-deal
# steps as a TL, all leads (not self-scoped). They do not post money or edit Price Master.
SALES_ROLES = ("owner", "sales_gm", "tl", "team_lead", "executive")
LEAD_INTAKE_ROLES = ("owner", "sales_gm", "tl", "team_lead", "executive")
MONEY_ROLES = ("owner", "tl", "accounts")
# Closing the deal: price, scheme, extra income, delivery, close, cancel, revive.
# The commercial decisions an executive does not make.
DEAL_DESK_ROLES = ("owner", "sales_gm", "tl", "team_lead")
# Showroom-wide desk: allocation, Scheme Master. Not the team-scoped TL.
SHOWROOM_DESK_ROLES = ("owner", "sales_gm", "tl")
# Match OEM debit notes to the scheme register. Sales GM chases files but does
# not post cash, so this is wider than MONEY_ROLES and does not include payments.
OEM_CLAIM_ROLES = (*MONEY_ROLES, "sales_gm")
# Pull the Coulson claim mirror. TL and Sales GM need this when a multi-item
# debit note is missing lines or descriptions; Accounts does not.
OEM_CLAIM_SYNC_ROLES = ("owner", "tl", "sales_gm")
FIELD_ROLES = ("asm", "rm")
# Money desk can write; ASM/RM / Sales GM may view Finance Register (disbursed vs remaining).
FINANCE_VIEW_ROLES = (*MONEY_ROLES, "executive", "sales_gm", "team_lead", *FIELD_ROLES)


def is_showroom_admin(user) -> bool:
    return str((user or {}).get("role") or "").strip().lower() == "tl"


def is_showroom_desk(user) -> bool:
    """Owner / Sales GM / Showroom Admin — Deal verify and other whole-showroom tools."""
    return str((user or {}).get("role") or "").strip().lower() in SHOWROOM_DESK_ROLES


def is_team_lead(user) -> bool:
    return str((user or {}).get("role") or "").strip().lower() == "team_lead"


# Full billed / received chassis ledgers are owner-desk. Executives and both
# TL roles (working team_lead + Showroom Admin `tl`) quote from yard stock.
INVENTORY_LEDGER_HIDDEN_ROLES = ("executive", "team_lead", "tl")


def can_view_inventory_ledger(user) -> bool:
    role = str((user or {}).get("role") or "").strip().lower()
    return role not in INVENTORY_LEDGER_HIDDEN_ROLES

# Roles belonging to people OUTSIDE the dealership. 37 of 43 GET endpoints carry
# no role check of their own — the /api router only requires a valid token — so an
# outside role would otherwise read the entire Lead Register, mobile numbers
# included. These roles are therefore denied EVERY authenticated route except the
# handful named below, which means a route added later is closed to them by
# default instead of silently exposed.
EXTERNAL_ROLES = ("oem_finance", "sip_accounts")
EXTERNAL_ROLE_PATHS = {
    "oem_finance": (
        "/api/auth/me",
        "/api/auth/change-password",
        "/api/auth/logout",
        "/api/auth/sessions/heartbeat",
        "/api/reports/oem-finance",
        # Counts + finance totals for a month/year. No contacts, no dealer commercials.
        "/api/reports/oem-monthly",
    ),
    # Family SIP Balance cash log — another organisation. No CRM desks.
    "sip_accounts": (
        "/api/auth/me",
        "/api/auth/change-password",
        "/api/auth/logout",
        "/api/auth/sessions/heartbeat",
    ),
}
# Prefix allowlists for outside roles with many routes under one desk.
EXTERNAL_ROLE_PREFIXES = {
    "sip_accounts": ("/api/sip",),
}


def external_path_allowed(role: str, path: str) -> bool:
    """Exact paths plus optional prefixes (sip desk). Fail closed."""
    role = str(role or "").strip().lower()
    path = (path or "").rstrip("/") or "/"
    if path in EXTERNAL_ROLE_PATHS.get(role, ()):
        return True
    for prefix in EXTERNAL_ROLE_PREFIXES.get(role, ()):
        p = (prefix or "").rstrip("/") or "/"
        if path == p or path.startswith(p + "/"):
            return True
    return False


def external_deny_detail(role: str) -> str:
    if str(role or "").strip().lower() == "sip_accounts":
        return "This account can only open the Family SIP cash log."
    return "This account can only open the OEM finance report."


# CRM is dealership staff, but many GET routes have no role check. Fail closed
# here, the same way outside roles do, without putting `crm` in EXTERNAL_ROLES.
_CRM_EXACT_PATHS = (
    "/api/auth/me",
    "/api/auth/change-password",
    "/api/auth/logout",
    "/api/auth/sessions/heartbeat",
    "/api/crm/dashboard",
    "/api/masters",
    "/api/whatsapp/threads",
    "/api/whatsapp/summary",
    "/api/whatsapp/messages",
    "/api/price-master/variants",
    "/api/commercial/deal-preview",
    "/api/commercial/deal-sheet.pdf",
    "/api/activities",
)
_CRM_LEAD_PATH = re.compile(
    r"^/api/leads/[^/]+"
    r"(?:/(?:360|whatsapp|whatsapp/reply|whatsapp/booking-confirm|documents|"
    r"convert-booking|payments|activities|crm-update))?$"
)
_CRM_DOC_FILE = re.compile(r"^/api/documents/[^/]+/file$")
_CRM_THREAD_READ = re.compile(r"^/api/whatsapp/threads/[^/]+/read$")


def crm_path_allowed(path: str) -> bool:
    """Exact CRM desk paths. A new route stays denied until it is listed."""
    path = (path or "").rstrip("/") or "/"
    if path in _CRM_EXACT_PATHS:
        return True
    return bool(
        _CRM_LEAD_PATH.match(path)
        or _CRM_DOC_FILE.match(path)
        or _CRM_THREAD_READ.match(path)
    )


def crm_deny_detail() -> str:
    return "This account can only open the CRM WhatsApp desk."


def _secret():
    return os.environ["JWT_SECRET"]


def _bcrypt_secret(pw: str) -> bytes:
    """bcrypt silently refuses (or raises) past 72 bytes. Truncate so a long
    passphrase still hashes and verifies the same way."""
    raw = str(pw or "").encode("utf-8")
    return raw[:72]


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(_bcrypt_secret(pw), bcrypt.gensalt()).decode("utf-8")


def verify_password(pw: str, hashed: str) -> bool:
    hashed = str(hashed or "")
    if not hashed:
        return False
    try:
        return bcrypt.checkpw(_bcrypt_secret(pw), hashed.encode("utf-8"))
    except Exception:
        return False


def password_matches(pw, user) -> bool:
    """Accept the typed password, a surrounding-space paste, or the plaintext
    the owner stored when the bcrypt hash is missing or stale."""
    if not isinstance(user, dict):
        return False
    typed = str(pw or "")
    candidates = [typed]
    stripped = typed.strip()
    if stripped != typed:
        candidates.append(stripped)
    hashed = user.get("passwordHash") or ""
    plain = str(user.get("passwordPlain") or "")
    for candidate in candidates:
        if hashed and verify_password(candidate, hashed):
            return True
        if not hashed and plain and (candidate == plain or candidate.strip() == plain.strip()):
            return True
    return False


SESSIONS = "user_sessions"


def create_token(user, *, session_id: str = "", token_version: int = 0):
    """Mint an access JWT. `jti` is the live session row; `tv` must match users.tokenVersion."""
    sid = str(session_id or "").strip() or str(uuid.uuid4())
    payload = {
        "sub": user["userId"],
        "email": user.get("email") or "",
        "role": user["role"],
        "name": user.get("name", ""),
        "exp": datetime.now(timezone.utc) + timedelta(days=7),
        "type": "access",
        "jti": sid,
        "tv": int(token_version if token_version is not None else (user.get("tokenVersion") or 0)),
    }
    return jwt.encode(payload, _secret(), algorithm=JWT_ALGORITHM), sid


def decode_token(token):
    try:
        return jwt.decode(token, _secret(), algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Invalid token")


def _client_ip(request: Optional[Request]) -> str:
    if request is None:
        return ""
    forwarded = str(request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
    if forwarded:
        return forwarded[:80]
    if request.client and request.client.host:
        return str(request.client.host)[:80]
    return ""


def _device_label(platform="", user_agent="", label="") -> str:
    custom = str(label or "").strip()
    if custom:
        return custom[:80]
    ua = str(user_agent or "")
    plat = str(platform or "").strip()
    browser = "Browser"
    if "Edg/" in ua:
        browser = "Edge"
    elif "Chrome/" in ua and "Chromium" not in ua:
        browser = "Chrome"
    elif "Firefox/" in ua:
        browser = "Firefox"
    elif "Safari/" in ua and "Chrome/" not in ua:
        browser = "Safari"
    device = plat or "device"
    low = ua.lower()
    if "iphone" in low or "ipad" in low:
        device = "iPhone" if "iphone" in low else "iPad"
    elif "android" in low:
        device = "Android"
    elif "windows" in low:
        device = "Windows"
    elif "mac os" in low or "macintosh" in low:
        device = "Mac"
    elif "linux" in low:
        device = "Linux"
    return f"{browser} on {device}"[:80]


ONLINE_SECONDS = 5 * 60


def _session_presence(row, *, now=None) -> str:
    """online | signed_in | signed_out — Google-style presence for one device row."""
    if str((row or {}).get("revokedAt") or "").strip():
        return "signed_out"
    last = str((row or {}).get("lastSeenAt") or (row or {}).get("createdAt") or "")
    if not last:
        return "signed_in"
    try:
        prev = datetime.fromisoformat(last.replace("Z", "+00:00"))
        if prev.tzinfo is None:
            prev = prev.replace(tzinfo=timezone.utc)
        ref = now or datetime.now(timezone.utc)
        if (ref - prev).total_seconds() <= ONLINE_SECONDS:
            return "online"
    except Exception:
        pass
    return "signed_in"


def _session_public(row, *, now=None) -> dict:
    presence = _session_presence(row, now=now)
    return {
        "sessionId": row.get("sessionId") or "",
        "userId": row.get("userId") or "",
        "name": row.get("name") or "",
        "loginId": row.get("loginId") or "",
        "email": _display_email(row.get("email")),
        "role": row.get("role") or "",
        "label": row.get("label") or "",
        "platform": row.get("platform") or "",
        "userAgent": row.get("userAgent") or "",
        "ip": row.get("ip") or "",
        "createdAt": row.get("createdAt") or "",
        "lastSeenAt": row.get("lastSeenAt") or "",
        "revokedAt": row.get("revokedAt") or "",
        "current": bool(row.get("current")),
        "live": presence in ("online", "signed_in"),
        "presence": presence,
    }


def _device_fingerprint(user_id: str, user_agent: str = "") -> str:
    raw = f"{user_id}|{str(user_agent or '').strip()}"
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()[:32]


async def _stamp_last_login(db, user_id: str, *, ip="", label="", user_agent="", when=""):
    stamp = when or datetime.now(timezone.utc).isoformat()
    try:
        await db.users.update_one(
            {"userId": user_id},
            {"$set": {
                "lastLoginAt": stamp,
                "lastLoginIp": ip or "",
                "lastLoginLabel": label or "",
                "lastLoginUserAgent": (user_agent or "")[:400],
            }},
        )
    except Exception:
        log.exception("lastLogin stamp failed for %s", user_id)


async def ensure_presence_session(db, user, request: Optional[Request] = None, device=None):
    """Make sure this browser/phone has a live row the owner can see.

    Works for new JWTs (jti) and for old tokens that never minted a session —
    any API call from a staff mobile registers Online without needing a fresh
    sign-in. Returns the session id.
    """
    device = device or {}
    now = datetime.now(timezone.utc).isoformat()
    ua = str(device.get("userAgent") or (request.headers.get("user-agent") if request else "") or "")[:400]
    platform = str(device.get("platform") or "")[:80]
    label = _device_label(platform, ua, device.get("label") or "")
    ip = _client_ip(request)
    uid = user["userId"]
    fp = _device_fingerprint(uid, ua)
    blocked = user.get("blockedDeviceFingerprints") or []
    if fp and fp in blocked:
        raise HTTPException(401, "Session ended — sign in again")
    existing = await db[SESSIONS].find_one({
        "userId": uid,
        "deviceFingerprint": fp,
        "revokedAt": {"$in": ["", None]},
    })
    if not existing and ua:
        # Older rows minted before deviceFingerprint existed.
        existing = await db[SESSIONS].find_one({
            "userId": uid,
            "userAgent": ua,
            "revokedAt": {"$in": ["", None]},
        })
    if existing:
        await db[SESSIONS].update_one(
            {"sessionId": existing["sessionId"]},
            {"$set": {
                "lastSeenAt": now,
                "ip": ip or existing.get("ip") or "",
                "label": existing.get("label") or label,
                "userAgent": ua or existing.get("userAgent") or "",
                "deviceFingerprint": fp,
                "platform": platform or existing.get("platform") or "",
            }},
        )
        await _stamp_last_login(
            db, uid, ip=ip or existing.get("ip") or "",
            label=existing.get("label") or label,
            user_agent=ua or existing.get("userAgent") or "",
            when=now,
        )
        return existing["sessionId"]
    sid = str(uuid.uuid4())
    doc = {
        "sessionId": sid,
        "userId": uid,
        "name": user.get("name") or "",
        "loginId": user.get("loginId") or "",
        "email": user.get("email") or "",
        "role": user.get("role") or "",
        "label": label,
        "platform": platform,
        "userAgent": ua,
        "ip": ip,
        "createdAt": now,
        "lastSeenAt": now,
        "revokedAt": "",
        "tokenVersion": int(user.get("tokenVersion") or 0),
        "deviceFingerprint": fp,
        "presenceOnly": True,
    }
    await db[SESSIONS].insert_one(doc)
    await _stamp_last_login(db, uid, ip=ip, label=label, user_agent=ua, when=now)
    return sid


async def create_login_session(db, user, request: Optional[Request] = None, device=None):
    """Record a device login and return (token, session_id)."""
    device = device or {}
    now = datetime.now(timezone.utc).isoformat()
    tv = int(user.get("tokenVersion") or 0)
    token, sid = create_token(user, token_version=tv)
    ua = str(device.get("userAgent") or (request.headers.get("user-agent") if request else "") or "")[:400]
    platform = str(device.get("platform") or "")[:80]
    label = _device_label(platform, ua, device.get("label") or "")
    ip = _client_ip(request)
    fp = _device_fingerprint(user["userId"], ua)
    # A fresh password sign-in clears a prior End-device block for this phone.
    if fp:
        await db.users.update_one(
            {"userId": user["userId"]},
            {"$pull": {"blockedDeviceFingerprints": fp}},
        )
        # Collapse any presence-only row for this same phone into the real login.
        await db[SESSIONS].update_many(
            {"userId": user["userId"], "deviceFingerprint": fp,
             "presenceOnly": True, "revokedAt": {"$in": ["", None]}},
            {"$set": {"revokedAt": now}},
        )
    doc = {
        "sessionId": sid,
        "userId": user["userId"],
        "name": user.get("name") or "",
        "loginId": user.get("loginId") or "",
        "email": user.get("email") or "",
        "role": user.get("role") or "",
        "label": label,
        "platform": platform,
        "userAgent": ua,
        "ip": ip,
        "createdAt": now,
        "lastSeenAt": now,
        "revokedAt": "",
        "tokenVersion": tv,
        "deviceFingerprint": fp,
        "presenceOnly": False,
    }
    await db[SESSIONS].insert_one(doc)
    await _stamp_last_login(db, user["userId"], ip=ip, label=label, user_agent=ua, when=now)
    return token, sid


async def revoke_sessions_for_user(db, user_id: str, *, except_session: str = "") -> int:
    """Mark every live session for this login as revoked. Returns how many were live."""
    uid = str(user_id or "").strip()
    if not uid:
        return 0
    now = datetime.now(timezone.utc).isoformat()
    q = {"userId": uid, "revokedAt": {"$in": ["", None]}}
    except_id = str(except_session or "").strip()
    if except_id:
        q["sessionId"] = {"$ne": except_id}
    result = await db[SESSIONS].update_many(q, {"$set": {"revokedAt": now}})
    return int(result.modified_count or 0)


async def bump_token_version(db, user_id: str) -> int:
    """Invalidate every JWT for this login (including legacy tokens without jti)."""
    uid = str(user_id or "").strip()
    if not uid:
        return 0
    row = await db.users.find_one({"userId": uid}, {"tokenVersion": 1})
    nxt = int((row or {}).get("tokenVersion") or 0) + 1
    await db.users.update_one({"userId": uid}, {"$set": {"tokenVersion": nxt}})
    return nxt


async def cut_user_access(db, user_id: str) -> dict:
    """Hard cut: bump token version, revoke sessions, drop push endpoints."""
    uid = str(user_id or "").strip()
    if not uid:
        return {"tokenVersion": 0, "sessionsRevoked": 0, "pushCleared": 0}
    tv = await bump_token_version(db, uid)
    revoked = await revoke_sessions_for_user(db, uid)
    push_cleared = 0
    try:
        push = await db.push_subscriptions.delete_many({"userId": uid})
        push_cleared = int(push.deleted_count or 0)
    except Exception:
        log.exception("clear push subscriptions failed for %s", uid)
    return {"tokenVersion": tv, "sessionsRevoked": revoked, "pushCleared": push_cleared}


async def purge_user_sessions(db, user_id: str) -> int:
    uid = str(user_id or "").strip()
    if not uid:
        return 0
    result = await db[SESSIONS].delete_many({"userId": uid})
    return int(result.deleted_count or 0)


async def purge_orphan_sessions(db) -> dict:
    """Remove every device row whose login no longer exists.

    Deleted Settings accounts (and staff terminate) already purge by userId.
    This catches leftovers from older deletes, manual DB edits, or any path
    that removed `users` without clearing `user_sessions` — so Login Devices
    never shows a deleted person as still Online / Signed in.
    """
    live_ids = set()
    async for u in db.users.find({}, {"userId": 1}):
        uid = str(u.get("userId") or "").strip()
        if uid:
            live_ids.add(uid)
    if not live_ids:
        # Fail closed: do not wipe the whole collection if users failed to load.
        count = await db.users.count_documents({})
        if count == 0:
            result = await db[SESSIONS].delete_many({})
            return {"purged": int(result.deleted_count or 0), "reason": "no-users"}
        return {"purged": 0, "reason": "no-user-ids"}
    result = await db[SESSIONS].delete_many({
        "$or": [
            {"userId": {"$nin": list(live_ids)}},
            {"userId": {"$in": ["", None]}},
            {"userId": {"$exists": False}},
        ],
    })
    return {"purged": int(result.deleted_count or 0)}


class DeviceIn(BaseModel):
    label: str = ""
    platform: str = ""
    userAgent: str = ""


class LoginIn(BaseModel):
    email: str
    password: str
    device: Optional[DeviceIn] = None


class UserIn(BaseModel):
    email: Optional[str] = None
    password: str
    name: str = ""
    role: str = "executive"
    # The ID staff actually type at the login screen. Distinct from `userId`,
    # which is an internal UUID and can never be a login handle.
    loginId: str = ""


class LoginIdIn(BaseModel):
    loginId: str = ""


class PasswordSetIn(BaseModel):
    password: str = ""


def norm_login_id(v) -> str:
    """Login IDs are compared case- and space-insensitively, so "Amit" and
    "amit " are the same person and cannot both be created."""
    return " ".join(str(v or "").strip().lower().split())


# Synthetic inbox used when the owner skips email. Unique so the email index
# stays happy; never shown as a real address in User Accounts.
_PLACEHOLDER_EMAIL_DOMAIN = "users.local"


def _is_placeholder_email(email) -> bool:
    e = str(email or "").strip().lower()
    return (not e) or e.endswith("@" + _PLACEHOLDER_EMAIL_DOMAIN)


def _display_email(email) -> str:
    e = str(email or "").strip()
    return "" if _is_placeholder_email(e) else e


def _stored_email(email, login_id, user_id) -> str:
    e = str(email or "").strip().lower()
    if e:
        return e
    handle = norm_login_id(login_id) or str(user_id).replace("-", "")[:12]
    return f"{handle}@{_PLACEHOLDER_EMAIL_DOMAIN}"


async def find_user_for_login(db, typed):
    """Resolve whatever the person typed: email, user ID, or unique name.

    Staff are told their User ID, but they often type the Staff & Reports name
    instead. Accounts created before loginIdNorm existed have a loginId and no
    norm field — those must still sign in.
    """
    typed = str(typed or "").strip()
    if not typed:
        return None
    user = await db.users.find_one({"email": typed.lower()})
    if user:
        return user
    norm = norm_login_id(typed)
    if not norm:
        return None
    if "@" not in typed:
        user = await db.users.find_one({"email": f"{norm}@{_PLACEHOLDER_EMAIL_DOMAIN}"})
        if user:
            return user
    user = await db.users.find_one({"loginIdNorm": norm})
    if user:
        return user
    # Staff phones type the User ID. A missing loginIdNorm used to scan every
    # user document and the mobile request timed out — desktop waited longer.
    safe = re.escape(typed)
    user = await db.users.find_one({"loginId": {"$regex": f"^{safe}$", "$options": "i"}})
    if user:
        return user
    if "@" in typed:
        return None
    exact_names = await db.users.find(
        {"name": {"$regex": f"^{safe}$", "$options": "i"}}
    ).to_list(8)
    if len(exact_names) == 1:
        return exact_names[0]
    name_hits = []
    async for row in db.users.find(
            {},
            {"name": 1, "loginId": 1, "loginIdNorm": 1, "email": 1,
             "passwordHash": 1, "passwordPlain": 1, "role": 1, "userId": 1}):
        if norm_login_id(row.get("loginId")) == norm:
            return row
        if norm_login_id(row.get("name")) == norm:
            name_hits.append(row)
    if len(name_hits) == 1:
        return name_hits[0]
    return None


def _owner_user_row(u) -> dict:
    """Owner User Accounts row — includes the login password the owner set /
    the staff member last saved in Change password. Never sent to staff."""
    return {
        "userId": u["userId"],
        "email": _display_email(u.get("email")),
        "loginId": u.get("loginId") or "",
        "name": u.get("name") or "",
        "role": u["role"],
        "passwordSet": bool(u.get("passwordHash") or u.get("passwordPlain")),
        "usingDefaultPassword": bool(
            (u.get("passwordHash") and verify_password("euler@123", u.get("passwordHash")))
            or str(u.get("passwordPlain") or "") == "euler@123"),
        "passwordChangedAt": u.get("passwordChangedAt") or "",
    }


def _public_session_user(u) -> dict:
    return {
        "email": _display_email(u.get("email")),
        "loginId": u.get("loginId") or "",
        "name": u.get("name") or "",
        "role": u["role"],
        "userId": u["userId"],
    }


class ChangePasswordIn(BaseModel):
    currentPassword: str
    newPassword: str


async def _with_service_access(db, user):
    """Tell the sales app which parts of Service this login may open."""
    import workshop_desk
    try:
        grants = await db.workshop_access.find({}, {"_id": 0}).to_list(300)
    except Exception:
        grants = []
    out = dict(user or {})
    out.pop("passwordHash", None)
    out.pop("passwordPlain", None)
    out["serviceAccess"] = workshop_desk.resolve_access(out, grants)
    return out


def build_router(db):
    router = APIRouter(prefix="/api/auth")

    async def current_user(request: Request,
                           creds: HTTPAuthorizationCredentials = Depends(bearer)):
        if not creds:
            raise HTTPException(401, "Not authenticated")
        payload = decode_token(creds.credentials)
        user = await db.users.find_one({"userId": payload["sub"]})
        if not user:
            raise HTTPException(401, "User not found")
        # Password reset / Sign out everywhere / terminate bumps this. Legacy
        # tokens without `tv` are treated as version 0.
        token_tv = int(payload.get("tv") or 0)
        user_tv = int(user.get("tokenVersion") or 0)
        if token_tv != user_tv:
            raise HTTPException(401, "Session ended — sign in again")
        sid = str(payload.get("jti") or "").strip()
        if sid:
            session = await db[SESSIONS].find_one({"sessionId": sid, "userId": user["userId"]})
            if not session or str(session.get("revokedAt") or "").strip():
                raise HTTPException(401, "Session ended — sign in again")
            # Touch lastSeen often so Login Devices flips Online in near-realtime.
            try:
                last = str(session.get("lastSeenAt") or "")
                now = datetime.now(timezone.utc)
                touch = True
                if last:
                    try:
                        prev = datetime.fromisoformat(last.replace("Z", "+00:00"))
                        if prev.tzinfo is None:
                            prev = prev.replace(tzinfo=timezone.utc)
                        touch = (now - prev).total_seconds() >= 15
                    except Exception:
                        touch = True
                if touch:
                    ua = str(request.headers.get("user-agent") or "")[:400]
                    ip = _client_ip(request) or session.get("ip") or ""
                    await db[SESSIONS].update_one(
                        {"sessionId": sid},
                        {"$set": {
                            "lastSeenAt": now.isoformat(),
                            "ip": ip,
                            "userAgent": ua or session.get("userAgent") or "",
                            "deviceFingerprint": _device_fingerprint(user["userId"], ua or session.get("userAgent") or ""),
                        }},
                    )
                    await _stamp_last_login(
                        db, user["userId"], ip=ip,
                        label=session.get("label") or _device_label("", ua, ""),
                        user_agent=ua or session.get("userAgent") or "",
                        when=now.isoformat(),
                    )
            except Exception:
                log.exception("session lastSeen update failed for %s", sid)
            user["sessionId"] = sid
        else:
            # Old phones still on a pre-session JWT: register presence on every
            # API call so Login Devices shows Online without forcing a re-login.
            user["needsSession"] = True
            try:
                presence_id = await ensure_presence_session(db, user, request=request)
                user["sessionId"] = presence_id
            except Exception:
                log.exception("presence session failed for %s", user.get("userId"))
        user.pop("_id", None)
        user.pop("passwordHash", None)
        user.pop("passwordPlain", None)
        # One chokepoint for outside roles. The /api router depends on
        # current_user for every route, so denying here denies everywhere —
        # including the 37 GET endpoints that have no role check of their own.
        # Allowlisted, so it fails closed: a new route is denied until someone
        # deliberately opens it.
        role = str(user.get("role") or "").strip().lower()
        if role in EXTERNAL_ROLES:
            path = (request.url.path or "").rstrip("/") or "/"
            if not external_path_allowed(role, path):
                raise HTTPException(403, external_deny_detail(role))
        if role == "crm":
            path = (request.url.path or "").rstrip("/") or "/"
            if not crm_path_allowed(path):
                raise HTTPException(403, crm_deny_detail())
        return user

    async def owner_only(user=Depends(current_user)):
        if user["role"] != "owner":
            raise HTTPException(403, "Owner access required")
        return user

    async def sales_staff_only(user=Depends(current_user)):
        """Owner + Sales GM + TL + Executive — feeding the funnel.

        Leads, booking (with the booking amount), activities, bulk import and
        quotations. Pricing, scheme, delivery, close/cancel sit on the deal desk;
        money movements stay on the money desk.
        """
        if user.get("role") not in SALES_ROLES:
            raise HTTPException(
                403,
                "Only Owner / Sales GM / Showroom Admin / Team Leader / Executive can add or update leads and bookings.",
            )
        return user

    async def sales_staff_or_crm(user=Depends(current_user)):
        """Existing sales roles keep the same gate. CRM may use this only on
        convert-booking, the quote deal sheet, and activity logging."""
        role = str(user.get("role") or "").strip().lower()
        if role == "crm" or role in SALES_ROLES:
            return user
        raise HTTPException(
            403,
            "Only Owner / Sales GM / Showroom Admin / Team Leader / Executive can add or update leads and bookings.",
        )

    async def deal_desk_only(user=Depends(current_user)):
        """Owner + Sales GM + Team Leader — the commercial steps that close a deal.

        Executives hand over here: pricing, scheme, extra income, delivery,
        close and cancel. Sales GM and TL exist so those never queue behind the owner.
        """
        if user.get("role") not in DEAL_DESK_ROLES:
            raise HTTPException(
                403,
                "Only the Owner, Sales GM, Showroom Admin or a Team Leader can price, scheme, deliver, "
                "close or cancel a lead.",
            )
        return user

    async def showroom_desk_only(user=Depends(current_user)):
        """Owner + Sales GM + Showroom Admin — whole-showroom tools, not team TL."""
        if user.get("role") not in SHOWROOM_DESK_ROLES:
            raise HTTPException(
                403,
                "Allocation and Scheme Master are for the Owner, Sales GM or Showroom Admin.",
            )
        return user

    async def money_desk_only(user=Depends(current_user)):
        """Owner / Showroom Admin / Accounts — record payments, finance, claims, insurance."""
        if user.get("role") not in MONEY_ROLES:
            raise HTTPException(
                403,
                "Only the Owner, Showroom Admin or Accounts can record money movements.",
            )
        return user

    async def finance_viewer_only(user=Depends(current_user)):
        """Money desk + Sales GM + ASM/RM — read Finance Register (committed / disbursed / outstanding)."""
        if user.get("role") not in FINANCE_VIEW_ROLES:
            raise HTTPException(403, "Finance Register is for money desk, Sales GM and ASM / RM.")
        return user

    async def field_viewer_only(user=Depends(current_user)):
        """ASM / RM (shared field board) + Owner shortcut."""
        if user.get("role") not in (*FIELD_ROLES, "owner"):
            raise HTTPException(403, "Field dashboard is for ASM / RM (and Owner).")
        return user

    async def sales_gm_only(user=Depends(current_user)):
        """Sales GM showroom board + Owner shortcut."""
        if user.get("role") not in ("sales_gm", "owner"):
            raise HTTPException(403, "Sales GM dashboard is for Sales GM (and Owner).")
        return user

    async def oem_claim_desk_only(user=Depends(current_user)):
        """Owner / Showroom Admin / Accounts / Sales GM.

        Matching a debit note to the scheme register is a filing join, not a
        money movement. Working Team Leaders use the same sidebar as executives
        and do not open OEM claim registers. Sales GM needs it for Extra Support.
        """
        if user.get("role") not in OEM_CLAIM_ROLES:
            raise HTTPException(
                403,
                "OEM claims are for the Owner, Sales GM, Showroom Admin or Accounts.",
            )
        return user

    async def oem_claim_sync_only(user=Depends(current_user)):
        """Owner / TL / Sales GM — pull the Euler claim mirror on demand."""
        if user.get("role") not in OEM_CLAIM_SYNC_ROLES:
            raise HTTPException(
                403,
                "Only the Owner, Sales GM or a Team Leader can sync claims from Euler.",
            )
        return user

    @router.post("/login")
    async def login(body: LoginIn, request: Request):
        # The field is still called `email` so existing clients keep working, but
        # it now accepts a login ID or the person's unique name too.
        try:
            user = await find_user_for_login(db, body.email)
            if not user or not password_matches(body.password, user):
                raise HTTPException(401, "Invalid user ID or password")
            # Staff & Reports Inactive must not keep opening the app with a live password.
            try:
                fold = norm_login_id(user.get("name") or "")
                email = str(user.get("email") or "").strip().lower()
                staff_q = []
                if fold:
                    staff_q.append({"name": {"$regex": f"^{re.escape(str(user.get('name') or '').strip())}$", "$options": "i"}})
                if email and "@" in email and not _is_placeholder_email(email):
                    staff_q.append({"email": email})
                if staff_q:
                    staff = await db.staff.find_one({"$or": staff_q})
                    if staff and str(staff.get("status") or "Active").strip().lower() != "active":
                        raise HTTPException(
                            401,
                            "This login is inactive on Staff & Reports. Ask the owner to set it Active again.")
            except HTTPException:
                raise
            except Exception:
                log.exception("inactive staff login check failed")
            # Repair a missing hash or a missing loginIdNorm so the next sign-in
            # is a cheap indexed lookup.
            patch = {}
            typed_pw = str(body.password or "").strip() or str(body.password or "")
            hashed = user.get("passwordHash") or ""
            unset = {}
            if (not hashed or not verify_password(typed_pw, hashed)) and (user.get("passwordPlain") or typed_pw):
                if typed_pw:
                    patch["passwordHash"] = hash_password(typed_pw)
            if user.get("passwordPlain"):
                unset["passwordPlain"] = ""
            lid = (user.get("loginId") or "").strip()
            if lid and not (user.get("loginIdNorm") or "").strip():
                patch["loginIdNorm"] = norm_login_id(lid)
            update = {}
            if patch:
                update["$set"] = patch
                user.update(patch)
            if unset:
                update["$unset"] = unset
                user.pop("passwordPlain", None)
            if update:
                await db.users.update_one({"userId": user["userId"]}, update)
            device = body.device.model_dump() if body.device else {}
            if not device.get("userAgent"):
                device["userAgent"] = str(request.headers.get("user-agent") or "")
            token, sid = await create_login_session(db, user, request=request, device=device)
            return {
                "token": token,
                "sessionId": sid,
                "user": await _with_service_access(db, _public_session_user(user)),
            }
        except HTTPException:
            raise
        except Exception:
            log.exception("login failed")
            raise HTTPException(
                500, "Could not sign in. Ask the owner to reset this password in Settings.")

    @router.get("/me")
    async def me(request: Request, user=Depends(current_user)):
        """Return the signed-in user. Legacy tokens without a device session are
        upgraded here so Login Devices sees the phone immediately."""
        out = await _with_service_access(db, user)
        if user.get("needsSession") or not user.get("sessionId"):
            row = await db.users.find_one({"userId": user["userId"]})
            if row:
                ua = str(request.headers.get("user-agent") or "")[:400]
                # Reuse a live session for this browser so /auth/me retries do not
                # mint a new device row every few hundred milliseconds.
                existing = await db[SESSIONS].find_one(
                    {"userId": user["userId"], "revokedAt": {"$in": ["", None]}, "userAgent": ua},
                )
                if not existing and ua:
                    existing = await db[SESSIONS].find_one(
                        {"userId": user["userId"], "revokedAt": {"$in": ["", None]}},
                    )
                if existing:
                    tv = int(row.get("tokenVersion") or 0)
                    token, sid = create_token(
                        row, session_id=existing["sessionId"], token_version=tv)
                    now_iso = datetime.now(timezone.utc).isoformat()
                    label = existing.get("label") or _device_label("", ua, "")
                    ip = _client_ip(request) or existing.get("ip") or ""
                    await db[SESSIONS].update_one(
                        {"sessionId": existing["sessionId"]},
                        {"$set": {
                            "lastSeenAt": now_iso,
                            "ip": ip,
                            "userAgent": ua or existing.get("userAgent") or "",
                            "label": label,
                            "presenceOnly": False,
                            "deviceFingerprint": _device_fingerprint(
                                user["userId"], ua or existing.get("userAgent") or ""),
                        }},
                    )
                    await _stamp_last_login(
                        db, user["userId"], ip=ip, label=label,
                        user_agent=ua or existing.get("userAgent") or "", when=now_iso)
                else:
                    device = {"userAgent": ua, "platform": "", "label": ""}
                    token, sid = await create_login_session(
                        db, row, request=request, device=device)
                out["token"] = token
                out["sessionId"] = sid
                out["sessionUpgraded"] = True
        return out

    @router.post("/logout")
    async def logout(user=Depends(current_user)):
        """End this device only. Other devices stay signed in."""
        sid = str(user.get("sessionId") or "").strip()
        if sid:
            await db[SESSIONS].update_one(
                {"sessionId": sid, "userId": user["userId"]},
                {"$set": {"revokedAt": datetime.now(timezone.utc).isoformat()}},
            )
        return {"ok": True}

    @router.get("/sessions")
    async def list_my_sessions(user=Depends(current_user)):
        """Devices this login is signed in on — including duplicates."""
        rows = await db[SESSIONS].find(
            {"userId": user["userId"], "revokedAt": {"$in": ["", None]}},
            {"_id": 0},
        ).sort("lastSeenAt", -1).to_list(100)
        current = str(user.get("sessionId") or "")
        out = []
        for row in rows:
            row = dict(row)
            row["current"] = row.get("sessionId") == current
            out.append(_session_public(row))
        return {"sessions": out, "count": len(out), "multiDevice": len(out) > 1}

    @router.get("/sessions/all")
    async def list_all_sessions(user=Depends(owner_only)):
        """Owner inventory — every Settings login, live devices, and past logins.

        Like Google's device list: who signed in, on which phone/browser, when,
        from where — including sessions that already ended. Deleted accounts are
        listed Offline (never Online) after orphan device rows are swept.
        """
        now = datetime.now(timezone.utc)
        orphan_clean = await purge_orphan_sessions(db)
        users = await db.users.find({}, {"_id": 0, "passwordHash": 0, "passwordPlain": 0}).to_list(500)
        live_user_ids = {str(u.get("userId") or "").strip() for u in users if u.get("userId")}
        # Live + recent history (ended sessions stay for the audit trail).
        all_rows = await db[SESSIONS].find({}, {"_id": 0}).sort("lastSeenAt", -1).to_list(5000)
        live_by_user = {}
        hist_by_user = {}
        for row in all_rows:
            uid = str(row.get("userId") or "").strip()
            if uid and uid not in live_user_ids:
                # Safety: anything left after purge must not appear as signed in.
                continue
            pub = _session_public(row, now=now)
            if pub.get("live"):
                live_by_user.setdefault(uid, []).append(pub)
            else:
                bucket = hist_by_user.setdefault(uid, [])
                if len(bucket) < 20:
                    bucket.append(pub)
        accounts = []
        for u in users:
            uid = u.get("userId") or ""
            live = live_by_user.pop(uid, [])
            history = hist_by_user.pop(uid, [])
            online = any(s.get("presence") == "online" for s in live)
            last_login_at = u.get("lastLoginAt") or ""
            last_login_label = u.get("lastLoginLabel") or ""
            last_login_ip = u.get("lastLoginIp") or ""
            last_login_ua = u.get("lastLoginUserAgent") or ""
            # Prefer the freshest live/history row when the user stamp is empty.
            tip = (live + history)[:1]
            if tip and (not last_login_at or str(tip[0].get("lastSeenAt") or "") > str(last_login_at)):
                last_login_at = tip[0].get("lastSeenAt") or tip[0].get("createdAt") or last_login_at
                last_login_label = tip[0].get("label") or last_login_label
                last_login_ip = tip[0].get("ip") or last_login_ip
                last_login_ua = tip[0].get("userAgent") or last_login_ua
            accounts.append({
                "userId": uid,
                "name": u.get("name") or "",
                "loginId": u.get("loginId") or "",
                "email": _display_email(u.get("email")),
                "role": u.get("role") or "",
                "passwordChangedAt": u.get("passwordChangedAt") or "",
                "deleted": False,
                "sessionCount": len(live),
                "historyCount": len(history),
                "signedIn": len(live) > 0,
                "online": online,
                "presence": "online" if online else ("signed_in" if live else "offline"),
                "multiDevice": len(live) > 1,
                "sessions": live,
                "history": history,
                "lastLoginAt": last_login_at,
                "lastLoginLabel": last_login_label,
                "lastLoginIp": last_login_ip,
                "lastLoginUserAgent": last_login_ua,
            })
        # Tombstoned Settings logins — always Offline, never signed in.
        seen_tomb = set()
        tombs = await db[DELETED_USERS].find({}, {"_id": 0}).sort("deletedAt", -1).to_list(500)
        for t in tombs:
            login_id = str(t.get("loginId") or "").strip()
            email = str(t.get("email") or "").strip().lower()
            uid = str(t.get("userId") or "").strip()
            # Skip if the same login was recreated later.
            if uid and uid in live_user_ids:
                continue
            if login_id and any(
                norm_login_id(u.get("loginId") or "") == norm_login_id(login_id) for u in users
            ):
                continue
            if email and any(str(u.get("email") or "").strip().lower() == email for u in users):
                continue
            dedupe = (
                uid
                or (f"login:{norm_login_id(login_id)}" if login_id else "")
                or (f"email:{email}" if email else "")
            )
            if not dedupe or dedupe in seen_tomb:
                continue
            seen_tomb.add(dedupe)
            accounts.append({
                "userId": uid or dedupe,
                "name": t.get("name") or login_id or email or "(deleted login)",
                "loginId": login_id,
                "email": _display_email(email),
                "role": t.get("role") or "",
                "passwordChangedAt": "",
                "deleted": True,
                "deletedAt": t.get("deletedAt") or "",
                "sessionCount": 0,
                "historyCount": 0,
                "signedIn": False,
                "online": False,
                "presence": "offline",
                "multiDevice": False,
                "sessions": [],
                "history": [],
                "lastLoginAt": t.get("deletedAt") or "",
                "lastLoginLabel": "Account deleted",
                "lastLoginIp": "",
                "lastLoginUserAgent": "",
            })
        accounts.sort(key=lambda a: (
            0 if a.get("online") else (1 if a.get("signedIn") else (2 if not a.get("deleted") else 3)),
            -int(a.get("sessionCount") or 0),
            str(a.get("name") or "").lower(),
            str(a.get("loginId") or "").lower(),
        ))
        live_total = sum(int(a.get("sessionCount") or 0) for a in accounts)
        deleted_count = len([a for a in accounts if a.get("deleted")])
        return {
            "accounts": accounts,
            "sessionCount": live_total,
            "accountCount": len(accounts),
            "userCount": len(users),
            "deletedCount": deleted_count,
            "signedInCount": len([a for a in accounts if a.get("signedIn")]),
            "onlineCount": len([a for a in accounts if a.get("online")]),
            "multiDeviceCount": len([a for a in accounts if a.get("multiDevice")]),
            "orphansPurged": int(orphan_clean.get("purged") or 0),
            "polledAt": now.isoformat(),
        }

    @router.post("/sessions/purge-orphans")
    async def purge_orphan_sessions_route(user=Depends(owner_only)):
        """Owner: clear leftover device rows for deleted Settings logins."""
        return {"ok": True, **(await purge_orphan_sessions(db))}

    @router.post("/sessions/heartbeat")
    async def session_heartbeat(request: Request, body: Optional[DeviceIn] = None,
                                user=Depends(current_user)):
        """Staff phones ping this while the app is open so Online stays live."""
        device = body.model_dump() if body else {}
        if not device.get("userAgent"):
            device["userAgent"] = str(request.headers.get("user-agent") or "")
        row = await db.users.find_one({"userId": user["userId"]})
        if not row:
            raise HTTPException(401, "User not found")
        # current_user already touched / registered presence. Heartbeat refreshes
        # device labels from the client and upgrades a legacy token when needed.
        if user.get("needsSession"):
            new_token, new_sid = await create_login_session(db, row, request=request, device=device)
            return {"ok": True, "sessionId": new_sid, "token": new_token, "presence": "online"}
        sid = str(user.get("sessionId") or "").strip()
        if sid:
            now = datetime.now(timezone.utc).isoformat()
            ua = device.get("userAgent") or ""
            ip = _client_ip(request)
            label = _device_label(device.get("platform") or "", ua, device.get("label") or "")
            patch = {
                "lastSeenAt": now,
                "ip": ip,
                "userAgent": ua,
                "platform": device.get("platform") or "",
                "deviceFingerprint": _device_fingerprint(user["userId"], ua),
            }
            if label:
                patch["label"] = label
            await db[SESSIONS].update_one(
                {"sessionId": sid, "userId": user["userId"]}, {"$set": patch})
            await _stamp_last_login(
                db, user["userId"], ip=ip, label=label, user_agent=ua, when=now)
            return {"ok": True, "sessionId": sid, "presence": "online"}
        presence_id = await ensure_presence_session(db, row, request=request, device=device)
        return {"ok": True, "sessionId": presence_id, "presence": "online"}

    @router.delete("/sessions/{session_id}")
    async def revoke_session(session_id: str, user=Depends(current_user)):
        """Kick one device. Owner may kick any account; others only their own."""
        sid = str(session_id or "").strip()
        row = await db[SESSIONS].find_one({"sessionId": sid})
        if not row or str(row.get("revokedAt") or "").strip():
            raise HTTPException(404, "Session not found")
        if user.get("role") != "owner" and row.get("userId") != user.get("userId"):
            raise HTTPException(403, "You can only end your own sessions")
        await db[SESSIONS].update_one(
            {"sessionId": sid},
            {"$set": {"revokedAt": datetime.now(timezone.utc).isoformat()}},
        )
        fp = str(row.get("deviceFingerprint") or "").strip()
        if not fp:
            fp = _device_fingerprint(row.get("userId") or "", row.get("userAgent") or "")
        if fp and row.get("userId"):
            await db.users.update_one(
                {"userId": row["userId"]},
                {"$addToSet": {"blockedDeviceFingerprints": fp}},
            )
        return {"ok": True, "sessionId": sid, "userId": row.get("userId")}

    @router.post("/sessions/revoke-all")
    async def revoke_all_my_sessions(user=Depends(current_user)):
        """Sign out every device for this login, including this one."""
        cut = await cut_user_access(db, user["userId"])
        return {"ok": True, **cut}

    @router.post("/users/{user_id}/sessions/revoke-all")
    async def revoke_all_user_sessions(user_id: str, user=Depends(owner_only)):
        """Owner: kick every device for one login without deleting the account."""
        target = await db.users.find_one({"userId": user_id})
        if not target:
            raise HTTPException(404, "User not found")
        cut = await cut_user_access(db, user_id)
        return {"ok": True, "userId": user_id, **cut}

    @router.post("/change-password")
    async def change_password(body: ChangePasswordIn, user=Depends(current_user)):
        """Any logged-in user can change their own password.

        Wrong current password is 400 (form error), not 401 — 401 would look
        like a dead session and the browser would dump them at login. Changing
        the password ends every other device immediately.
        """
        current = (body.currentPassword or "").strip()
        new_pw = (body.newPassword or "").strip()
        if len(new_pw) < 6:
            raise HTTPException(422, "New password must be at least 6 characters")
        if current == new_pw:
            raise HTTPException(422, "New password must be different from the current password")
        row = await db.users.find_one({"userId": user["userId"]})
        if not row or not password_matches(current, row):
            raise HTTPException(400, "Current password is incorrect")
        await db.users.update_one(
            {"userId": user["userId"]},
            {"$set": {
                "passwordHash": hash_password(new_pw),
                "passwordChangedAt": datetime.now(timezone.utc).isoformat(),
            },
             "$unset": {"passwordPlain": ""}},
        )
        # Keep this device alive; kill every other JWT / session.
        sid = str(user.get("sessionId") or "").strip()
        tv = await bump_token_version(db, user["userId"])
        await revoke_sessions_for_user(db, user["userId"], except_session=sid)
        updated = await db.users.find_one({"userId": user["userId"]})
        if sid and updated:
            await db[SESSIONS].update_one(
                {"sessionId": sid},
                {"$set": {"tokenVersion": tv}},
            )
            # Current JWT still has the old tv — mint a replacement for this device.
            token, _ = create_token(updated, session_id=sid, token_version=tv)
            return {"ok": True, "message": "Password updated", "token": token}
        await revoke_sessions_for_user(db, user["userId"])
        return {"ok": True, "message": "Password updated — sign in again on every device"}

    @router.get("/users")
    async def list_users(user=Depends(owner_only)):
        users = await db.users.find().to_list(200)
        return [_owner_user_row(u) for u in users]

    @router.post("/users")
    async def create_user(body: UserIn, user=Depends(owner_only)):
        email_in = (body.email or "").strip().lower()
        login_id = (body.loginId or "").strip()
        pw = (body.password or "").strip()
        if not pw:
            raise HTTPException(422, "Password is required")
        if not email_in and not login_id:
            raise HTTPException(422, "User ID is required when email is left blank")
        if email_in and "@" not in email_in:
            raise HTTPException(422, "Email must look like an email address, or leave it blank")
        user_id = str(uuid.uuid4())
        email = _stored_email(email_in, login_id, user_id)
        if email_in and await db.users.find_one({"email": email_in}):
            raise HTTPException(400, "Email already exists")
        if not email_in and await db.users.find_one({"email": email}):
            raise HTTPException(400, f"User ID '{login_id}' is already taken")
        norm = norm_login_id(login_id)
        if norm:
            if await db.users.find_one({"loginIdNorm": norm}):
                raise HTTPException(400, f"User ID '{login_id}' is already taken")
            if "@" in login_id:
                raise HTTPException(422, "A user ID cannot contain '@' — that looks like an email")
        role = body.role if body.role in ALLOWED_ROLES else "executive"
        name = (body.name or "").strip()
        # Outside logins — no Staff & Reports row to pick.
        if role == "oem_finance" and not name:
            name = login_id or "OEM Finance"
        if role == "sip_accounts" and not name:
            name = login_id or "SIP Accounts"
        if role == "crm" and not name:
            raise HTTPException(422, "Name is required for a CRM login — bookings are assigned to that name")
        doc = {"userId": user_id, "email": email,
               "loginId": login_id, "loginIdNorm": norm,
               "passwordHash": hash_password(pw),
               "name": name, "role": role, "createdAt": datetime.now(timezone.utc).isoformat()}
        await _clear_deleted_user(db, email=email, login_id=login_id)
        await db.users.insert_one(doc)
        return _owner_user_row(doc)

    @router.put("/users/{user_id}/login-id")
    async def set_login_id(user_id: str, body: LoginIdIn, user=Depends(owner_only)):
        """Give an existing account the ID its owner will type.

        Accounts made before login IDs existed have none; this is how they get
        one without anybody being locked out in the meantime.
        """
        target = await db.users.find_one({"userId": user_id})
        if not target:
            raise HTTPException(404, "User not found")
        login_id = (body.loginId or "").strip()
        norm = norm_login_id(login_id)
        if norm and "@" in login_id:
            raise HTTPException(422, "A user ID cannot contain '@' — that looks like an email")
        if norm:
            clash = await db.users.find_one({"loginIdNorm": norm})
            if clash and clash["userId"] != user_id:
                raise HTTPException(400, f"User ID '{login_id}' is already taken")
        await db.users.update_one({"userId": user_id},
                                  {"$set": {"loginId": login_id, "loginIdNorm": norm}})
        return {"ok": True, "userId": user_id, "loginId": login_id}

    @router.put("/users/{user_id}/password")
    async def set_user_password(user_id: str, body: PasswordSetIn, user=Depends(owner_only)):
        """Owner reset. Overwrites bcrypt and the Password column so a stuck
        login can be handed a new password without deleting the account."""
        target = await db.users.find_one({"userId": user_id})
        if not target:
            raise HTTPException(404, "User not found")
        pw = (body.password or "").strip()
        if len(pw) < 6:
            raise HTTPException(422, "Password must be at least 6 characters")
        await db.users.update_one(
            {"userId": user_id},
            {"$set": {
                "passwordHash": hash_password(pw),
                "passwordChangedAt": datetime.now(timezone.utc).isoformat(),
            },
             "$unset": {"passwordPlain": ""}},
        )
        # Old JWTs die immediately — owner handed them a new password.
        cut = await cut_user_access(db, user_id)
        return {"ok": True, "userId": user_id, "password": pw, **cut}

    @router.delete("/users/{user_id}")
    async def delete_user(user_id: str, user=Depends(owner_only)):
        """Remove a login so the person cannot open the app.

        Their JWT fails on the next API call (`User not found`). Seed will not
        recreate a tombstoned account. Staff & Reports is separate — terminate
        there if leads must move to Showroom Admin.
        """
        if user_id == user["userId"]:
            raise HTTPException(400, "Cannot delete yourself")
        target = await db.users.find_one({"userId": user_id})
        if not target:
            raise HTTPException(404, "User not found")
        if target.get("role") == "owner":
            owners = await db.users.count_documents({"role": "owner"})
            if owners <= 1:
                raise HTTPException(400, "Cannot delete the last owner")
        await _remember_deleted_user(db, target)
        await cut_user_access(db, user_id)
        await purge_user_sessions(db, user_id)
        await db.users.delete_one({"userId": user_id})
        return {
            "ok": True,
            "userId": user_id,
            "name": str(target.get("name") or "").strip(),
            "loginId": str(target.get("loginId") or "").strip(),
            "email": str(target.get("email") or "").strip(),
        }

    router.current_user = current_user
    router.owner_only = owner_only
    router.sales_staff_only = sales_staff_only
    router.sales_staff_or_crm = sales_staff_or_crm
    router.deal_desk_only = deal_desk_only
    router.showroom_desk_only = showroom_desk_only
    router.money_desk_only = money_desk_only
    router.finance_viewer_only = finance_viewer_only
    router.field_viewer_only = field_viewer_only
    router.sales_gm_only = sales_gm_only
    router.oem_claim_desk_only = oem_claim_desk_only
    router.oem_claim_sync_only = oem_claim_sync_only
    return router


DELETED_USERS = "deleted_users"


def _tombstone_keys(row) -> list:
    keys = []
    email = str((row or {}).get("email") or "").strip().lower()
    if email:
        keys.append(email)
    login = norm_login_id((row or {}).get("loginId") or "")
    if login:
        keys.append(f"login:{login}")
    uid = str((row or {}).get("userId") or "").strip()
    if uid:
        keys.append(f"user:{uid}")
    return keys


async def _remember_deleted_user(db, row):
    now = datetime.now(timezone.utc).isoformat()
    base = {
        "email": str((row or {}).get("email") or "").strip().lower(),
        "loginId": (row or {}).get("loginId") or "",
        "userId": (row or {}).get("userId") or "",
        "name": str((row or {}).get("name") or "").strip(),
        "role": str((row or {}).get("role") or "").strip(),
        "deletedAt": now,
    }
    for key in _tombstone_keys(row):
        await db[DELETED_USERS].update_one(
            {"key": key},
            {"$set": {**base, "key": key}},
            upsert=True,
        )


async def _clear_deleted_user(db, *, email="", login_id=""):
    keys = []
    em = str(email or "").strip().lower()
    if em:
        keys.append(em)
    norm = norm_login_id(login_id)
    if norm:
        keys.append(f"login:{norm}")
    if keys:
        await db[DELETED_USERS].delete_many({"key": {"$in": keys}})


async def _is_deleted_account(db, *, email="", login_id=""):
    keys = []
    em = str(email or "").strip().lower()
    if em:
        keys.append(em)
    norm = norm_login_id(login_id)
    if norm:
        keys.append(f"login:{norm}")
    if not keys:
        return False
    return bool(await db[DELETED_USERS].find_one({"key": {"$in": keys}}))


def _reset_marker(pw: str) -> str:
    return hashlib.sha256(pw.encode("utf-8")).hexdigest()


async def _ensure_login_id(db, email, login_id):
    """Give a seeded account a typeable user ID without overwriting a custom one."""
    login_id = (login_id or "").strip()
    if not login_id or "@" in login_id:
        return
    row = await db.users.find_one({"email": email})
    if not row:
        return
    if (row.get("loginId") or "").strip():
        # Already has an ID — still fill loginIdNorm if a pre-norm row is missing it.
        if not (row.get("loginIdNorm") or "").strip():
            await db.users.update_one(
                {"userId": row["userId"]},
                {"$set": {"loginIdNorm": norm_login_id(row.get("loginId"))}},
            )
        return
    norm = norm_login_id(login_id)
    clash = await db.users.find_one({"loginIdNorm": norm})
    if clash:
        return
    await db.users.update_one(
        {"userId": row["userId"]},
        {"$set": {"loginId": login_id, "loginIdNorm": norm}},
    )


async def _backfill_login_id_norm(db):
    """Staff created before loginIdNorm existed have a User ID that login ignored."""
    async for row in db.users.find({}):
        lid = (row.get("loginId") or "").strip()
        if not lid:
            continue
        norm = norm_login_id(lid)
        if (row.get("loginIdNorm") or "") == norm:
            continue
        await db.users.update_one({"userId": row["userId"]}, {"$set": {"loginIdNorm": norm}})


async def _ensure_password_plain_if_still_default(db, email, default_pw):
    """If this account still logs in with the known seed password and the owner
    list has no plaintext, copy it so User Accounts is not blank. Never invent a
    password for an account whose hash no longer matches the seed."""
    row = await db.users.find_one({"email": email})
    if not row or (row.get("passwordPlain") or "").strip():
        return
    if verify_password(default_pw, row.get("passwordHash") or ""):
        await db.users.update_one(
            {"userId": row["userId"]},
            {"$set": {"passwordPlain": default_pw}},
        )


def _demo_seed_enabled() -> bool:
    return os.environ.get("SEED_DEMO_USERS", "").strip().lower() in ("1", "true", "yes")


def _dev_or_test_env() -> bool:
    return os.environ.get("ENVIRONMENT", "").strip().lower() in ("test", "dev", "development")


async def seed_users(db):
    await db.users.create_index("email", unique=True)
    owner_email = os.environ.get("OWNER_EMAIL", "owner@euler.com").strip().lower()
    owner_pw_env = (os.environ.get("OWNER_PASSWORD") or "").strip()
    existing = await db.users.find_one({"email": owner_email})
    if not existing:
        owner_deleted = await _is_deleted_account(db, email=owner_email, login_id="owner")
        other_owners = await db.users.count_documents({"role": "owner"})
        if not owner_deleted or other_owners == 0:
            if not owner_pw_env and not _dev_or_test_env() and not _demo_seed_enabled():
                log.critical(
                    "OWNER_PASSWORD is unset; refusing to create an owner with the published default password")
            else:
                owner_pw = owner_pw_env or "euler@123"
                await db.users.insert_one({
                    "userId": str(uuid.uuid4()), "email": owner_email,
                    "loginId": "owner", "loginIdNorm": "owner",
                    "passwordHash": hash_password(owner_pw),
                    "name": "Owner", "role": "owner", "createdAt": datetime.now(timezone.utc).isoformat(),
                })
    else:
        # Never reset an existing owner's password on startup — that would undo
        # Settings → Change password after every deploy/restart.
        # OWNER_RESET_PASSWORD is the explicit recovery: set it on Railway, restart
        # once, then remove it. The marker stops a leftover env from clobbering
        # the next Change-password.
        reset_pw = (os.environ.get("OWNER_RESET_PASSWORD") or "").strip()
        if reset_pw:
            marker = _reset_marker(reset_pw)
            if existing.get("passwordResetEnvMarker") != marker:
                await db.users.update_one(
                    {"userId": existing["userId"]},
                    {"$set": {
                        "passwordHash": hash_password(reset_pw),
                        "passwordResetEnvMarker": marker,
                        "passwordChangedAt": datetime.now(timezone.utc).isoformat(),
                    },
                     "$unset": {"passwordPlain": ""}},
                )
        await _ensure_login_id(db, owner_email, "owner")
    if _demo_seed_enabled():
        demos = [
            ("executive@euler.com", "Executive", "executive", "executive"),
            ("accounts@euler.com", "Accounts", "accounts", "accounts"),
            ("asm@euler.com", "ASM", "asm", "asm"),
            ("rm@euler.com", "RM", "rm", "rm"),
            ("salesgm@euler.com", "Sales GM", "sales_gm", "salesgm"),
            ("oemfinance@euler.com", "OEM Finance", "oem_finance", "oemfinance"),
        ]
        for email, name, role, login_id in demos:
            if await _is_deleted_account(db, email=email, login_id=login_id):
                continue
            if await db.users.find_one({"email": email}):
                continue
            await db.users.insert_one({
                "userId": str(uuid.uuid4()), "email": email,
                "loginId": login_id, "loginIdNorm": login_id,
                "passwordHash": hash_password("euler@123"),
                "name": name, "role": role,
                "createdAt": datetime.now(timezone.utc).isoformat(),
            })
    if not _dev_or_test_env():
        default_count = 0
        async for row in db.users.find({}, {"passwordHash": 1, "passwordPlain": 1}):
            if verify_password("euler@123", row.get("passwordHash") or "") or str(row.get("passwordPlain") or "") == "euler@123":
                default_count += 1
        log.warning("DEFAULT_PASSWORD_ACCOUNTS: %s", default_count)
    await _backfill_login_id_norm(db)
