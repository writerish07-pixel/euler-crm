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
  const rows = accounts.flatMap((a) => (a.sessions || []).map((s) => ({
    ...s,
    accountName: a.name,
    accountLoginId: a.loginId,
    accountRole: a.role,
    multiDevice: a.multiDevice,
    sessionCount: a.sessionCount,
  })));

  return (
    <div data-testid="login-devices-page">
      <PageHeader
        title="Login Devices"
        subtitle="Owner · every phone or browser currently signed in — kick one device or an entire login"
        actions={<Button data-testid="refresh-login-devices" onClick={load}><RefreshCw size={15} /> Refresh</Button>}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Live devices</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.sessionCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Logins in use</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.accountCount ?? "—"}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xs text-ink-faint uppercase tracking-wide">Multi-device logins</div>
          <div className="font-heading text-2xl font-extrabold text-ink mt-1">{data?.multiDeviceCount ?? "—"}</div>
        </Card>
        <Card className="p-4 flex items-start gap-2">
          <ShieldAlert size={18} className="text-amber-600 mt-0.5 shrink-0" />
          <div className="text-xs text-ink-soft leading-relaxed">
            Terminating staff or removing a Settings login also ends every device for that person.
            Sessions appear here after each sign-in.
          </div>
        </Card>
      </div>

      <Table
        rowKey="sessionId"
        empty="No live sessions yet — they appear the next time someone signs in"
        rows={rows}
        columns={[
          {
            key: "accountName",
            label: "Login",
            render: (r) => (
              <div className="text-sm">
                <div className="font-semibold text-ink">{r.accountName || r.name || "—"}</div>
                <div className="text-xs text-ink-faint">
                  {r.accountLoginId || r.loginId || r.email || "—"} · {r.accountRole || r.role}
                </div>
              </div>
            ),
          },
          {
            key: "label",
            label: "Device",
            render: (r) => (
              <div className="text-sm">
                <div className="flex items-center gap-1.5 font-medium">
                  <MonitorSmartphone size={14} className="text-ink-faint" />
                  {r.label || "Unknown device"}
                </div>
                <div className="text-xs text-ink-faint mt-0.5">{r.ip || "No IP"} · {(r.userAgent || "").slice(0, 48) || "—"}</div>
              </div>
            ),
          },
          {
            key: "multiDevice",
            label: "Devices",
            render: (r) => (
              r.multiDevice
                ? <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">{r.sessionCount} devices</Badge>
                : <Badge>1 device</Badge>
            ),
          },
          {
            key: "lastSeenAt",
            label: "Last seen",
            render: (r) => (
              <div className="text-xs">
                <div>{when(r.lastSeenAt)}</div>
                <div className="text-ink-faint">Signed in {when(r.createdAt)}</div>
              </div>
            ),
          },
          {
            key: "actions",
            label: "",
            render: (r) => (
              <div className="flex flex-wrap gap-2 justify-end">
                <Button
                  variant="secondary"
                  data-testid={`kick-session-${r.sessionId}`}
                  disabled={busy === r.sessionId || busy === r.userId}
                  onClick={() => kickSession(r.sessionId)}
                >
                  <LogOut size={14} /> End device
                </Button>
                {r.multiDevice ? (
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
