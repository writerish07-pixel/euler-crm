import React, { createContext, useContext, useEffect, useState } from "react";
import { api, post } from "../lib/api";
import {
  readStoredToken,
  writeStoredToken,
  clearStoredToken,
  jwtExpired,
  readCachedUser,
  writeCachedUser,
  clearCachedUser,
  isTransientAuthError,
  bootAuthUser,
} from "../lib/authStorage";
import { readDeviceSession } from "../lib/deviceSession";

const AuthCtx = createContext(null);
export const useAuth = () => useContext(AuthCtx);

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => bootAuthUser());
  const [sessionError, setSessionError] = useState("");

  const applyUser = (next) => {
    if (next && next.token) {
      writeStoredToken(next.token);
    }
    const clean = next ? { ...next } : next;
    if (clean) {
      delete clean.token;
      delete clean.sessionUpgraded;
    }
    setUser(clean);
    if (clean) writeCachedUser(clean);
    else clearCachedUser();
  };

  useEffect(() => {
    let live = true;
    const token = readStoredToken();
    if (!token || jwtExpired(token)) {
      if (token) clearStoredToken();
      else clearCachedUser();
      if (live) applyUser(null);
      return () => { live = false; };
    }

    const refresh = async () => {
      for (let attempt = 0; attempt < 4 && live; attempt += 1) {
        try {
          const r = await api.get("/auth/me", { timeout: 12000 });
          if (!live) return;
          // A login that landed while this request was in flight keeps its token.
          if (readStoredToken() && readStoredToken() !== token) return;
          applyUser(r.data);
          setSessionError("");
          return;
        } catch (err) {
          if (!live) return;
          if (isTransientAuthError(err) && attempt < 3) {
            await new Promise((ok) => setTimeout(ok, 400 * (attempt + 1)));
            continue;
          }
          if (readStoredToken() !== token) return;
          const cached = readCachedUser();
          if (cached) {
            // OPPO/vivo abort /auth/me on pull-to-refresh. Keep the shell.
            setUser((cur) => (cur === undefined ? cached : cur));
            setSessionError("Could not refresh the session. Tap retry, or pull down again.");
            return;
          }
          clearStoredToken();
          applyUser(null);
          return;
        }
      }
    };
    refresh();

    // If ColorOS never resolves the XHR, do not sit on Loading… forever.
    const watchdog = setTimeout(() => {
      if (!live) return;
      setUser((cur) => {
        if (cur !== undefined) return cur;
        return readCachedUser() || null;
      });
    }, 16000);

    return () => { live = false; clearTimeout(watchdog); };
  }, []);

  // Keep this phone Online on the owner's Login Devices page — every open
  // dashboard (exec / CRM / accounts on mobile) pings while the tab is visible.
  useEffect(() => {
    if (!user) return undefined;
    let stopped = false;
    const beat = () => {
      if (stopped || document.visibilityState === "hidden") return;
      if (!readStoredToken() || jwtExpired(readStoredToken())) return;
      post("/auth/sessions/heartbeat", readDeviceSession())
        .then((res) => {
          if (res?.token) writeStoredToken(res.token);
        })
        .catch(() => {});
    };
    beat();
    const id = window.setInterval(beat, 20000);
    const onVis = () => { if (document.visibilityState === "visible") beat(); };
    document.addEventListener("visibilitychange", onVis);
    window.addEventListener("focus", beat);
    return () => {
      stopped = true;
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
      window.removeEventListener("focus", beat);
    };
  }, [user?.userId]);

  const login = async (email, password) => {
    const data = await post("/auth/login", { email, password, device: readDeviceSession() });
    writeStoredToken(data.token);
    applyUser(data.user);
    setSessionError("");
    // Immediate presence ping so the owner page flips Online without waiting.
    post("/auth/sessions/heartbeat", readDeviceSession()).catch(() => {});
    return data.user;
  };

  const retrySession = () => {
    setSessionError("");
    const token = readStoredToken();
    if (!token) {
      applyUser(null);
      return;
    }
    setUser((cur) => cur ?? readCachedUser() ?? undefined);
    api.get("/auth/me", { timeout: 12000 })
      .then((r) => { applyUser(r.data); setSessionError(""); })
      .catch((err) => {
        if (isTransientAuthError(err) && readCachedUser()) {
          setSessionError("Still cannot reach the server.");
          return;
        }
        clearStoredToken();
        applyUser(null);
      });
  };

  const logout = () => {
    // Best-effort: end this device on the server so Login Devices drops it.
    post("/auth/logout", {}).catch(() => {});
    clearStoredToken();
    applyUser(null);
    window.location.href = "/login";
  };

  const role = user?.role || "";
  return (
    <AuthCtx.Provider value={{
      user,
      login,
      logout,
      retrySession,
      sessionError,
      isOwner: role === "owner",
      // Dealer margin / retained / earnings — owner desk only. Not GM, TL, exec.
      canSeeOwnerCommercials: role === "owner",
      isAccounts: role === "accounts",
      isExecutive: role === "executive",
      // WhatsApp desk. Not sales staff: no lead register, payments desk, or approvals.
      isCrm: role === "crm",
      isSalesGm: role === "sales_gm",
      isAsm: role === "asm",
      isRm: role === "rm",
      isField: role === "asm" || role === "rm",
      // The OEM's finance desk — an OUTSIDE party. One read-only report and
      // nothing else; the API denies every other route to this role.
      isOemFinance: role === "oem_finance",
      // Family SIP cash log — another organisation. Not Euler CRM Accounts.
      isSipAccounts: role === "sip_accounts",
      isTl: role === "tl",
      isShowroomAdmin: role === "tl",
      isTeamLead: role === "team_lead",
      isSalesStaff: role === "owner" || role === "sales_gm" || role === "tl" || role === "team_lead" || role === "executive",
      isMoneyDesk: role === "owner" || role === "tl" || role === "accounts",
      // Price, scheme, delivery, close and cancel — the steps an executive hands
      // over. Customer payments after booking stay with the executive.
      // Mirrors DEAL_DESK_ROLES on the API.
      canEditCommercials: role === "owner" || role === "sales_gm" || role === "tl" || role === "team_lead",
      canManageShowroom: role === "owner" || role === "sales_gm" || role === "tl",
      canManageStaff: role === "owner" || role === "sales_gm" || role === "tl",
      // ASM/RM / Sales GM may view Finance Register (disbursed vs remaining); writes stay money-desk.
      canViewFinance: role === "owner" || role === "sales_gm" || role === "tl" || role === "team_lead" || role === "executive"
        || role === "accounts" || role === "asm" || role === "rm",
      canApproveLeads: role === "owner" || role === "sales_gm",
      canEditLeadSplit: role === "owner" || role === "sales_gm",
      canViewMonthly: role === "owner" || role === "sales_gm" || role === "tl" || role === "team_lead" || role === "accounts"
        || role === "executive" || role === "asm" || role === "rm",
      canExport: role === "owner" || role === "sales_gm" || role === "tl",
      // Match OEM debit notes to the scheme register. Not payments.
      canMatchOemClaims: role === "owner" || role === "tl" || role === "accounts" || role === "sales_gm",
      // Pull the Euler claim mirror. Accounts does not.
      canSyncOemClaims: role === "owner" || role === "tl" || role === "sales_gm",
    }}>
      {children}
    </AuthCtx.Provider>
  );
}
