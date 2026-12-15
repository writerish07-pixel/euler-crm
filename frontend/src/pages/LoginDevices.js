import React, { useCallback, useEffect, useState } from "react";
import { MonitorSmartphone, RefreshCw, LogOut, ShieldAlert } from "lucide-react";
import { toast } from "sonner";
import { get, del, post, apiErrorMessage } from "../lib/api";
import { fmtDate } from "../lib/format";
import { PageHeader, Table, Badge, Button, Card } from "../components/ui";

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

export default function LoginDevices() {
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(() => {
    return get("/auth/sessions/all")
      .then(setData)
      .catch((e) => {
        setData(null);
        toast.error(apiErrorMessage(e, "Could not load login devices"));
      });
  }, []);

  useEffect(() => { load(); }, [load]);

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
  // One row per account; signed-in people expand to one row per device so every
  // Settings login shows up even when nobody is on that phone yet.
  const rows = accounts.flatMap((a) => {
    const sessions = a.sessions || [];
    if (!sessions.length) {
      return [{
        rowKey: `user-${a.userId}`,
        userId: a.userId,
        accountName: a.name,
        accountLoginId: a.loginId,
        accountEmail: a.email,
        accountRole: a.role,
        multiDevice: false,
        sessionCount: 0,
        signedIn: false,
        sessionId: "",
        label: "",
        ip: "",
        userAgent: "",
        lastSeenAt: "",
        createdAt: "",
      }];
    }
    return sessions.map((s) => ({
      ...s,
      rowKey: s.sessionId || `user-${a.userId}`,
      accountName: a.name,
      accountLoginId: a.loginId,
      accountEmail: a.email,
      accountRole: a.role,
      multiDevice: a.multiDevice,
      sessionCount: a.sessionCount,
      signedIn: true,
    }));
  });

  return (
    <div data-testid="login-devices-page">
      <PageHeader
        title="Login Devices"
        subtitle="Owner · every Settings login and which phones or browsers are signed in on it"
        actions={<Button data-testid="refresh-login-devices" onClick={load}><RefreshCw size={15} /> Refresh</Button>}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">All logins</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.userCount ?? data?.accountCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Signed in now</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.signedInCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Live devices</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.sessionCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Multi-device logins</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.multiDeviceCount ?? "—"}</div>
        </Card>
      </div>

      <Card className="p-3 mb-4 flex items-start gap-2">
        <ShieldAlert size={18} className="text-amber-600 mt-0.5 shrink-0" />
        <div className="text-xs text-ink-soft leading-relaxed">
          Every User Accounts login is listed here — Owner, executive, CRM, accounts, and the rest.
          Devices show after that person signs in. Terminate staff or Remove access also ends every device for them.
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
            label: "Device",
            render: (r) => (
              r.signedIn ? (
                <div className="text-sm">
                  <div className="flex items-center gap-1.5 font-medium">
                    <MonitorSmartphone size={14} className="text-ink-faint" />
                    {r.label || "Unknown device"}
                  </div>
                  <div className="text-xs text-ink-faint mt-0.5">{r.ip || "No IP"} · {(r.userAgent || "").slice(0, 48) || "—"}</div>
                </div>
              ) : (
                <div className="text-sm text-ink-soft">Not signed in</div>
              )
            ),
          },
          {
            key: "multiDevice",
            label: "Devices",
            render: (r) => {
              if (!r.signedIn) return <Badge tone="bg-slate-100 text-slate-600 ring-slate-500/20">Offline</Badge>;
              if (r.multiDevice) {
                return <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">{r.sessionCount} devices</Badge>;
              }
              return <Badge>1 device</Badge>;
            },
          },
          {
            key: "lastSeenAt",
            label: "Last seen",
            render: (r) => (
              r.signedIn ? (
                <div className="text-xs">
                  <div>{when(r.lastSeenAt)}</div>
                  <div className="text-ink-faint">Signed in {when(r.createdAt)}</div>
                </div>
              ) : (
                <span className="text-xs text-ink-faint">—</span>
              )
            ),
          },
          {
            key: "actions",
            label: "",
            render: (r) => (
              <div className="flex flex-wrap gap-2 justify-end">
                {r.signedIn && r.sessionId ? (
                  <Button
                    variant="secondary"
                    data-testid={`kick-session-${r.sessionId}`}
                    disabled={busy === r.sessionId || busy === r.userId}
                    onClick={() => kickSession(r.sessionId)}
                  >
                    <LogOut size={14} /> End device
                  </Button>
                ) : null}
                {r.signedIn && r.multiDevice ? (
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
