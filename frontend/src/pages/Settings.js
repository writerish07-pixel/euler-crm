import React, { useEffect, useState, useCallback } from "react";
import { UserPlus, Trash2, CheckCircle2, XCircle, ExternalLink, Copy, RefreshCcw, Plus, ListPlus, KeyRound, MessageCircle, Ban, Users, Warehouse, PhoneCall, Archive } from "lucide-react";
import { toast } from "sonner";
import { get, post, del, put, api, apiErrorMessage } from "../lib/api";
import { useAuth } from "../context/AuthContext";
import { fmtWhen } from "../lib/format";
import { PageHeader, Card, Button, Field, Input, Select, Badge, Table } from "../components/ui";
import ChangePasswordCard from "../components/ChangePasswordCard";

const MASTER_LIST_CATEGORIES = [
  ["executives", "Executives"],
  ["financers", "Financers"],
  ["leadSources", "Lead Sources"],
  ["priorities", "Priorities"],
  ["activityTypes", "Activity Types"],
];

export default function Settings() {
  const { isOwner, user, isOemFinance, isSipAccounts, isCrm } = useAuth();
  const [users, setUsers] = useState([]);
  const [gs, setGs] = useState(null);
  const [form, setForm] = useState({ email: "", password: "", name: "", role: "executive", loginId: "", staffId: "" });
  const [staff, setStaff] = useState([]);
  const [backfilling, setBackfilling] = useState(false);
  const [ensuringOem, setEnsuringOem] = useState(false);
  const [ensuringIns, setEnsuringIns] = useState(false);
  const [ensuringCancel, setEnsuringCancel] = useState(false);
  const [ensuringCommercial, setEnsuringCommercial] = useState(false);
  const [ensuringClaimOem, setEnsuringClaimOem] = useState(false);

  const loadUsers = useCallback(() => {
    if (!isOwner) return Promise.resolve();
    return get("/auth/users").then(setUsers).catch(() => {});
  }, [isOwner]);
  useEffect(() => {
    loadUsers();
    if (isOwner) get("/staff").then(setStaff).catch(() => setStaff([]));
    if (isOwner) get("/integrations/gsheets").then(setGs).catch(() => {});
  }, [loadUsers, isOemFinance, isSipAccounts, isOwner]);
  useEffect(() => {
    if (!isOwner) return undefined;
    const onFocus = () => loadUsers();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [isOwner, loadUsers]);

  const runBackfill = async () => {
    setBackfilling(true);
    try {
      const r = (await api.post("/integrations/gsheets/backfill", {}, { timeout: 300000 })).data;
      if (r.ok === false && !r.result) {
        toast.error(r.reason || "Sheet not writable yet — grant Editor access first");
        return;
      }
      const tallies = Object.values(r.result || {});
      const appended = tallies.reduce((s, x) => s + (x.appended || 0), 0);
      const updated = tallies.reduce((s, x) => s + (x.updated || 0), 0);
      const failed = Number(r.failed || 0) || tallies.reduce((s, x) => s + (x.failed || 0), 0);
      const added = (r.headersEnsured?.steps || []).flatMap((st) =>
        (st.tabs || []).flatMap((t) => t.added || []));
      const headerNote = added.length ? ` · added columns: ${added.join(", ")}` : "";
      if (failed) {
        const firstErr = tallies.map((x) => (x.errors || [])[0]).filter(Boolean)[0];
        toast.error(`Backfill finished with ${failed} failed write(s)${firstErr ? ` — ${firstErr}` : ""}`);
      } else {
        toast.success(`Backfill done — ${appended} new row(s), ${updated} updated${headerNote}`);
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Backfill failed"));
    } finally { setBackfilling(false); }
  };

  const ensureOemExtraColumns = async () => {
    setEnsuringOem(true);
    try {
      const r = await post("/integrations/gsheets/ensure-oem-extra-columns", {});
      if (r.ok === false) {
        toast.error(r.reason || "Could not update sheet headers");
        return;
      }
      const added = (r.tabs || []).flatMap((t) => t.added || []);
      if (r.changed) {
        toast.success(`OEM Extra Support columns ready${added.length ? ` — added ${added.length} header(s)` : ""}`);
      } else {
        toast.success("OEM Extra Support columns already present on all related tabs");
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Failed to add OEM Extra Support columns"));
    } finally { setEnsuringOem(false); }
  };

  const ensureInsuranceAgentColumns = async () => {
    setEnsuringIns(true);
    try {
      const r = await post("/integrations/gsheets/ensure-insurance-agent-columns", {});
      if (r.ok === false) {
        toast.error(r.reason || "Could not update the Insurance Register header");
        return;
      }
      const added = (r.tabs || []).flatMap((t) => t.added || []);
      if (r.changed) {
        toast.success(`Insurance Register updated — added ${added.join(", ")}`);
      } else {
        toast.success("Insurance Agent columns are already present");
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Failed to add Insurance Agent columns"));
    } finally { setEnsuringIns(false); }
  };

  const ensureCancelColumns = async () => {
    setEnsuringCancel(true);
    try {
      const r = await post("/integrations/gsheets/ensure-cancel-columns", {});
      if (r.ok === false) {
        toast.error(r.reason || "Could not update the Lead Register header");
        return;
      }
      const added = (r.tabs || []).flatMap((t) => t.added || []);
      if (r.changed) {
        toast.success(`Lead Register updated — added ${added.join(", ")}`);
      } else {
        toast.success("Cancellation columns are already present");
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Failed to add Cancellation columns"));
    } finally { setEnsuringCancel(false); }
  };

  const ensureLeadCommercialColumns = async () => {
    setEnsuringCommercial(true);
    try {
      const r = await post("/integrations/gsheets/ensure-lead-commercial-columns", {});
      if (r.ok === false) {
        toast.error(r.reason || "Could not update the Lead Register header");
        return;
      }
      const added = (r.tabs || []).flatMap((t) => t.added || []);
      if (r.changed) {
        toast.success(`Lead Register updated — added ${added.join(", ")}`);
      } else {
        toast.success("TCS / RSA / Exchange columns are already present");
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Failed to add TCS / RSA / Exchange columns"));
    } finally { setEnsuringCommercial(false); }
  };

  const ensureSchemeClaimOemColumns = async () => {
    setEnsuringClaimOem(true);
    try {
      const r = await post("/integrations/gsheets/ensure-scheme-claim-oem-columns", {});
      if (r.ok === false) {
        toast.error(r.reason || "Could not update the Scheme Claim Register header");
        return;
      }
      const added = (r.tabs || []).flatMap((t) => t.added || []);
      if (r.changed) {
        toast.success(`Scheme Claim Register updated — added ${added.join(", ")}`);
      } else {
        toast.success("Euler filing columns are already present on Scheme Claim Register");
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Failed to add Scheme Claim Euler columns"));
    } finally { setEnsuringClaimOem(false); }
  };

  const STAFF_ROLE_TO_LOGIN = {
    executive: "executive", TL: "tl", team_lead: "team_lead", GM: "sales_gm", ASM: "asm", RM: "rm", owner: "owner", accounts: "accounts", crm: "crm",
  };
  const pickStaff = (staffId) => {
    const row = staff.find((s) => s.staffId === staffId);
    if (!row) return setForm((f) => ({ ...f, staffId: "", name: "" }));
    const role = STAFF_ROLE_TO_LOGIN[row.role] || "executive";
    setForm((f) => ({ ...f, staffId, name: row.name, role }));
  };
  const addUser = async () => {
    const outside = form.role === "oem_finance" || form.role === "sip_accounts" || form.role === "crm";
    if (!outside && !form.name) return toast.error("Pick the person from Staff & Reports so leads match their dashboard");
    if (form.role === "oem_finance" && !form.name) return toast.error("Name is required for the OEM finance login");
    if (form.role === "sip_accounts" && !form.name) return toast.error("Name is required for the SIP Accounts login");
    if (form.role === "crm" && !form.name) return toast.error("Name is required for a CRM login — bookings are assigned to that name");
    if (!form.password) return toast.error("Password is required");
    if (!form.loginId && !form.email) return toast.error("User ID is required when email is left blank");
    try {
      await post("/auth/users", {
        email: form.email || undefined,
        password: form.password,
        name: form.name,
        role: form.role,
        loginId: form.loginId,
      });
      toast.success(form.role === "sip_accounts"
        ? "SIP Accounts login created — they only see the SIP cash log"
        : "User created");
      setForm({ email: "", password: "", name: "", role: "executive", loginId: "", staffId: "" });
      loadUsers();
    } catch (e) { toast.error(apiErrorMessage(e, "Failed")); }
  };
  const removeUser = async (row) => {
    const label = row?.name || row?.loginId || row?.email || "this login";
    const ok = window.confirm(
      `Remove access for ${label}?\n\nThey will not be able to sign in or keep using Euler CRM. `
      + `This only deletes the login — use Staff & Reports terminate if their leads should move to Showroom Admin.`);
    if (!ok) return;
    try {
      await del(`/auth/users/${row.userId}`);
      toast.success(`Access removed · ${label}`);
      loadUsers();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not remove access"));
    }
  };

  const shareUrl = `${window.location.origin}/share`;

  return (
    <div>
      <PageHeader title="Settings" subtitle="Users, integrations & sharing" />

      <ChangePasswordCard onSaved={isOwner ? loadUsers : undefined} />

      {/* Outside party: password only. Everything below is dealership business. */}
      {isOemFinance && (
        <p className="text-sm text-ink-faint">
          This account can open the Retail Finance report, a monthly volume snapshot, and change its own password.
        </p>
      )}
      {isSipAccounts && (
        <p className="text-sm text-ink-faint" data-testid="sip-settings-note">
          SIP Accounts (outside org) can change password here only. Use the SIP cash log for balances and deposits — not the Euler CRM Accounts desk.
        </p>
      )}
      {isCrm && (
        <p className="text-sm text-ink-faint" data-testid="crm-settings-note">
          CRM can change its own password here. WhatsApp and converted bookings are on the CRM desk.
        </p>
      )}
      {!isOemFinance && !isSipAccounts && !isCrm && (
      <>
      {isOwner && <BotspaceCard />}
      {isOwner && <ExotelCard />}
      {isOwner && <CoulsonCard />}

      {isOwner && (
      <>
      <Card className="p-5 mb-6" data-testid="gsheet-sync-card">
        <div className="flex items-center gap-2 mb-3">
          <h3 className="font-heading font-bold text-ink">Google Sheet Sync</h3>
          {gs && <Badge tone={gs.enabled ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20" : "bg-amber-50 text-amber-700 ring-amber-600/20"}>{gs.enabled ? "Connected" : "Not configured"}</Badge>}
        </div>
        {gs && (
          <div className="text-sm text-ink-soft space-y-1">
            <div className="flex items-center gap-2">{gs.enabled ? <CheckCircle2 size={15} className="text-emerald-500" /> : <XCircle size={15} className="text-amber-500" />}<span>{gs.reason}</span></div>
            <div>Spreadsheet: <a href={`https://docs.google.com/spreadsheets/d/${gs.spreadsheetId}/edit`} target="_blank" rel="noreferrer" className="text-cobalt inline-flex items-center gap-1">Euler Master <ExternalLink size={12} /></a></div>
            {gs.email && <div>Service account: <span className="font-mono text-xs break-all">{gs.email}</span></div>}
            {!gs.enabled && gs.canRead && gs.canWrite === false && (
              <div className="text-xs text-ink mt-2 bg-amber-50 rounded-lg p-3 ring-1 ring-amber-200">
                The sheet is shared as <b>Viewer</b>. Open your Euler Master sheet → <b>Share</b> → find <span className="font-mono">{gs.email}</span> → change its access to <b>Editor</b>. Sync then writes Scheme Claim Register rows in the background.
              </div>
            )}
            {!gs.enabled && !gs.canRead && (
              <div className="text-xs text-ink-faint mt-2 bg-amber-50 rounded-lg p-3 ring-1 ring-amber-200">
                On Railway set <span className="font-mono">GSHEET_CREDENTIALS_JSON</span> to the full service-account JSON
                (and remove a bad <span className="font-mono">GSHEET_CREDENTIALS_PATH</span>). Or place the key file at{" "}
                <span className="font-mono">/app/backend/gsheets_credentials.json</span>. Share the Euler Master sheet
                with the service account email as <b>Editor</b>.
              </div>
            )}
            {gs.enabled && (
              <div className="text-xs text-emerald-700 mt-2 bg-emerald-50 rounded-lg p-3 ring-1 ring-emerald-200">
                Live — only Scheme Claim Register writes to Euler Master. Other registers stay in the app so desk saves stay fast.
              </div>
            )}
            {isOwner && (
              <div className="pt-2 space-y-2">
                <div>
                  <Button variant="secondary" data-testid="ensure-oem-extra-cols-btn"
                    onClick={ensureOemExtraColumns} disabled={ensuringOem || !gs?.enabled}>
                    <ListPlus size={14} /> {ensuringOem ? "Adding columns…" : "Add OEM Extra Support columns"}
                  </Button>
                  <span className="text-xs text-ink-faint ml-2">
                    Places Received / Retained before Dealer Earnings (total last) on Lead Register & Dealer Earnings; creates OEM Extra Support Register if missing
                  </span>
                </div>
                <div>
                  <Button variant="secondary" data-testid="ensure-insurance-agent-cols-btn"
                    onClick={ensureInsuranceAgentColumns} disabled={ensuringIns || !gs?.enabled}>
                    <ListPlus size={14} /> {ensuringIns ? "Adding columns…" : "Add Insurance Agent columns"}
                  </Button>
                  <span className="text-xs text-ink-faint ml-2">
                    Adds "Insurance Agent" to the Lead Register (beside Insurer Name), and Insurance Agent / Rate Source / Last Payout Date to the Insurance Register. Append-only — safe to run twice
                  </span>
                </div>
                <div>
                  <Button variant="secondary" data-testid="ensure-cancel-cols-btn"
                    onClick={ensureCancelColumns} disabled={ensuringCancel || !gs?.enabled}>
                    <ListPlus size={14} /> {ensuringCancel ? "Adding columns…" : "Add Cancellation columns"}
                  </Button>
                  <span className="text-xs text-ink-faint ml-2">
                    Adds Cancel Count / Last Cancel Date / Last Cancel Reason / Last Cancel Stage / Revive On to the Lead Register. Append-only — safe to run twice
                  </span>
                </div>
                <div>
                  <Button variant="secondary" data-testid="ensure-lead-commercial-cols-btn"
                    onClick={ensureLeadCommercialColumns} disabled={ensuringCommercial || !gs?.enabled}>
                    <ListPlus size={14} /> {ensuringCommercial ? "Adding columns…" : "Add TCS / RSA / Exchange columns"}
                  </Button>
                  <span className="text-xs text-ink-faint ml-2">
                    Adds RSA / AMC, TCS, TCS Applicable, TCS Base, Insurance Arranged By, Final Exchange Value, Scheme As Of, Deal Cancelled to the Lead Register. Append-only — Backfill also adds these
                  </span>
                </div>
                <div>
                  <Button variant="secondary" data-testid="ensure-scheme-claim-oem-cols-btn"
                    onClick={ensureSchemeClaimOemColumns} disabled={ensuringClaimOem || !gs?.enabled}>
                    <ListPlus size={14} /> {ensuringClaimOem ? "Adding columns…" : "Add Scheme Claim Euler columns"}
                  </Button>
                  <span className="text-xs text-ink-faint ml-2">
                    Adds Chassis Number, Invoice Number, In Euler, Euler Status, Euler Stage on Scheme Claim Register. Claim Reference Number already exists and holds the Coulson debit-note number. Append-only — Backfill also adds these
                  </span>
                </div>
                <div>
                  <Button variant="secondary" data-testid="backfill-btn" onClick={runBackfill} disabled={backfilling}>
                    <RefreshCcw size={14} /> {backfilling ? "Backfilling…" : "Backfill existing data to sheet"}
                  </Button>
                    <span className="text-xs text-ink-faint ml-2">Pushes Scheme Claim Register only. Lead, booking, payment and other tabs are not updated</span>
                </div>
              </div>
            )}
          </div>
        )}
      </Card>

      <Card className="p-5 mb-6" data-testid="share-board-card">
        <h3 className="font-heading font-bold text-ink mb-3">Company Share Board</h3>
        <p className="text-sm text-ink-soft mb-3">A public, read-only board for company people — active bookings & monthly retail only. No customer or staff data.</p>
        <div className="flex items-center gap-2">
          <Input readOnly value={shareUrl} className="font-mono text-xs" />
          <Button variant="secondary" onClick={() => { navigator.clipboard.writeText(shareUrl); toast.success("Link copied"); }}><Copy size={14} /> Copy</Button>
          <a href={shareUrl} target="_blank" rel="noreferrer"><Button variant="secondary"><ExternalLink size={14} /> Open</Button></a>
        </div>
      </Card>
      </>
      )}

      {isOwner && <DocumentStorageCard />}

      {isOwner && <CancelReasonsCard />}

      {isOwner && <MastersListCard gsEnabled={gs?.enabled} />}

      {isOwner && (
        <Card className="p-5" data-testid="user-accounts-card">
          <div className="flex items-center justify-between gap-3 mb-3">
            <h3 className="font-heading font-bold text-ink">User Accounts <span className="text-xs font-normal text-ink-faint">(Owner only)</span></h3>
            <Button variant="secondary" data-testid="refresh-users-btn" onClick={loadUsers}>
              <RefreshCcw size={14} /> Refresh
            </Button>
          </div>
          <p className="text-sm text-ink-soft mb-3">
            Pick the person from <b>Staff & Reports</b> so the login name matches the
            Executive on existing leads — that is what fills their dashboard.
            Staff sign in with the <b>User ID</b> (or their name if it is unique). Email is optional.
            After they log in they can change their password. If someone cannot
            sign in, use Reset password — the new password is shown once and is
            not stored where this screen can read it back.
            {" "}When someone <b>leaves</b>, use <b>Remove access</b> so they cannot open the app.
            That deletes the login only — terminate them on Staff & Reports to move leads to Showroom Admin.
            {" "}For an <b>OEM Finance</b> or <b>SIP Accounts</b> login type the name — they are outside organisations, not on Staff & Reports.
            {" "}A <b>CRM</b> login also needs a name. Bookings that login converts are assigned to that name.
            {" "}<b>SIP Accounts</b> is separate from Euler CRM <b>Accounts</b> — they only open the Family SIP cash log.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end mb-4">
            <Field label={(form.role === "oem_finance" || form.role === "sip_accounts" || form.role === "crm") ? "Name" : "Name (from Staff)"}>
              {(form.role === "oem_finance" || form.role === "sip_accounts" || form.role === "crm") ? (
                <Input data-testid="new-user-name" value={form.name}
                  placeholder={form.role === "sip_accounts" ? "SIP cash-log contact" : form.role === "crm" ? "CRM desk name" : "OEM finance contact"}
                  onChange={(e) => setForm({ ...form, name: e.target.value, staffId: "" })} />
              ) : staff.filter((s) => String(s.status || "Active").toLowerCase() === "active").length ? (
                <Select data-testid="new-user-staff" value={form.staffId} onChange={(e) => pickStaff(e.target.value)}>
                  <option value="">Select staff…</option>
                  {staff.filter((s) => String(s.status || "Active").toLowerCase() === "active").map((s) => (
                    <option key={s.staffId} value={s.staffId}>{s.name} ({s.role})</option>
                  ))}
                </Select>
              ) : (
                <Input data-testid="new-user-name" value={form.name} placeholder="Add them on Staff & Reports first"
                  onChange={(e) => setForm({ ...form, name: e.target.value })} />
              )}
            </Field>
            <Field label="User ID">
              <Input data-testid="new-user-loginid" value={form.loginId}
                onChange={(e) => setForm({ ...form, loginId: e.target.value })}
                placeholder="e.g. amit" />
            </Field>
            <Field label="Email (optional)"><Input data-testid="new-user-email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="optional" /></Field>
            <Field label="Password"><Input data-testid="new-user-password" value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} /></Field>
            <Field label="Role"><Select data-testid="new-user-role" value={form.role} onChange={(e) => {
              const role = e.target.value;
              setForm((f) => ({
                ...f,
                role,
                ...((role === "oem_finance" || role === "sip_accounts" || role === "crm") ? { staffId: "" } : {}),
              }));
            }}>
              <option value="executive">Executive</option>
              <option value="team_lead">Team Leader (own team + deal desk)</option>
              <option value="tl">Showroom Admin (full desk)</option>
              <option value="sales_gm">Sales GM (showroom sales, no money desk)</option>
              <option value="accounts">Accounts (Euler CRM money desk)</option>
              <option value="asm">ASM</option>
              <option value="rm">RM</option>
              <option value="owner">Owner</option>
              <option value="oem_finance">OEM Finance (read-only, no contacts)</option>
              <option value="sip_accounts">SIP Accounts (outside org · cash log only)</option>
              <option value="crm">CRM (WhatsApp desk)</option>
            </Select></Field>
            <Button data-testid="add-user-btn" onClick={addUser}><UserPlus size={15} /> Add User</Button>
          </div>
          <Table
            rowKey="userId"
            columns={[
              { key: "name", label: "Name", render: (r) => <span className="font-semibold">{r.name || "—"}</span> },
              { key: "loginId", label: "User ID", render: (r) => <LoginIdCell row={r} onSaved={loadUsers} /> },
              { key: "email", label: "Email", mono: true, render: (r) => r.email || <span className="text-ink-faint">—</span> },
              { key: "password", label: "Password", render: (r) => (
                <PasswordCell row={r} onSaved={loadUsers} />
              ) },
              { key: "role", label: "Role", render: (r) => {
                const tone = r.role === "owner"
                  ? "bg-amber-50 text-amber-700 ring-amber-600/20"
                  : r.role === "accounts"
                    ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20"
                    : r.role === "sip_accounts"
                      ? "bg-teal-50 text-teal-800 ring-teal-600/20"
                    : r.role === "sales_gm"
                      ? "bg-violet-50 text-violet-700 ring-violet-600/20"
                    : r.role === "oem_finance"
                      ? "bg-zinc-100 text-zinc-700 ring-zinc-500/20"
                    : r.role === "asm" || r.role === "rm"
                      ? "bg-sky-50 text-sky-700 ring-sky-600/20"
                      : "bg-blue-50 text-blue-700 ring-blue-600/20";
                const label = r.role === "sip_accounts" ? "sip_accounts (SIP cash log)"
                  : r.role === "accounts" ? "accounts (Euler CRM)"
                  : r.role === "crm" ? "CRM"
                    : r.role;
                return <Badge tone={tone}>{label}</Badge>;
              } },
              { key: "act", label: "Access", align: "right", render: (r) => (
                <button
                  type="button"
                  data-testid={`del-user-${r.loginId || r.email || r.userId}`}
                  title="Remove access — they cannot sign in"
                  onClick={() => removeUser(r)}
                  className="inline-flex items-center gap-1 text-red-600 hover:text-red-800 text-xs font-semibold"
                >
                  <Trash2 size={14} /> Remove
                </button>
              ) },
            ]}
            rows={users}
          />
        </Card>
      )}
      </>
      )}
    </div>
  );
}

const REVIVE_MODES = [
  ["now", "Straight back to New"],
  ["days", "After a cool-off"],
  ["never", "Stays cancelled"],
];

/**
 * Cancel reasons, and what each one does to the lead afterwards.
 *
 * The revival policy sits on the reason rather than being one global switch
 * because "postponed purchase" and "bought another brand" deserve opposite
 * treatment. Chasing the second one every third day forever is how a WhatsApp
 * number earns a poor quality rating and loses template access.
 */
function fmtMb(bytes) {
  return `${(Number(bytes || 0) / (1024 * 1024)).toFixed(1)} MB`;
}

/** Shrink KYC / delivery / Tally files uploaded before compression existed. */
function DocumentStorageCard() {
  const [busy, setBusy] = useState(false);
  const [last, setLast] = useState(null);
  const run = async () => {
    setBusy(true);
    let saved = 0;
    let shrunk = 0;
    try {
      // Batches keep each request short; stop when nothing is left.
      for (let i = 0; i < 50; i += 1) {
        const r = await post("/admin/compress-documents?limit=100", {}, { timeout: 120000, retry: false });
        saved += Number(r.bytesSaved || 0);
        shrunk += Number(r.shrunk || 0);
        setLast({ saved, shrunk, remaining: r.remaining });
        if (!r.remaining || !r.processed) break;
      }
      toast.success(`Documents compressed — ${shrunk} file(s) shrunk, ${fmtMb(saved)} saved`);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not compress documents"));
    } finally { setBusy(false); }
  };
  return (
    <Card className="p-5 mb-6" data-testid="doc-storage-card">
      <h3 className="font-heading font-bold text-ink mb-2">Document storage</h3>
      <p className="text-sm text-ink-soft mb-3">
        New uploads are compressed automatically (photos to 1600 px JPEG, scanned PDFs re-packed).
        Run this once to shrink documents uploaded before that. Safe to run again.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" data-testid="compress-docs-btn" onClick={run} disabled={busy}>
          <Archive size={14} /> {busy ? "Compressing…" : "Compress stored documents"}
        </Button>
        {last ? (
          <span className="text-xs text-ink-faint" data-testid="compress-docs-result">
            {last.shrunk} shrunk · {fmtMb(last.saved)} saved{last.remaining ? ` · ${last.remaining} left` : ""}
          </span>
        ) : null}
      </div>
    </Card>
  );
}

function CancelReasonsCard() {
  const [rows, setRows] = useState([]);
  const [form, setForm] = useState({ reason: "", revive: "now", reviveAfterDays: 30 });

  const load = useCallback(() => {
    get("/cancel-reasons").then(setRows).catch(() => toast.error("Could not load cancel reasons"));
  }, []);
  useEffect(() => { load(); }, [load]);

  const add = async () => {
    if (!form.reason.trim()) return toast.error("Reason is required");
    try {
      await post("/cancel-reasons", form);
      toast.success("Cancel reason added");
      setForm({ reason: "", revive: "now", reviveAfterDays: 30 });
      load();
    } catch (e) { toast.error(apiErrorMessage(e, "Could not add reason")); }
  };

  const patch = async (row, changes) => {
    try {
      await put(`/cancel-reasons/${row.reasonId}`, { ...row, ...changes });
      load();
    } catch (e) { toast.error(apiErrorMessage(e, "Could not update")); }
  };

  const remove = async (row) => {
    try {
      await del(`/cancel-reasons/${row.reasonId}`);
      toast.success("Reason removed");
      load();
    } catch (e) { toast.error(apiErrorMessage(e, "Could not remove")); }
  };

  return (
    <Card className="p-5 mb-6" data-testid="cancel-reasons-card">
      <div className="flex items-center gap-2 mb-1">
        <Ban size={16} className="text-rose-600" />
        <h3 className="font-heading font-bold text-ink">Cancel Reasons <span className="text-xs font-normal text-ink-faint">(Owner only)</span></h3>
      </div>
      <p className="text-sm text-ink-soft mb-4">
        Why a customer walked away, and whether the lead comes back. A cancelled lead
        always keeps counting against its executive on the Cancellations report — even
        after it returns to the funnel.
      </p>

      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end mb-4">
        <Field label="Reason">
          <Input data-testid="new-cancel-reason" value={form.reason}
            onChange={(e) => setForm({ ...form, reason: e.target.value })}
            placeholder="e.g. Waiting for subsidy" />
        </Field>
        <Field label="Then what?">
          <Select value={form.revive} onChange={(e) => setForm({ ...form, revive: e.target.value })}>
            {REVIVE_MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </Select>
        </Field>
        <Field label="Cool-off (days)">
          <Input type="number" min="1" value={form.reviveAfterDays}
            disabled={form.revive !== "days"}
            onChange={(e) => setForm({ ...form, reviveAfterDays: Number(e.target.value) })} />
        </Field>
        <Button data-testid="add-cancel-reason-btn" onClick={add}><Plus size={15} /> Add Reason</Button>
      </div>

      <Table
        rowKey="reasonId"
        rows={rows}
        empty="No cancel reasons yet"
        columns={[
          { key: "reason", label: "Reason", render: (r) => <span className="font-semibold">{r.reason}</span> },
          { key: "revive", label: "Then what?", render: (r) => (
            <Select value={r.revive} className="!py-1 text-xs max-w-[12rem]"
              onChange={(e) => patch(r, { revive: e.target.value })}>
              {REVIVE_MODES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </Select>
          ) },
          { key: "reviveAfterDays", label: "Cool-off", align: "right", render: (r) => (
            r.revive === "days"
              ? <Input type="number" min="1" value={r.reviveAfterDays}
                  className="!py-1 text-xs w-20 text-right"
                  onChange={(e) => patch(r, { reviveAfterDays: Number(e.target.value) })} />
              : <span className="text-ink-faint">—</span>
          ) },
          { key: "status", label: "Status", render: (r) => (
            <button onClick={() => patch(r, { status: r.status === "Active" ? "Inactive" : "Active" })}>
              <Badge tone={r.status === "Active"
                ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20"
                : "bg-zinc-100 text-zinc-600 ring-zinc-500/20"}>{r.status}</Badge>
            </button>
          ) },
          { key: "reasonId", label: "", align: "right", render: (r) => (
            <Button variant="ghost" className="!py-1 !px-2" onClick={() => remove(r)}>
              <Trash2 size={14} className="text-red-500" />
            </Button>
          ) },
        ]} />
      <p className="text-xs text-ink-faint mt-3">
        A reason already used on a cancelled lead cannot be deleted — set it Inactive
        instead, so the record of why those leads were lost survives.
      </p>
    </Card>
  );
}

function MastersListCard({ gsEnabled }) {
  const [rows, setRows] = useState([]);
  const [newValue, setNewValue] = useState(() => Object.fromEntries(MASTER_LIST_CATEGORIES.map(([k]) => [k, ""])));
  const load = useCallback(() => get("/masters-list").then(setRows).catch(() => {}), []);
  useEffect(() => { load(); }, [load]);

  const byCategory = (cat) => rows.filter((r) => r.category === cat);

  const addValue = async (cat) => {
    const value = (newValue[cat] || "").trim();
    if (!value) return;
    try {
      await post("/masters-list", { category: cat, value });
      setNewValue((f) => ({ ...f, [cat]: "" }));
      toast.success(`Added to ${cat}`);
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Failed to add"));
    }
  };
  const removeValue = async (id) => {
    try { await del(`/masters-list/${id}`); toast.success("Removed"); load(); }
    catch (e) { toast.error(apiErrorMessage(e, "Failed to remove")); }
  };

  return (
    <Card className="p-5 mb-6">
      <div className="flex items-center gap-2 mb-1">
        <ListPlus size={16} className="text-cobalt" />
        <h3 className="font-heading font-bold text-ink">Master Lists <span className="text-xs font-normal text-ink-faint">(Owner only)</span></h3>
      </div>
      <p className="text-xs text-ink-soft mb-4">
        Executives, Financers, Lead Sources, Priorities & Activity Types shown across the app's dropdowns.
        {gsEnabled ? " Changes sync to the \"Masters\" tab in your Google Sheet." : " Google Sheet sync is not connected — changes stay in the app only."}
      </p>
      <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
        {MASTER_LIST_CATEGORIES.map(([cat, label]) => (
          <div key={cat}>
            <div className="text-xs font-semibold text-ink-soft mb-2">{label}</div>
            <div className="flex flex-wrap gap-2 mb-2 max-h-40 overflow-y-auto overscroll-contain pr-1">
              {byCategory(cat).map((r) => (
                <span key={r.id} data-testid={`master-value-${cat}-${r.value}`}
                  className="inline-flex items-center gap-1.5 text-xs bg-slate-50 ring-1 ring-slate-200 rounded-full px-2.5 py-1">
                  {r.value}
                  <button onClick={() => removeValue(r.id)} className="text-red-400 hover:text-red-600"><Trash2 size={12} /></button>
                </span>
              ))}
              {!byCategory(cat).length && <span className="text-xs text-ink-faint">None yet</span>}
            </div>
            <div className="flex gap-2">
              <Input data-testid={`master-add-${cat}`} placeholder={`Add ${label.toLowerCase()}…`}
                value={newValue[cat]} onChange={(e) => setNewValue((f) => ({ ...f, [cat]: e.target.value }))}
                onKeyDown={(e) => e.key === "Enter" && addValue(cat)} className="!py-1.5 text-sm" />
              <Button variant="secondary" className="!py-1.5 !px-2.5" onClick={() => addValue(cat)}><Plus size={14} /></Button>
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

function ExotelCard() {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState({
    accountSid: "shubhammotors1",
    subdomain: "api.in.exotel.com",
    exoPhone: "01414937655",
    apiKey: "",
    apiToken: "",
    quietStart: 10,
    quietEnd: 19,
    cronToken: "",
    webhookSecret: "",
    flowAppId: "",
  });
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    get("/integrations/exotel").then((d) => {
      setCfg(d);
      setForm((f) => ({
        ...f,
        accountSid: d.accountSid || f.accountSid,
        subdomain: d.subdomain || f.subdomain,
        exoPhone: d.exoPhone || f.exoPhone,
        apiKey: d.apiKeyMasked || "",
        apiToken: d.apiTokenMasked || "",
        quietStart: d.quietStart || 10,
        quietEnd: d.quietEnd || 19,
        cronToken: d.cronToken || "",
        webhookSecret: d.webhookSecret || "",
        flowAppId: d.flowAppId || "",
      }));
    }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        accountSid: form.accountSid,
        subdomain: form.subdomain,
        exoPhone: form.exoPhone,
        quietStart: Number(form.quietStart) || 10,
        quietEnd: Number(form.quietEnd) || 19,
        cronToken: form.cronToken,
        webhookSecret: form.webhookSecret,
        flowAppId: form.flowAppId,
        enabled: true,
      };
      if (form.apiKey && !form.apiKey.includes("…") && !form.apiKey.startsWith("•")) body.apiKey = form.apiKey;
      if (form.apiToken && !form.apiToken.includes("…") && !form.apiToken.startsWith("•")) body.apiToken = form.apiToken;
      await put("/integrations/exotel", body);
      toast.success("Exotel settings saved");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Save failed"));
    } finally { setBusy(false); }
  };

  const runJobs = async () => {
    try {
      const r = await post("/integrations/exotel/run-jobs", {});
      toast.success(
        `Verify calls: queued ${r.queued || 0}, placed ${r.placed || 0}, skipped ${r.skipped || 0}`
        + (r.failed ? `, failed ${r.failed}` : ""),
      );
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not place calls"));
    }
  };

  return (
    <Card className="p-5 mb-6" data-testid="exotel-settings">
      <div className="flex items-center gap-2 mb-1">
        <PhoneCall size={16} className="text-cobalt" />
        <h3 className="font-heading font-bold text-ink">Exotel (Akar Euler verify)</h3>
      </div>
      <p className="text-sm text-ink-soft mb-3">
        Euler auto-calls every booked lead from the dealership ExoPhone (original Hindi
        clips already in App Bazaar). New bookings queue a few minutes after Convert to
        Booking. The booked register is picked up automatically in the call window
        (default 10–19 IST), up to two tries a day, until the customer types or says the
        amount. If that amount is more than receipts on the file, the lead is flagged.
        <b> Call booked leads now</b> is only if you want a batch immediately. Per-lead
        Call now still works on Deal verify.
        Do not paste API tokens in chat — save them here.
        Keep the landline ExoPhone on “Shubham Motors AI” for incoming calls. The
        outbound flow is the App Bazaar app “Akar Euler deal verify”.
      </p>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="Account SID">
          <Input data-testid="exotel-sid" value={form.accountSid}
            onChange={(e) => setForm({ ...form, accountSid: e.target.value })} />
        </Field>
        <Field label="Subdomain (India account: api.in.exotel.com)">
          <Input value={form.subdomain}
            onChange={(e) => setForm({ ...form, subdomain: e.target.value })} />
        </Field>
        <Field label="ExoPhone (customer sees this)">
          <Input data-testid="exotel-exophone" value={form.exoPhone}
            onChange={(e) => setForm({ ...form, exoPhone: e.target.value })} />
        </Field>
        <Field label="API key">
          <Input data-testid="exotel-api-key" type="password" value={form.apiKey}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="From Exotel API credentials" />
        </Field>
        <Field label="API token">
          <Input data-testid="exotel-api-token" type="password" value={form.apiToken}
            onChange={(e) => setForm({ ...form, apiToken: e.target.value })} placeholder="Shown once in Exotel" />
        </Field>
        <Field label="Call window start (IST hour)">
          <Input type="number" min="0" max="23" value={form.quietStart}
            onChange={(e) => setForm({ ...form, quietStart: e.target.value })} />
        </Field>
        <Field label="Call window end (IST hour)">
          <Input type="number" min="1" max="24" value={form.quietEnd}
            onChange={(e) => setForm({ ...form, quietEnd: e.target.value })} />
        </Field>
        <Field label="Cron token (optional)">
          <Input value={form.cronToken} onChange={(e) => setForm({ ...form, cronToken: e.target.value })}
            placeholder="For Railway / cron-job.org" />
        </Field>
        <Field label="Webhook token (auto-set on save)">
          <Input value={form.webhookSecret} onChange={(e) => setForm({ ...form, webhookSecret: e.target.value })}
            placeholder="Filled on first save" />
        </Field>
        <Field label="App Bazaar app ID (new Euler flow, not Shubham Motors AI)">
          <Input data-testid="exotel-flow-app-id" value={form.flowAppId}
            onChange={(e) => setForm({ ...form, flowAppId: e.target.value })}
            placeholder="Number from start_voice/…" />
        </Field>
      </div>
      <div className="text-xs text-ink-faint mt-2 space-y-1 font-mono break-all">
        <p>Greeting audio: {cfg?.introAudioUrl || "…/audio/intro.mp3"}</p>
        <p>Gather prompt audio: {cfg?.promptAudioUrl || "…/audio/prompt.mp3"}</p>
        <p>Gather config URL: {cfg?.gatherConfigUrl || "…/gather-config"}</p>
        <p>Passthru after keypad: {cfg?.gatherUrl || "…/gather"}</p>
        <p>Speak audio: {cfg?.speakAudioUrl || "…/audio/speak.mp3"}</p>
        <p>Passthru after voicemail: {cfg?.recordedUrl || "…/recorded"}</p>
        <p>Thanks audio: {cfg?.thanksAudioUrl || "…/audio/thanks.mp3"}</p>
        {cfg?.connectUrl ? <p>Connect URL: {cfg.connectUrl}</p> : null}
      </div>
      <div className="flex flex-wrap gap-2 mt-4">
        <Button data-testid="exotel-save-btn" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save Exotel settings"}</Button>
        <Button variant="secondary" onClick={runJobs}>Call booked leads now</Button>
        <span className="text-xs text-ink-faint self-center">{cfg?.configured ? "Configured" : "Needs API key + token"}</span>
      </div>
    </Card>
  );
}

export function BotspaceCard() {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState({
    apiKey: "", channelId: "", reviewUrl: "", enabled: true,
    execName: "", execMobile: "", cronToken: "", webhookSecret: "",
    financeManagerMobile: "",
  });
  const [execs, setExecs] = useState([]);
  const [busy, setBusy] = useState(false);
  const [reviewBusy, setReviewBusy] = useState(false);
  const [bookingBusy, setBookingBusy] = useState(false);
  const webhookBase = (cfg?.webhookUrl && String(cfg.webhookUrl).startsWith("http")
    && !String(cfg.webhookUrl).includes("onrender.com"))
    ? cfg.webhookUrl
    : "https://euler-crm-production.up.railway.app/api/integrations/botspace/webhook";
  // A saved secret must travel with every BotSpace callback; the copied URL carries it.
  const savedSecret = String(cfg?.webhookSecret || "").trim();
  const webhookUrl = savedSecret
    ? `${webhookBase}${webhookBase.includes("?") ? "&" : "?"}secret=${encodeURIComponent(savedSecret)}`
    : webhookBase;

  const load = useCallback(() => {
    get("/integrations/botspace").then((d) => {
      setCfg(d);
      setExecs(d.executives || []);
      setForm((f) => ({
        ...f,
        apiKey: d.apiKeyMasked || "",
        channelId: d.channelId || "",
        reviewUrl: d.reviewUrl || "",
        enabled: d.enabled !== false,
        cronToken: d.cronToken || "",
        webhookSecret: d.webhookSecret || "",
        financeManagerMobile: d.financeManagerMobile || "",
      }));
    }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const save = async () => {
    setBusy(true);
    try {
      const body = {
        channelId: form.channelId,
        reviewUrl: form.reviewUrl,
        enabled: true,
        executives: execs,
        cronToken: form.cronToken,
        webhookSecret: form.webhookSecret,
        financeManagerMobile: form.financeManagerMobile,
      };
      if (form.apiKey && !form.apiKey.includes("…") && !form.apiKey.startsWith("•")) {
        body.apiKey = form.apiKey;
      }
      await put("/integrations/botspace", body);
      toast.success("WhatsApp settings saved");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Save failed"));
    } finally { setBusy(false); }
  };

  const runJobs = async () => {
    try {
      const r = await post("/integrations/botspace/run-jobs", {});
      toast.success(`Jobs ran — follow-ups ${r.follow?.sent || 0}, finance ${r.finance?.sent || 0}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Job failed"));
    }
  };

  const sendReviews = async () => {
    if (!window.confirm("Send the Google review WhatsApp to every delivered Euler lead that has not received it yet? Already-sent leads are skipped.")) return;
    setReviewBusy(true);
    try {
      const r = await post("/integrations/botspace/send-delivery-reviews", { force: false });
      toast.success(`Google review WhatsApp: sent ${r.sent || 0}, already sent ${r.skipped || 0}, failed ${r.failed || 0}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not send Google review messages"));
    } finally {
      setReviewBusy(false);
    }
  };

  const sendBookings = async () => {
    if (!window.confirm("Send the booking confirmation WhatsApp to every booked Euler lead that has not received it yet? Already-sent leads are skipped.")) return;
    setBookingBusy(true);
    try {
      const r = await post("/integrations/botspace/send-booking-confirms", { force: false });
      toast.success(`Booking WhatsApp: sent ${r.sent || 0}, already sent ${r.skipped || 0}, failed ${r.failed || 0}`);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not send booking WhatsApp"));
    } finally {
      setBookingBusy(false);
    }
  };

  const addExec = () => {
    if (!form.execName || !form.execMobile) return toast.error("Executive name and mobile required");
    setExecs((xs) => [...xs.filter((x) => x.name !== form.execName), { name: form.execName, mobile: form.execMobile }]);
    setForm((f) => ({ ...f, execName: "", execMobile: "" }));
  };

  return (
    <Card className="p-5 mb-6" data-testid="botspace-settings">
      <div className="flex items-center gap-2 mb-1">
        <MessageCircle size={16} className="text-cobalt" />
        <h3 className="font-heading font-bold text-ink">WhatsApp (BotSpace)</h3>
      </div>
      <p className="text-sm text-ink-soft mb-3">
        Euler lead chats only — numbers not in this CRM (Tata etc.) are ignored.
        Paste the BotSpace API key and Channel ID. When WhatsApp is configured and a template is Meta-approved / Active, the app uses it automatically.
        Meta does not let this CRM create templates — submit them in BotSpace (see <code>docs/whatsapp-meta-templates.md</code>).
        Booking and approval now send <b>booking_deal_confirm</b> with the final deal amount so the customer can check the figure.
      </p>
      <div className="text-xs text-ink-soft bg-zinc-50 rounded-lg p-3 ring-1 ring-line mb-3" data-testid="botspace-template-guide">
        Submit these in BotSpace → WhatsApp Templates. Customer Utility templates are Hindi (`hi`) unless noted; Trade Advance is English (`en`). The app starts using each one once Meta marks it Active:
        <ul className="list-disc pl-5 mt-1 space-y-0.5">
          <li><code>booking_deal_confirm</code> — booking + approval deal amount (5 variables, Hindi)</li>
          <li><code>booking_confirm</code> — fallback if the deal template is not Active yet (no amount, Hindi)</li>
          <li><code>lead_followup_3day</code>, <code>delivery_review</code>, <code>finance_overdue_exec</code> (Hindi)</li>
          <li><code>ta_daily_statement</code>, <code>ta_day25_clear</code>, <code>ta_low_balance</code> — Trade Advance (English, 10:30 IST) — paste from <code>docs/ta-whatsapp-botspace-submit.md</code></li>
        </ul>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <Field label="API key">
          <Input data-testid="botspace-api-key" type="password" value={form.apiKey}
            onChange={(e) => setForm({ ...form, apiKey: e.target.value })} placeholder="botspace_…" />
        </Field>
        <Field label="Channel ID">
          <Input data-testid="botspace-channel-id" value={form.channelId}
            onChange={(e) => setForm({ ...form, channelId: e.target.value })} placeholder="From BotSpace channel settings" />
        </Field>
        <Field label="Google review URL">
          <Input data-testid="botspace-review-url" value={form.reviewUrl}
            onChange={(e) => setForm({ ...form, reviewUrl: e.target.value })} placeholder="https://g.page/r/…" />
        </Field>
        <Field label="Cron token (optional)">
          <Input value={form.cronToken} onChange={(e) => setForm({ ...form, cronToken: e.target.value })}
            placeholder="For Railway / cron-job.org" />
        </Field>
        <Field label="Webhook secret (recommended)">
          <Input data-testid="botspace-webhook-secret" value={form.webhookSecret}
            onChange={(e) => setForm({ ...form, webhookSecret: e.target.value })}
            placeholder="Any long random text" />
        </Field>
        <Field label="Finance Manager mobile (Trade Advance alerts)">
          <Input data-testid="botspace-finance-manager-mobile" value={form.financeManagerMobile}
            onChange={(e) => setForm({ ...form, financeManagerMobile: e.target.value })}
            placeholder="10-digit mobile for TA WhatsApp" />
        </Field>
      </div>
      {!savedSecret && (
        <p className="text-xs text-amber-700 mt-2" data-testid="botspace-secret-warning">
          No webhook secret is saved, so anyone who knows the webhook URL could post fake replies.
          Save a secret, then paste the new URL below into BotSpace.
        </p>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <div className="text-xs text-ink-faint font-mono break-all" data-testid="botspace-webhook-url">
          BotSpace webhook URL: {webhookUrl}
        </div>
        <Button variant="ghost" className="!py-1 !px-2 text-xs" onClick={() => {
          navigator.clipboard.writeText(webhookUrl).then(
            () => toast.success("Webhook URL copied — paste it in BotSpace → Webhooks"),
            () => toast.error("Could not copy"),
          );
        }}><Copy size={12} /> Copy</Button>
      </div>
      <p className="text-xs text-ink-faint mt-1">
        Paste this in BotSpace as the callback / webhook URL (POST). Use the Railway API host, not the Euler website address.
      </p>
      <div className="mt-3 text-xs text-ink-soft bg-zinc-50 rounded-lg p-3 ring-1 ring-line">
        Executive WhatsApp numbers now live on <b>Settings → Staff &amp; Reports</b>, together with
        role, monthly target and which daily reports each person receives. Names come from the
        staff master, so a typo can no longer stop someone being messaged.
      </div>
      <div className="flex flex-wrap gap-2 mt-4">
        <Button data-testid="botspace-save-btn" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save WhatsApp settings"}</Button>
        <Button variant="secondary" onClick={runJobs}>Run follow-up jobs now</Button>
        <Button variant="secondary" data-testid="send-all-booking-confirms-btn" onClick={sendBookings} disabled={bookingBusy}>
          {bookingBusy ? "Sending…" : "Send booking WhatsApp to booked leads"}
        </Button>
        <Button variant="secondary" data-testid="send-all-delivery-reviews-btn" onClick={sendReviews} disabled={reviewBusy}>
          {reviewBusy ? "Sending…" : "Send Google review to delivered leads"}
        </Button>
        <span className="text-xs text-ink-faint self-center">{cfg?.configured ? "Configured" : "Needs API key + channel ID"}</span>
      </div>
      <p className="text-xs text-ink-faint mt-2">
        Bulk send covers already-booked / already-delivered Euler leads that never got the WhatsApp. Future Convert to Booking and Mark Delivered still send automatically.
      </p>
      <ModelAskCampaign />
    </Card>
  );
}

/**
 * The app's only Marketing-category send. Everything else is Utility, which is
 * why this one gets a preview instead of a plain button: a marketing blast
 * cannot be recalled, and enough spam reports cost you template access for the
 * booking and delivery messages too.
 */
function ModelAskCampaign() {
  const [preview, setPreview] = useState(null);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);

  const load = async () => {
    setBusy(true);
    try {
      setPreview(await get("/integrations/botspace/model-ask/preview"));
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not build the preview"));
    } finally { setBusy(false); }
  };

  const send = async () => {
    if (!window.confirm(
      `Send the model-interest WhatsApp to ${preview.eligible} lead(s)?\n\n`
      + "This is a Marketing template. It cannot be recalled once sent.")) return;
    setSending(true);
    try {
      const r = await post("/integrations/botspace/model-ask?confirm=true", {});
      toast.success(`Sent ${r.sent || 0}, queued for morning ${r.queued || 0}, failed ${r.failed || 0}`);
      setPreview(null);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Campaign failed"));
    } finally { setSending(false); }
  };

  return (
    <div className="mt-5 pt-4 border-t border-line" data-testid="model-ask-campaign">
      <h4 className="font-heading font-bold text-ink text-sm mb-1">Model interest campaign</h4>
      <p className="text-xs text-ink-soft mb-3">
        Asks Active leads with no vehicle recorded which model they want, and writes a
        confident reply straight onto the lead. Opted-out, booked and delivered customers are
        never included, and nobody is asked twice within 45 days.{" "}
        <b>This is a Marketing template</b> — send it deliberately, not on a schedule.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" data-testid="model-ask-preview-btn" onClick={load} disabled={busy}>
          <Users size={14} /> {busy ? "Checking…" : "Preview recipients"}
        </Button>
        {preview && (
          <Button data-testid="model-ask-send-btn" onClick={send}
            disabled={sending || !preview.eligible}>
            {sending ? "Sending…" : `Send to ${preview.eligible} lead(s)`}
          </Button>
        )}
      </div>
      {preview && (
        <div className="mt-3 text-xs bg-zinc-50 rounded-lg p-3 ring-1 ring-line">
          {preview.eligible === 0 ? (
            <span className="text-ink-soft">Every active lead already has a model recorded — nothing to send.</span>
          ) : (
            <>
              <div className="text-ink-soft mb-1">
                <b>{preview.eligible} lead(s)</b> would receive it. Menu they will see:{" "}
                <span className="font-mono">{preview.menu}</span>
              </div>
              <div className="text-ink-faint">
                {preview.targets.slice(0, 12).map((t) => t.customerName || t.leadId).join(" · ")}
                {preview.targets.length > 12 && ` … +${preview.targets.length - 12} more`}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

/**
 * The ID this person types at the login screen.
 *
 * Editable in place because every account that existed before login IDs has an
 * empty one — and until it is filled, that person can only sign in with their
 * email. Showing the gap in the table is what makes it get fixed.
 */
function LoginIdCell({ row, onSaved }) {
  const [value, setValue] = useState(row.loginId || "");
  const [busy, setBusy] = useState(false);
  const dirty = value.trim() !== (row.loginId || "");

  const save = async () => {
    setBusy(true);
    try {
      await put(`/auth/users/${row.userId}/login-id`, { loginId: value.trim() });
      toast.success(value.trim() ? `User ID set to ${value.trim()}` : "User ID cleared");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not set the user ID"));
      setValue(row.loginId || "");
    } finally { setBusy(false); }
  };

  return (
    <div className="flex items-center gap-1.5">
      <Input data-testid={`login-id-${row.email}`} value={value} className="!py-1 text-xs w-28"
        placeholder="not set" onChange={(e) => setValue(e.target.value)} />
      {dirty && (
        <Button variant="secondary" className="!py-1 !px-2 text-xs" disabled={busy} onClick={save}>
          Save
        </Button>
      )}
    </div>
  );
}

function PasswordCell({ row, onSaved }) {
  const [busy, setBusy] = useState(false);
  const [shownOnce, setShownOnce] = useState("");

  const reset = async () => {
    const pw = window.prompt("New password (at least 6 characters). It is shown once.");
    if (pw == null) return;
    if (pw.trim().length < 6) return toast.error("Password must be at least 6 characters");
    setBusy(true);
    try {
      const res = await put(`/auth/users/${row.userId}/password`, { password: pw.trim() });
      const once = res?.password || pw.trim();
      setShownOnce(once);
      toast.success("Password reset. Copy it now — it will not be shown again.");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not set the password"));
    } finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col items-start gap-1">
      <Button variant="secondary" className="!py-1 !px-2 text-xs" disabled={busy} onClick={reset}
        data-testid={`reset-password-${row.userId}`}>
        Reset password
      </Button>
      {shownOnce ? (
        <span className="text-[10px] font-mono text-ink" data-testid={`password-once-${row.userId}`}>
          {shownOnce}
        </span>
      ) : null}
      {row.passwordChangedAt ? (
        <span className="text-[10px] text-ink-faint">
          updated {fmtWhen(row.passwordChangedAt)}
        </span>
      ) : null}
    </div>
  );
}

function realCoulsonUsername(u) {
  return u && !String(u).includes("*") ? String(u).trim() : "";
}

function coulsonSyncOkToast(r) {
  const ids = (r && r.leadsVehicleIds) || {};
  const n = ids.updated || 0;
  const m = ids.mobilesUpdated || 0;
  const extra = m ? ` · ${m} mobiles` : "";
  const added = Number(r.liveModelsAdded || 0);
  const schemes = Number(r.schemesAdded || 0);
  const catalog = [
    added ? `${added} new model${added === 1 ? "" : "s"}` : "",
    schemes ? `${schemes} scheme${schemes === 1 ? "" : "s"}` : "",
  ].filter(Boolean).join(" · ");
  toast.success(
    `Pulled ${r.inventoryCount || 0} in yard · ${r.soldCount || 0} billed · ${r.receivedCount || 0} received · ${r.pricesUpdated || 0} prices · ${n} leads chassis/invoice${extra}${catalog ? ` · ${catalog}` : ""}`,
  );
}

const COULSON_SESSION_COPY = 'copy(localStorage.getItem("coulson_auth"))';

function CoulsonCard() {
  const [cfg, setCfg] = useState(null);
  const [form, setForm] = useState({ username: "", password: "", session: "" });
  const [busy, setBusy] = useState(false);
  const [syncing, setSyncing] = useState(false);
  const [testing, setTesting] = useState(false);
  const [savingSession, setSavingSession] = useState(false);
  const [diag, setDiag] = useState(null);

  const loginFailed = cfg?.loginOk === false;
  const sessionReady = cfg?.hasSession && cfg?.loginOk !== false && !cfg?.sessionExpired;

  const load = useCallback(() => {
    get("/integrations/coulson").then((d) => {
      setCfg(d);
      setForm((f) => ({ ...f, username: realCoulsonUsername(d.username) || f.username }));
    }).catch(() => {});
  }, []);
  useEffect(() => { load(); }, [load]);

  const requireTypedLogin = () => {
    const user = (form.username || "").trim();
    if (!user || user.includes("*")) {
      toast.error("Type the full Coulson username (same as coulson.eulerlogistics.com), not the hidden va***r hint");
      return false;
    }
    if (!form.password && (loginFailed || !cfg?.configured || cfg?.loginOk !== true)) {
      toast.error("Type the Coulson password, then Save. Do not leave it as unchanged until Euler accepts it.");
      return false;
    }
    return true;
  };

  const save = async () => {
    if (!requireTypedLogin()) return;
    setBusy(true);
    try {
      const st = await put("/integrations/coulson", { username: form.username.trim(), password: form.password });
      setForm((f) => ({ ...f, password: "", username: f.username.trim() }));
      setCfg(st);
      if (st.loginOk) toast.success("Euler OEM login works — you can Sync now");
      else toast.error(st.lastError || "Coulson rejected this username/password");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save Coulson login"));
    } finally { setBusy(false); }
  };

  const saveSession = async () => {
    const session = (form.session || "").trim();
    if (!session) {
      toast.error("Paste the Coulson session first (copy coulson_auth after you sign in on their site)");
      return;
    }
    setSavingSession(true);
    try {
      const st = await put("/integrations/coulson", {
        username: (form.username || "").trim(),
        sessionToken: session,
      });
      setForm((f) => ({ ...f, session: "", username: realCoulsonUsername(st.username) || f.username }));
      setCfg(st);
      if (st.loginOk) toast.success("Coulson session saved — you can Sync now");
      else toast.error(st.lastError || "Coulson did not accept that session");
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save Coulson session"));
    } finally { setSavingSession(false); }
  };

  const sync = async () => {
    const pasted = (form.session || "").trim();
    if (pasted) {
      setSyncing(true);
      try {
        const st = await put("/integrations/coulson", {
          username: (form.username || "").trim(),
          sessionToken: pasted,
        });
        setCfg(st);
        setForm((f) => ({ ...f, session: "", username: realCoulsonUsername(st.username) || f.username }));
        if (st.loginOk === false) {
          toast.error(st.lastError || "Coulson did not accept that session");
          return;
        }
        const r = await post("/integrations/coulson/sync", {});
        if (r.ok) coulsonSyncOkToast(r);
        else toast.error(r.reason === "not_configured" ? "Save the Coulson session first" : "Sync did not run");
        load();
      } catch (e) {
        toast.error(apiErrorMessage(e, "Coulson sync failed"));
      } finally { setSyncing(false); }
      return;
    }
    if (sessionReady) {
      setSyncing(true);
      try {
        const r = await post("/integrations/coulson/sync", {});
        if (r.ok) coulsonSyncOkToast(r);
        else toast.error(r.reason === "not_configured" ? "Save the Coulson session first" : "Sync did not run");
        load();
      } catch (e) {
        toast.error(apiErrorMessage(e, "Coulson sync failed"));
      } finally { setSyncing(false); }
      return;
    }
    if (!requireTypedLogin()) return;
    setSyncing(true);
    try {
      const st = await put("/integrations/coulson", { username: form.username.trim(), password: form.password });
      setCfg(st);
      setForm((f) => ({ ...f, password: "", username: f.username.trim() }));
      if (st.loginOk === false) {
        toast.error(st.lastError || "Coulson rejected this username/password");
        return;
      }
      const r = await post("/integrations/coulson/sync", {});
      if (r.ok) coulsonSyncOkToast(r);
      else toast.error(r.reason === "not_configured" ? "Save the Coulson login first" : "Sync did not run");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Coulson sync failed"));
    } finally { setSyncing(false); }
  };

  const badgeTone = !cfg?.configured
    ? "bg-amber-50 text-amber-700 ring-amber-600/20"
    : (cfg.loginOk === false || loginFailed || cfg.sessionExpired)
      ? "bg-red-50 text-red-700 ring-red-600/20"
      : "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  const badgeLabel = !cfg?.configured
    ? "Not configured"
    : cfg.sessionExpired ? "Session expired"
    : cfg.loginOk === false ? "Login failed"
      : cfg.lastSyncOk === false ? "Sync failed"
        : sessionReady ? "Session saved"
        : "Configured";

  const copyConsoleLine = async () => {
    try {
      await navigator.clipboard.writeText(COULSON_SESSION_COPY);
      toast.success("Copied. Paste it in the Console on coulson.eulerlogistics.com after you Sign in");
    } catch {
      toast.error("Could not copy — select the line and copy it yourself");
    }
  };

  return (
    <Card className="p-5 mb-6" data-testid="coulson-settings">
      <div className="flex items-center gap-2 mb-1">
        <Warehouse size={16} className="text-cobalt" />
        <h3 className="font-heading font-bold text-ink">Euler OEM (Coulson)</h3>
        {cfg && <Badge tone={badgeTone}>{badgeLabel}</Badge>}
      </div>
      <p className="text-sm text-ink-soft mb-3">
        Euler issues a JWT that lasts about <b>3 days</b>. This app cannot make that token last forever — only Euler can.
        The lasting fix is to <b>save the same username and password</b> here. When the JWT dies, Sync tries that login and stores the new session.
        Euler often accepts the password in a browser on{" "}
        <a className="underline" href="https://coulson.eulerlogistics.com" target="_blank" rel="noreferrer">coulson.eulerlogistics.com</a>
        {" "}and still refuses it from this server. If auto-renew fails, paste a fresh session below (fallback).
        Sync writes chassis, invoice and the OEM mobile onto matching CRM leads. RTO, insurance and other charges stay on Price Master.
      </p>
      <ol className="text-sm text-ink-soft mb-3 list-decimal pl-5 space-y-1">
        <li>Open Coulson, sign in with the same Username and Password (a private window is fine).</li>
        <li>Stay on that page. Press F12, click <strong>Console</strong>.</li>
        <li>
          Paste this line and press Enter
          <span className="inline-flex items-center gap-1 ml-2 align-middle">
            <code className="text-[11px] bg-amber-50 px-1.5 py-0.5 rounded ring-1 ring-line">{COULSON_SESSION_COPY}</code>
            <button type="button" className="text-cobalt" onClick={copyConsoleLine} title="Copy Console line" data-testid="coulson-copy-console">
              <Copy size={14} />
            </button>
          </span>
        </li>
        <li>Come back here, click Session, press Ctrl+V, then <strong>Save session</strong>.</li>
      </ol>
      <Field label="Coulson session (paste coulson_auth)">
        <textarea
          data-testid="coulson-session"
          name="coulson-oem-session"
          rows={3}
          autoComplete="off"
          spellCheck={false}
          placeholder="paste here after Sign in on Coulson"
          className="block w-full rounded-lg border-0 py-2 px-3 text-sm text-ink ring-1 ring-inset ring-line placeholder:text-ink-faint focus:ring-2 focus:ring-inset focus:ring-cobalt transition-shadow bg-white font-mono"
          value={form.session}
          onChange={(e) => setForm({ ...form, session: e.target.value })}
        />
      </Field>
      <div className="flex flex-wrap gap-2 mt-3 mb-4">
        <Button data-testid="coulson-session-save-btn" onClick={saveSession} disabled={savingSession}>
          {savingSession ? "Saving…" : "Save session"}
        </Button>
        <Button variant="secondary" data-testid="coulson-settings-sync-btn" onClick={sync} disabled={syncing}>
          <RefreshCcw size={14} /> {syncing ? "Syncing…" : "Sync now"}
        </Button>
      </div>
      {cfg?.hasSession && (
        <div className="text-xs text-ink-soft mb-4">
          Session {cfg.sessionExpired ? "expired" : "saved"}
          {cfg.username ? ` · ${cfg.username}` : ""}
          {cfg.sessionExpiresAt ? ` · valid until ${cfg.sessionExpiresAt.replace("T", " ").replace("Z", " UTC")}` : ""}
        </div>
      )}

      <details className="mb-1" open>
        <summary className="text-sm text-ink-soft cursor-pointer">Saved login (auto-renews the 3-day session when Euler accepts it from this server)</summary>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3 mb-3">
          <Field label="Coulson username">
            <Input data-testid="coulson-username" name="coulson-oem-username" value={form.username}
              autoComplete="off" placeholder="full Coulson username"
              onChange={(e) => setForm({ ...form, username: e.target.value })} />
          </Field>
          <Field label="Password">
            <Input data-testid="coulson-password" name="coulson-oem-password" type="password"
              autoComplete="new-password" placeholder="type the Coulson password"
              value={form.password} onChange={(e) => setForm({ ...form, password: e.target.value })} />
          </Field>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button data-testid="coulson-save-btn" onClick={save} disabled={busy}>{busy ? "Saving…" : "Save login"}</Button>
          <Button variant="ghost" data-testid="coulson-test-btn" disabled={testing}
            onClick={async () => {
              if (!requireTypedLogin()) return;
              setTesting(true);
              try {
                const server = await post("/integrations/coulson/diagnose", {
                  username: form.username.trim(), password: form.password });
                setDiag(server);
                if (server.ok) toast.success("Euler accepted this login");
                else toast.error(server.coulsonSaid || "Coulson rejected this username/password");
              } catch (e) {
                toast.error(apiErrorMessage(e, "Could not run the test"));
              } finally { setTesting(false); }
            }}>
            {testing ? "Testing…" : "Test login"}
          </Button>
        </div>
      </details>

      {diag && (
        <div data-testid="coulson-diagnosis"
          className={`mt-3 rounded-lg p-3 text-xs ring-1 ${diag.ok
            ? "bg-emerald-50 ring-emerald-200 text-emerald-900"
            : "bg-red-50 ring-red-200 text-red-900"}`}>
          <div className="font-semibold mb-1">
            {diag.ok ? "Euler accepted this login." : "Euler refused this login."}
          </div>
          {diag.hint && <div className="mb-2">{diag.hint}</div>}
          <div className="font-mono text-[11px] space-y-0.5 opacity-80">
            <div>sent to: {diag.authUrl}</div>
            <div>username: {diag.usernameSent || "(empty)"}
              {diag.usernameHadWhitespace ? " — had surrounding spaces" : ""}</div>
            <div>password: {diag.passwordLength} characters
              {diag.passwordHadWhitespace ? " — had surrounding spaces, now trimmed" : ""}</div>
            <div>encoded as: {diag.encoding}</div>
            <div>app segment: {diag.appSegment}</div>
            {diag.status ? <div>http status: {diag.status}</div> : null}
            {diag.coulsonSaid ? <div>Euler said: {diag.coulsonSaid}</div> : null}
          </div>
          <div className="mt-2 opacity-70">The password itself is never sent back here or written to any log.</div>
        </div>
      )}
      {cfg?.lastSyncAt && (
        <div className="text-xs text-ink-faint mt-3">
          Last sync {cfg.lastSyncOk === false ? "failed" : "ok"} · {cfg.inventoryCount || 0} in yard
          {cfg.liveModelsAdded ? ` · ${cfg.liveModelsAdded} new models` : ""}
          {cfg.schemesAdded ? ` · ${cfg.schemesAdded} schemes` : ""}
          {cfg.oemReadsFailed ? ` · ${cfg.oemReadsOk || 0} OEM reads ok, ${cfg.oemReadsFailed} failed` : ""}
          {cfg.lastError ? ` · ${cfg.lastError}` : ""}
        </div>
      )}
      {/* The same session pulls Euler's claim settlements. A mirror that came back
          short must say so here too — the OEM Claims page is built on it. */}
      {cfg?.claimsSyncedAt && (
        <div className={`text-xs mt-1 ${cfg.claimsIncomplete ? "text-rose-600 font-semibold" : "text-ink-faint"}`}
          data-testid="coulson-claims-status">
          Claims {cfg.claimsSyncOk === false ? "sync failed" : "mirrored"} · {cfg.claimsMirrored || 0}
          {cfg.claimsExpected ? ` of ${cfg.claimsExpected}` : ""}
          {cfg.claimsIncomplete ? " — incomplete, totals are understated" : ""}
        </div>
      )}
    </Card>
  );
}

