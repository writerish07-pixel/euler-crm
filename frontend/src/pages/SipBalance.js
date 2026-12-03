import React, { useCallback, useEffect, useMemo, useState } from "react";
import {
  Plus, Trash2, Wallet, PiggyBank, Bell, RefreshCw, ArrowLeft,
} from "lucide-react";
import { toast } from "sonner";
import { get, post, put, patch, del, apiErrorMessage } from "../lib/api";
import { useAuth } from "../context/AuthContext";
import {
  PageHeader, Table, Badge, Button, Drawer, Field, Input, Card, Tabs,
} from "../components/ui";

const todayIso = () => {
  try {
    return new Date().toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
};

const inr = (n) => `₹${Math.round(Number(n) || 0).toLocaleString("en-IN")}`;

const fmtDate = (iso) => {
  if (!iso) return "—";
  const [y, m, d] = String(iso).slice(0, 10).split("-");
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  if (!y || !m || !d) return String(iso).slice(0, 10);
  return `${Number(d)} ${months[Number(m) - 1]} ${y}`;
};

export default function SipBalance() {
  const { isOwner, isSipAccounts } = useAuth();
  const [tab, setTab] = useState("home");
  const [board, setBoard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState(null);
  const [history, setHistory] = useState(null);
  const [alerts, setAlerts] = useState([]);
  const [settingsDraft, setSettingsDraft] = useState("");
  const [addOpen, setAddOpen] = useState(false);
  const [logMemberId, setLogMemberId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await get("/sip/board");
      setBoard(data);
      if (isOwner) {
        try {
          const a = await get("/sip/alerts");
          setAlerts(a?.alerts || []);
        } catch {
          setAlerts([]);
        }
        const phones = (data?.settings?.notifyPhones || []).join("\n");
        setSettingsDraft(phones);
      }
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not load SIP board"));
    } finally {
      setLoading(false);
    }
  }, [isOwner]);

  useEffect(() => { load(); }, [load]);

  const members = board?.members || [];
  const low = useMemo(
    () => members.filter((m) => m.runway?.isLow),
    [members],
  );

  const openMember = async (m) => {
    if (!isOwner) return;
    setSelected(m);
    setTab("member");
    try {
      const h = await get(`/sip/members/${m.memberId}/history`);
      setHistory(h);
    } catch {
      setHistory({ balances: [], deposits: [] });
    }
  };

  const removeMember = async (m) => {
    if (!isOwner) return;
    if (!window.confirm(`Delete ${m.name}? History is kept but they leave the board.`)) return;
    try {
      await del(`/sip/members/${m.memberId}`);
      toast.success("Member removed");
      if (selected?.memberId === m.memberId) {
        setSelected(null);
        setTab("home");
      }
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Delete failed"));
    }
  };

  const saveSipAmount = async (memberId, sipAmount) => {
    try {
      await patch(`/sip/members/${memberId}`, { sipAmount: Number(sipAmount) });
      toast.success("SIP amount saved");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Save failed"));
    }
  };

  const saveSettings = async () => {
    try {
      const phones = settingsDraft.split(/[\n,]+/).map((s) => s.trim()).filter(Boolean);
      await put("/sip/settings", {
        notifyPhones: phones,
        debitDay: board?.settings?.debitDay || 6,
        alertLeadDays: board?.settings?.alertLeadDays || 10,
      });
      toast.success("Notify numbers saved");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Settings failed"));
    }
  };

  const runAlerts = async () => {
    try {
      const out = await post("/sip/alerts/run?force=true", {});
      toast.success(`Alerts: ${out?.sent?.length || 0} sent`);
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Alert run failed"));
    }
  };

  const tabs = isOwner
    ? [
      { key: "home", label: "Home" },
      { key: "balance", label: "Log balance" },
      { key: "deposit", label: "Log deposit" },
      { key: "alerts", label: "Alerts" },
    ]
    : [
      { key: "home", label: "Runway" },
      { key: "balance", label: "Log balance" },
      { key: "deposit", label: "Log deposit" },
    ];

  return (
    <div data-testid="sip-balance-desk">
      <PageHeader
        title={isSipAccounts && !isOwner ? "SIP cash log" : "Family SIP Balance"}
        subtitle={
          isOwner
            ? "Bank balance vs monthly SIP (6th) · WhatsApp only when a member is low · not linked to Euler CRM leads"
            : "Outside-org cash log · Log balance & deposits (date only). Not the Euler CRM Accounts desk."
        }
        actions={(
          <div className="flex flex-wrap gap-2">
            {isOwner ? (
              <Button data-testid="sip-add-member" onClick={() => setAddOpen(true)}>
                <Plus size={16} /> Add member
              </Button>
            ) : null}
            <Button variant="secondary" data-testid="sip-refresh" onClick={load}>
              <RefreshCw size={16} /> Refresh
            </Button>
          </div>
        )}
      />

      <div className="mb-4">
        <Tabs
          tabs={tabs}
          active={tab === "member" ? "home" : tab}
          onChange={(id) => {
            setTab(id);
            if (id !== "member") setSelected(null);
            if (id === "balance" || id === "deposit") {
              setLogMemberId((prev) => prev || members[0]?.memberId || "");
            }
          }}
        />
      </div>

      {loading && !board ? (
        <p className="text-sm text-ink-faint">Loading…</p>
      ) : null}

      {tab === "home" && !selected ? (
        <HomeBoard
          board={board}
          members={members}
          low={low}
          isOwner={isOwner}
          onOpen={openMember}
          onDelete={removeMember}
          onLogBalance={(id) => { setLogMemberId(id); setTab("balance"); }}
          onLogDeposit={(id) => { setLogMemberId(id); setTab("deposit"); }}
        />
      ) : null}

      {tab === "member" && selected && isOwner ? (
        <MemberDetail
          member={members.find((m) => m.memberId === selected.memberId) || selected}
          history={history}
          onBack={() => { setSelected(null); setTab("home"); }}
          onDelete={() => removeMember(selected)}
          onSaveAmount={saveSipAmount}
        />
      ) : null}

      {tab === "balance" ? (
        <LogBalanceForm
          members={members}
          memberId={logMemberId || members[0]?.memberId || ""}
          onMemberChange={setLogMemberId}
          onSaved={() => { setTab("home"); load(); }}
        />
      ) : null}

      {tab === "deposit" ? (
        <LogDepositForm
          members={members}
          memberId={logMemberId || members[0]?.memberId || ""}
          onMemberChange={setLogMemberId}
          onSaved={() => { setTab("home"); load(); }}
        />
      ) : null}

      {tab === "alerts" && isOwner ? (
        <AlertsPanel
          board={board}
          low={low}
          alerts={alerts}
          settingsDraft={settingsDraft}
          setSettingsDraft={setSettingsDraft}
          onSaveSettings={saveSettings}
          onRun={runAlerts}
        />
      ) : null}

      {addOpen ? (
        <AddMemberDrawer
          onClose={() => setAddOpen(false)}
          onSaved={() => { setAddOpen(false); load(); }}
        />
      ) : null}
    </div>
  );
}

function HomeBoard({ board, members, low, isOwner, onOpen, onDelete, onLogBalance, onLogDeposit }) {
  return (
    <div className="space-y-4">
      {low.length ? (
        <div className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900" data-testid="sip-low-banner">
          <strong>{low.length}</strong> member(s) low — WhatsApp only for these, naming each member.
          {" "}
          {low.map((m) => m.name).join(", ")}
        </div>
      ) : (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900" data-testid="sip-ok-banner">
          No WhatsApp right now — every member has enough balance for the next SIP debit(s).
        </div>
      )}

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card className="p-4">
          <div className="text-2xl font-semibold tabular">{members.length}</div>
          <div className="text-xs text-ink-faint">Members</div>
        </Card>
        <Card className="p-4">
          <div className="text-2xl font-semibold tabular text-amber-700">{board?.lowCount ?? low.length}</div>
          <div className="text-xs text-ink-faint">Currently low</div>
        </Card>
        <Card className="p-4">
          <div className="text-2xl font-semibold tabular text-emerald-700">{board?.okCount ?? (members.length - low.length)}</div>
          <div className="text-xs text-ink-faint">OK — no WhatsApp</div>
        </Card>
      </div>

      <Table
        rowKey="memberId"
        onRowClick={isOwner ? onOpen : undefined}
        columns={[
          { key: "name", label: "Member", render: (r) => <span className="font-semibold">{r.name}</span> },
          {
            key: "bank",
            label: "Bank",
            render: (r) => `${r.bank || "—"} ···${r.accountLast4 || "----"}`,
          },
          { key: "balance", label: "Balance", align: "right", mono: true, render: (r) => inr(r.balance) },
          {
            key: "balanceAsOf",
            label: "As of",
            render: (r) => fmtDate(r.balanceAsOf),
          },
          { key: "sipAmount", label: "SIP / mo", align: "right", mono: true, render: (r) => inr(r.sipAmount) },
          {
            key: "months",
            label: "Months",
            align: "right",
            mono: true,
            render: (r) => String(r.runway?.monthsCovered ?? "—"),
          },
          {
            key: "status",
            label: "Status",
            render: (r) => (
              r.runway?.isLow
                ? <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">LOW</Badge>
                : <Badge tone="bg-emerald-50 text-emerald-800 ring-emerald-600/20">OK</Badge>
            ),
          },
          {
            key: "alert",
            label: "Alert?",
            render: (r) => (
              r.runway?.isLow
                ? <span className="text-xs">Yes · {fmtDate(r.runway?.alertOn)}</span>
                : <span className="text-xs text-ink-faint">No WhatsApp</span>
            ),
          },
          {
            key: "act",
            label: "",
            align: "right",
            render: (r) => (
              <div className="flex justify-end gap-2" onClick={(e) => e.stopPropagation()}>
                <button
                  type="button"
                  data-testid={`sip-log-bal-${r.memberId}`}
                  className="text-ink-faint hover:text-cobalt"
                  title="Log balance"
                  onClick={() => onLogBalance(r.memberId)}
                >
                  <Wallet size={15} />
                </button>
                <button
                  type="button"
                  data-testid={`sip-log-dep-${r.memberId}`}
                  className="text-ink-faint hover:text-cobalt"
                  title="Log deposit"
                  onClick={() => onLogDeposit(r.memberId)}
                >
                  <PiggyBank size={15} />
                </button>
                {isOwner ? (
                  <button
                    type="button"
                    data-testid={`sip-del-${r.memberId}`}
                    className="text-ink-faint hover:text-red-600"
                    onClick={() => onDelete(r)}
                  >
                    <Trash2 size={15} />
                  </button>
                ) : null}
              </div>
            ),
          },
        ]}
        rows={members}
        empty="No members yet — Owner can add one"
      />
    </div>
  );
}

function MemberDetail({ member, history, onBack, onDelete, onSaveAmount }) {
  const [amount, setAmount] = useState(String(member?.sipAmount ?? ""));
  useEffect(() => { setAmount(String(member?.sipAmount ?? "")); }, [member?.memberId, member?.sipAmount]);
  const runway = member?.runway || {};
  const rows = (runway.afterEach || []).slice(0, 8);

  return (
    <div className="space-y-4" data-testid="sip-member-detail">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" onClick={onBack}><ArrowLeft size={16} /> Back</Button>
        <h2 className="text-lg font-semibold">{member.name}</h2>
        <Badge>{member.bank} ···{member.accountLast4}</Badge>
        <Button variant="ghost" className="text-red-600" onClick={onDelete}>Delete member</Button>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <Card className="p-4">
          <div className="text-xl font-semibold tabular">{inr(member.balance)}</div>
          <div className="text-xs text-ink-faint">Balance · {fmtDate(member.balanceAsOf)}</div>
        </Card>
        <Card className="p-4">
          <div className="text-xl font-semibold tabular">{runway.monthsCovered ?? 0}</div>
          <div className="text-xs text-ink-faint">Months @ {inr(member.sipAmount)}</div>
        </Card>
        <Card className="p-4">
          <div className={`text-xl font-semibold ${runway.isLow ? "text-amber-700" : "text-emerald-700"}`}>
            {runway.isLow ? "LOW" : "OK"}
          </div>
          <div className="text-xs text-ink-faint">
            {runway.isLow ? `WhatsApp on ${fmtDate(runway.alertOn)}` : "No WhatsApp"}
          </div>
        </Card>
      </div>

      <Card className="p-4 space-y-3">
        <div className="text-sm font-semibold">Edit SIP amount</div>
        <div className="flex flex-wrap gap-2 items-end">
          <Field label="Monthly SIP (₹)">
            <Input data-testid="sip-amount-input" value={amount} onChange={(e) => setAmount(e.target.value)} />
          </Field>
          <Button data-testid="sip-amount-save" onClick={() => onSaveAmount(member.memberId, amount)}>Save amount</Button>
        </div>
      </Card>

      <Card className="p-4">
        <div className="text-sm font-semibold mb-2">Runway (debit on the 6th)</div>
        <Table
          rowKey="date"
          columns={[
            { key: "date", label: "Debit date", render: (r) => fmtDate(r.date) },
            { key: "before", label: "Before", align: "right", mono: true, render: (r) => inr(r.before) },
            { key: "sip", label: "SIP", align: "right", mono: true, render: () => inr(member.sipAmount) },
            { key: "after", label: "After", align: "right", mono: true, render: (r) => inr(r.after) },
            {
              key: "ok",
              label: "OK?",
              render: (r) => (r.ok
                ? <Badge tone="bg-emerald-50 text-emerald-800 ring-emerald-600/20">Yes</Badge>
                : <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">LOW</Badge>),
            },
          ]}
          rows={rows}
          empty="No runway rows"
        />
      </Card>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card className="p-4">
          <div className="text-sm font-semibold mb-2">Balance logs (date only)</div>
          <Table
            rowKey="logId"
            columns={[
              { key: "asOfDate", label: "Date", render: (r) => fmtDate(r.asOfDate) },
              { key: "balance", label: "Balance", align: "right", mono: true, render: (r) => inr(r.balance) },
              { key: "byName", label: "By", render: (r) => r.byName || "—" },
            ]}
            rows={history?.balances || []}
            empty="No balance logs"
          />
        </Card>
        <Card className="p-4">
          <div className="text-sm font-semibold mb-2">Deposits (date only)</div>
          <Table
            rowKey="depositId"
            columns={[
              { key: "asOfDate", label: "Date", render: (r) => fmtDate(r.asOfDate) },
              { key: "amount", label: "Amount", align: "right", mono: true, render: (r) => inr(r.amount) },
              { key: "byName", label: "By", render: (r) => r.byName || "—" },
            ]}
            rows={history?.deposits || []}
            empty="No deposits"
          />
        </Card>
      </div>
    </div>
  );
}

function LogBalanceForm({ members, memberId, onMemberChange, onSaved }) {
  const m = members.find((x) => x.memberId === memberId);
  const [balance, setBalance] = useState(String(m?.balance ?? ""));
  const [asOfDate, setAsOfDate] = useState(todayIso());
  const [note, setNote] = useState("");
  useEffect(() => {
    setBalance(String(m?.balance ?? ""));
  }, [m?.memberId, m?.balance]);

  const save = async () => {
    if (!memberId) return;
    try {
      await post(`/sip/members/${memberId}/balance`, {
        balance: Number(balance),
        asOfDate,
        note,
      });
      toast.success("Balance saved");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Balance save failed"));
    }
  };

  return (
    <Card className="p-4 max-w-xl space-y-3" data-testid="sip-log-balance">
      <div className="text-sm font-semibold flex items-center gap-2"><Wallet size={16} /> Log balance</div>
      <p className="text-xs text-ink-faint">Closing bank balance for this member. Date only (no time).</p>
      <Field label="Member / bank">
        <select
          data-testid="sip-balance-member"
          className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm"
          value={memberId}
          onChange={(e) => onMemberChange(e.target.value)}
        >
          {members.map((row) => (
            <option key={row.memberId} value={row.memberId}>
              {row.name} · {row.bank} ···{row.accountLast4}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Closing balance (₹)">
        <Input data-testid="sip-balance-amount" value={balance} onChange={(e) => setBalance(e.target.value)} />
      </Field>
      <Field label="As of date">
        <Input data-testid="sip-balance-date" type="date" value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} />
      </Field>
      <Field label="Note (optional)">
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button data-testid="sip-balance-save" onClick={save}>Save balance</Button>
    </Card>
  );
}

function LogDepositForm({ members, memberId, onMemberChange, onSaved }) {
  const [amount, setAmount] = useState("");
  const [asOfDate, setAsOfDate] = useState(todayIso());
  const [note, setNote] = useState("");

  const save = async () => {
    if (!memberId) return;
    try {
      await post(`/sip/members/${memberId}/deposits`, {
        amount: Number(amount),
        asOfDate,
        note,
      });
      toast.success("Deposit added");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Deposit failed"));
    }
  };

  return (
    <Card className="p-4 max-w-xl space-y-3" data-testid="sip-log-deposit">
      <div className="text-sm font-semibold flex items-center gap-2"><PiggyBank size={16} /> Log deposit</div>
      <p className="text-xs text-ink-faint">Credits this member’s bank only. Date only. If it lifts them out of LOW → no WhatsApp.</p>
      <Field label="Member / bank">
        <select
          data-testid="sip-deposit-member"
          className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm"
          value={memberId}
          onChange={(e) => onMemberChange(e.target.value)}
        >
          {members.map((row) => (
            <option key={row.memberId} value={row.memberId}>
              {row.name} · {row.bank} ···{row.accountLast4}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Deposit (₹)">
        <Input data-testid="sip-deposit-amount" value={amount} onChange={(e) => setAmount(e.target.value)} />
      </Field>
      <Field label="Deposit date">
        <Input data-testid="sip-deposit-date" type="date" value={asOfDate} onChange={(e) => setAsOfDate(e.target.value)} />
      </Field>
      <Field label="Note (optional)">
        <Input value={note} onChange={(e) => setNote(e.target.value)} />
      </Field>
      <Button data-testid="sip-deposit-save" onClick={save}>Add deposit</Button>
    </Card>
  );
}

function AlertsPanel({ board, low, alerts, settingsDraft, setSettingsDraft, onSaveSettings, onRun }) {
  const sample = low[0];
  return (
    <div className="space-y-4" data-testid="sip-alerts">
      <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-900">
        WhatsApp only when balance is low. OK members get silence.
      </div>
      <Card className="p-4 space-y-3">
        <div className="text-sm font-semibold flex items-center gap-2"><Bell size={16} /> Notify numbers (Owner only)</div>
        <textarea
          data-testid="sip-notify-phones"
          rows={3}
          value={settingsDraft}
          onChange={(e) => setSettingsDraft(e.target.value)}
          placeholder="+91 … one per line"
          className="w-full rounded-lg border border-line bg-white px-3 py-2 text-sm"
        />
        <div className="flex flex-wrap gap-2">
          <Button data-testid="sip-settings-save" onClick={onSaveSettings}>Save numbers</Button>
          <Button variant="secondary" data-testid="sip-alerts-run" onClick={onRun}>Run alerts now</Button>
        </div>
        <p className="text-xs text-ink-faint">
          Debit day {board?.settings?.debitDay || 6} · alert {board?.settings?.alertLeadDays || 10} days before short debit.
        </p>
      </Card>

      {!low.length ? (
        <div className="text-sm text-ink-soft">No low balances — nothing to send.</div>
      ) : (
        <Table
          rowKey="memberId"
          columns={[
            { key: "name", label: "Member in message" },
            { key: "months", label: "Months", align: "right", render: (r) => r.runway?.monthsCovered },
            { key: "alertOn", label: "Send on", render: (r) => fmtDate(r.runway?.alertOn) },
            { key: "short", label: "Short debit", render: (r) => fmtDate(r.runway?.firstShortDebit) },
          ]}
          rows={low}
        />
      )}

      {sample ? (
        <Card className="p-4">
          <div className="text-sm font-semibold mb-2">Sample message</div>
          <pre className="text-xs whitespace-pre-wrap text-ink-soft font-mono">
            {`SIP Balance alert\nMember: ${sample.name}\nBank: ${sample.bank} ···${sample.accountLast4}\nBalance: ${inr(sample.balance)} (covers ${sample.runway?.monthsCovered} month/s @ ${inr(sample.sipAmount)})\nSIP debit day: ${board?.settings?.debitDay || 6}th\nShort on: ${sample.runway?.firstShortDebit}\nPlease deposit before then so ${sample.name}'s SIP does not fail.`}
          </pre>
        </Card>
      ) : null}

      <Card className="p-4">
        <div className="text-sm font-semibold mb-2">Recent sends</div>
        <Table
          rowKey="alertId"
          columns={[
            { key: "sendDate", label: "Date", render: (r) => fmtDate(r.sendDate) },
            { key: "memberName", label: "Member" },
            { key: "status", label: "Status", render: (r) => <Badge>{r.status}</Badge> },
            { key: "phones", label: "To", render: (r) => (r.phones || []).join(", ") },
          ]}
          rows={alerts}
          empty="No alerts sent yet"
        />
      </Card>
    </div>
  );
}

function AddMemberDrawer({ onClose, onSaved }) {
  const [form, setForm] = useState({
    name: "", bank: "", accountLast4: "", sipAmount: "2000", balance: "0", balanceAsOf: todayIso(),
  });
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  const save = async () => {
    try {
      await post("/sip/members", {
        name: form.name,
        bank: form.bank,
        accountLast4: form.accountLast4,
        sipAmount: Number(form.sipAmount),
        balance: Number(form.balance),
        balanceAsOf: form.balanceAsOf,
      });
      toast.success("Member added");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Add failed"));
    }
  };
  return (
    <Drawer open onClose={onClose} title="Add member" data-testid="sip-add-drawer">
      <div className="space-y-3 p-1">
        <Field label="Member name"><Input data-testid="sip-new-name" value={form.name} onChange={(e) => set("name", e.target.value)} /></Field>
        <Field label="Bank"><Input value={form.bank} onChange={(e) => set("bank", e.target.value)} /></Field>
        <Field label="Account last 4"><Input value={form.accountLast4} onChange={(e) => set("accountLast4", e.target.value)} /></Field>
        <Field label="SIP amount / month (₹)"><Input value={form.sipAmount} onChange={(e) => set("sipAmount", e.target.value)} /></Field>
        <Field label="Starting balance (₹)"><Input value={form.balance} onChange={(e) => set("balance", e.target.value)} /></Field>
        <Field label="Balance as of"><Input type="date" value={form.balanceAsOf} onChange={(e) => set("balanceAsOf", e.target.value)} /></Field>
        <Button data-testid="sip-new-save" onClick={save}>Save member</Button>
      </div>
    </Drawer>
  );
}
