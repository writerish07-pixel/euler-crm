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
        "/api/reports/oem-finance",
        # Counts + finance totals for a month/year. No contacts, no dealer commercials.
        "/api/reports/oem-monthly",
    ),
    # Family SIP Balance cash log — another organisation. No CRM desks.
    "sip_accounts": (
        "/api/auth/me",
        "/api/auth/change-password",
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


def create_token(user):
    payload = {
        "sub": user["userId"], "email": user.get("email") or "", "role": user["role"],
        "name": user.get("name", ""), "exp": datetime.now(timezone.utc) + timedelta(days=7),
        "type": "access",
    }
    return jwt.encode(payload, _secret(), algorithm=JWT_ALGORITHM)


def decode_token(token):
    try:
        return jwt.decode(token, _secret(), algorithms=[JWT_ALGORITHM])
    except jwt.ExpiredSignatureError:
        raise HTTPException(401, "Token expired")
    except jwt.InvalidTokenError:
        raise HTTPException(401, "Invalid token")


class LoginIn(BaseModel):
    email: str
    password: str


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
    async def login(body: LoginIn):
        # The field is still called `email` so existing clients keep working, but
        # it now accepts a login ID or the person's unique name too.
        try:
            user = await find_user_for_login(db, body.email)
            if not user or not password_matches(body.password, user):
                raise HTTPException(401, "Invalid user ID or password")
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
            token = create_token(user)
            return {"token": token, "user": await _with_service_access(db, _public_session_user(user))}
        except HTTPException:
            raise
        except Exception:
            log.exception("login failed")
            raise HTTPException(
                500, "Could not sign in. Ask the owner to reset this password in Settings.")

    @router.get("/me")
    async def me(user=Depends(current_user)):
        return await _with_service_access(db, user)

    @router.post("/change-password")
    async def change_password(body: ChangePasswordIn, user=Depends(current_user)):
        """Any logged-in user can change their own password.

        Stores the new plaintext on the user row so the owner User Accounts
        Password column is overwritten with whatever they just chose. Wrong
        current password is 400 (form error), not 401 — 401 would look like a
        dead session and the browser would dump them at login.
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
        return {"ok": True, "message": "Password updated"}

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
        return {"ok": True, "userId": user_id, "password": pw}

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
    for key in _tombstone_keys(row):
        await db[DELETED_USERS].update_one(
            {"key": key},
            {"$set": {
                "key": key,
                "email": str((row or {}).get("email") or "").strip().lower(),
                "loginId": (row or {}).get("loginId") or "",
                "userId": (row or {}).get("userId") or "",
                "deletedAt": now,
            }},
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
