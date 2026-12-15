import React, { useCallback, useEffect, useState } from "react";
import { MonitorSmartphone, RefreshCw, LogOut, ShieldAlert, History } from "lucide-react";
import { toast } from "sonner";
import { get, del, post, apiErrorMessage } from "../lib/api";
import { fmtDate } from "../lib/format";
import { PageHeader, Table, Badge, Button, Card } from "../components/ui";

const POLL_MS = 2000;

const when = (iso) => {
  if (!iso) return "—";
  const d = String(iso);
  return `${fmtDate(d)} ${d.slice(11, 19) || ""}`.trim();
};

const roleLabel = (role) => {
  const r = String(role || "").toLowerCase();
  if (r === "tl") return "Showroom Admin";
  if (r === "sales_gm") return "Sales GM";
  if (r === "team_lead") return "Team Leader";
  if (r === "oem_finance") return "OEM Finance";
  if (r === "sip_accounts") return "SIP Accounts";
  if (r === "crm") return "CRM";
  return role || "—";
};

const presenceBadge = (presence, deleted) => {
  if (deleted) {
    return <Badge tone="bg-rose-50 text-rose-800 ring-rose-600/20">Deleted</Badge>;
  }
  if (presence === "online") {
    return <Badge tone="bg-emerald-50 text-emerald-800 ring-emerald-600/20">Online</Badge>;
  }
  if (presence === "signed_in") {
    return <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">Signed in</Badge>;
  }
  if (presence === "signed_out") {
    return <Badge tone="bg-slate-100 text-slate-600 ring-slate-500/20">Signed out</Badge>;
  }
  return <Badge tone="bg-slate-100 text-slate-600 ring-slate-500/20">Offline</Badge>;
};

export default function LoginDevices() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState("");
  const [showHistory, setShowHistory] = useState(true);

  const load = useCallback((quiet = false) => {
    return get("/auth/sessions/all")
      .then(setData)
      .catch((e) => {
        if (!quiet) {
          setData(null);
          toast.error(apiErrorMessage(e, "Could not load login devices"));
        }
      });
  }, []);

  useEffect(() => { load(); }, [load]);

  // Near-realtime: refresh while this page is open so a fresh sign-in appears Online.
  useEffect(() => {
    const id = window.setInterval(() => load(true), POLL_MS);
    const onFocus = () => load(true);
    window.addEventListener("focus", onFocus);
    return () => {
      window.clearInterval(id);
      window.removeEventListener("focus", onFocus);
    };
  }, [load]);

  const kickSession = async (sessionId) => {
    if (!window.confirm("End this device session now? That phone or browser will be signed out on the next request.")) {
      return;
    }
    setBusy(sessionId);
    try {
      await del(`/auth/sessions/${sessionId}`);
      toast.success("Device signed out");
      await load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not end session"));
    } finally {
      setBusy("");
    }
  };

  const kickAllForUser = async (account) => {
    if (!window.confirm(
      `Sign out every device for ${account.name || account.loginId || account.userId}? `
      + `They must sign in again with the password.`,
    )) {
      return;
    }
    setBusy(account.userId);
    try {
      await post(`/auth/users/${account.userId}/sessions/revoke-all`, {});
      toast.success(`All devices ended for ${account.name || account.loginId}`);
      await load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not end sessions"));
    } finally {
      setBusy("");
    }
  };

  const accounts = data?.accounts || [];
  const rows = accounts.flatMap((a) => {
    const live = a.sessions || [];
    const history = showHistory ? (a.history || []) : [];
    const base = {
      userId: a.userId,
      accountName: a.name,
      accountLoginId: a.loginId,
      accountEmail: a.email,
      accountRole: a.role,
      multiDevice: a.multiDevice,
      sessionCount: a.sessionCount,
      accountPresence: a.presence,
      deleted: !!a.deleted,
      deletedAt: a.deletedAt || "",
      lastLoginAt: a.lastLoginAt,
      lastLoginLabel: a.lastLoginLabel,
      lastLoginIp: a.lastLoginIp,
    };
    if (!live.length && !history.length) {
      return [{
        ...base,
        rowKey: `user-${a.userId}`,
        kind: a.deleted ? "deleted" : "offline",
        signedIn: false,
        presence: "offline",
        sessionId: "",
        label: a.lastLoginLabel || "",
        ip: a.lastLoginIp || "",
        userAgent: a.lastLoginUserAgent || "",
        lastSeenAt: a.lastLoginAt || "",
        createdAt: "",
        revokedAt: "",
      }];
    }
    const liveRows = live.map((s) => ({
      ...base,
      ...s,
      rowKey: `live-${s.sessionId}`,
      kind: "live",
      signedIn: true,
    }));
    const histRows = history.map((s) => ({
      ...base,
      ...s,
      rowKey: `hist-${s.sessionId}`,
      kind: "history",
      signedIn: false,
      multiDevice: false,
    }));
    return [...liveRows, ...histRows];
  });

  return (
    <div data-testid="login-devices-page">
      <PageHeader
        title="Login Devices"
        subtitle="Owner · every Settings login — live devices and past sign-ins, refreshed every few seconds"
        actions={(
          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              data-testid="toggle-login-history"
              onClick={() => setShowHistory((v) => !v)}
            >
              <History size={15} /> {showHistory ? "Hide past" : "Show past"}
            </Button>
            <Button data-testid="refresh-login-devices" onClick={() => load()}>
              <RefreshCw size={15} /> Refresh
            </Button>
          </div>
        )}
      />

      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 mb-5">
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">All logins</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.userCount ?? data?.accountCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Online now</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.onlineCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Signed in</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.signedInCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Live devices</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.sessionCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Multi-device</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.multiDeviceCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Deleted logins</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.deletedCount ?? "—"}</div>
        </Card>
      </div>

      <Card className="p-3 mb-4 flex items-start gap-2">
        <ShieldAlert size={18} className="text-amber-600 mt-0.5 shrink-0" />
        <div className="text-xs text-ink-soft leading-relaxed">
          Online = this phone used the app in the last 5 minutes (staff mobiles ping every few seconds).
          Signed in = still logged in but idle. Past = signed out or kicked.
          Deleted = Settings login removed — leftover device rows are cleared automatically; they cannot stay Online.
          {data?.orphansPurged ? ` · Cleared ${data.orphansPurged} leftover device(s)` : ""}
          {data?.polledAt ? ` · Updated ${when(data.polledAt)}` : ""}
        </div>
      </Card>

      <Table
        rowKey="rowKey"
        empty="No User Accounts logins yet — create them in Settings"
        rows={rows}
        columns={[
          {
            key: "accountName",
            label: "Login",
            render: (r) => (
              <div className="text-sm">
                <div className="font-semibold text-ink">{r.accountName || r.name || "—"}</div>
                <div className="text-xs text-ink-faint">
                  {r.accountLoginId || r.loginId || r.accountEmail || r.email || "—"}
                  {" · "}
                  {roleLabel(r.accountRole || r.role)}
                </div>
              </div>
            ),
          },
          {
            key: "label",
            label: "Device / where",
            render: (r) => {
              const label = r.label || r.lastLoginLabel || "";
              const ip = r.ip || r.lastLoginIp || "";
              const ua = r.userAgent || "";
              if (r.kind === "deleted" || r.deleted) {
                return <div className="text-sm text-ink-soft">Account deleted — not signed in</div>;
              }
              if (!label && !ip && r.kind === "offline") {
                return <div className="text-sm text-ink-soft">No sign-in recorded yet</div>;
              }
              return (
                <div className="text-sm">
                  <div className="flex items-center gap-1.5 font-medium">
                    <MonitorSmartphone size={14} className="text-ink-faint" />
                    {label || "Unknown device"}
                  </div>
                  <div className="text-xs text-ink-faint mt-0.5">
                    {ip || "No IP"}
                    {ua ? ` · ${ua.slice(0, 48)}` : ""}
                  </div>
                </div>
              );
            },
          },
          {
            key: "presence",
            label: "Status",
            render: (r) => (
              <div className="space-y-1">
                {presenceBadge(r.presence || r.accountPresence || "offline", r.deleted)}
                {r.multiDevice && r.kind === "live" ? (
                  <div><Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">{r.sessionCount} devices</Badge></div>
                ) : null}
              </div>
            ),
          },
          {
            key: "lastSeenAt",
            label: "When",
            render: (r) => {
              if (r.kind === "deleted" || r.deleted) {
                return (
                  <div className="text-xs">
                    <div>Deleted {when(r.deletedAt || r.lastLoginAt || r.lastSeenAt)}</div>
                  </div>
                );
              }
              if (r.kind === "history") {
                return (
                  <div className="text-xs">
                    <div>Last seen {when(r.lastSeenAt)}</div>
                    <div className="text-ink-faint">Signed in {when(r.createdAt)}</div>
                    <div className="text-ink-faint">Ended {when(r.revokedAt)}</div>
                  </div>
                );
              }
              if (r.kind === "live") {
                return (
                  <div className="text-xs">
                    <div>Last seen {when(r.lastSeenAt)}</div>
                    <div className="text-ink-faint">Signed in {when(r.createdAt)}</div>
                  </div>
                );
              }
              return (
                <div className="text-xs">
                  <div>Last login {when(r.lastLoginAt || r.lastSeenAt)}</div>
                </div>
              );
            },
          },
          {
            key: "actions",
            label: "",
            render: (r) => (
              <div className="flex flex-wrap gap-2 justify-end">
                {r.kind === "live" && r.sessionId ? (
                  <Button
                    variant="secondary"
                    data-testid={`kick-session-${r.sessionId}`}
                    disabled={busy === r.sessionId || busy === r.userId}
                    onClick={() => kickSession(r.sessionId)}
                  >
                    <LogOut size={14} /> End device
                  </Button>
                ) : null}
                {r.kind === "live" && r.multiDevice ? (
                  <Button
                    variant="secondary"
                    data-testid={`kick-all-${r.userId}`}
                    disabled={busy === r.userId}
                    onClick={() => kickAllForUser({
                      userId: r.userId,
                      name: r.accountName || r.name,
                      loginId: r.accountLoginId || r.loginId,
                    })}
                  >
                    End all for login
                  </Button>
                ) : null}
              </div>
            ),
          },
        ]}
      />
    </div>
  );
}
