import React, { useCallback, useEffect, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Trash2, Wallet, X } from "lucide-react";
import { del, get, post, apiErrorMessage } from "../lib/api";
import { inr, fmtDate, todayISO, amountLabel } from "../lib/format";
import { useDebouncedValue } from "../lib/useDebounced";
import { useAuth } from "../context/AuthContext";
import { PageHeader, Table, Badge, Card, Field, Input, Select, Button } from "../components/ui";
import PeriodBar from "../components/PeriodBar";
import ReportActions from "../components/ReportActions";
import { usePeriodState } from "../lib/period";
import { paymentRefLabel, paymentRefRequired } from "../components/DealFormatCard";

export default function Payments() {
  const { isOwner } = useAuth();
  const [params, setParams] = useSearchParams();
  const leadId = params.get("leadId") || params.get("lead_id") || "";
  const [q, setQ] = useState(params.get("q") || "");
  const [rows, setRows] = useState([]);
  const [lead, setLead] = useState(null);
  const [masters, setMasters] = useState(null);
  const period = usePeriodState();
  const needle = useDebouncedValue(String(q || "").trim(), 300);
  const loadSeq = useRef(0);
  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    return get("/payments", {
      ...period.params,
      ...(leadId ? { lead_id: leadId } : {}),
      ...(needle ? { q: needle } : {}),
    }).then((data) => { if (seq === loadSeq.current) setRows(data); }).catch(() => {
      if (seq !== loadSeq.current) return;
      setRows([]);
      toast.error("Could not load payments");
    });
  }, [period.params, leadId, needle]);
  useEffect(() => { load(); }, [load]);
  useEffect(() => { get("/masters").then(setMasters).catch(() => setMasters(null)); }, []);
  useEffect(() => {
    if (!leadId) { setLead(null); return undefined; }
    get(`/leads/${leadId}`).then(setLead).catch(() => setLead(null));
    return undefined;
  }, [leadId]);

  const clearLead = () => {
    const next = new URLSearchParams(params);
    next.delete("leadId");
    next.delete("lead_id");
    setParams(next, { replace: true });
  };

  const remove = async (r) => {
    const label = r.entryType === "Refund" ? "refund" : r.entryType === "DoReverse" ? "DO reverse" : "receipt";
    if (!window.confirm(`Permanently delete ${label} ${r.receiptNumber} (${inr(r.amount)}) for ${r.leadId}? This cannot be undone.`)) return;
    try {
      await del(`/payments/${r.receiptNumber}`);
      toast.success(`${r.receiptNumber} deleted`);
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Delete failed"));
    }
  };

  const total = rows.reduce((s, r) => s + Number(r.amount || 0), 0);
  const subtitle = leadId
    ? `${lead?.customerName || leadId} · ${rows.length} receipts · ${inr(total)}`
    : `${rows.length} receipts · ${inr(total)} collected`;
  const columns = [
    { key: "receiptNumber", label: "Receipt", mono: true, render: (r) => <span className="font-semibold text-cobalt">{r.receiptNumber}</span> },
    { key: "leadId", label: "Lead", mono: true },
    { key: "customerName", label: "Customer" },
    { key: "date", label: "Date", render: (r) => fmtDate(r.date) },
    { key: "amount", label: "Amount", align: "right", mono: true, render: (r) => <span className="font-semibold">{inr(r.amount)}</span> },
    { key: "paymentMode", label: "Mode", render: (r) => <Badge>{r.entryType === "Refund" ? "Refund" : r.entryType === "DoReverse" ? "DO reverse" : r.paymentMode}</Badge> },
    { key: "paymentReference", label: "UTR / cheque", mono: true, render: (r) => (
      <span data-testid={`payment-utr-${r.receiptNumber}`}>{r.paymentReference || "—"}</span>
    ) },
    { key: "outstandingBalance", label: "Balance", align: "right", mono: true, render: (r) => inr(r.outstandingBalance) },
    { key: "narration", label: "Narration" },
    ...(isOwner ? [{
      key: "act", label: "", align: "right",
      render: (r) => (
        <button
          type="button"
          data-testid={`delete-payment-${r.receiptNumber}`}
          onClick={(e) => { e.stopPropagation(); remove(r); }}
          className="text-ink-faint hover:text-red-600 inline-flex items-center"
          title="Delete receipt"
        >
          <Trash2 size={15} />
        </button>
      ),
    }] : []),
  ];
  return (
    <div>
      <PageHeader title="Payment Ledger" subtitle={subtitle} actions={<ReportActions onRefresh={load} />} />
      {leadId ? (
        <div className="flex flex-wrap items-center gap-2 mb-3 text-sm" data-testid="payments-lead-filter">
          <span className="text-ink-soft">Showing receipts for</span>
          <Badge>{lead?.customerName || leadId} · {leadId}</Badge>
          <button type="button" className="inline-flex items-center gap-1 text-xs text-cobalt" onClick={clearLead} data-testid="payments-show-all">
            <X size={12} /> Show all leads
          </button>
          <Link to="/accounts" className="text-xs text-ink-faint ml-auto">Back to Accounts</Link>
        </div>
      ) : (
        <LeadJump onOpen={(id) => {
          const next = new URLSearchParams(params);
          next.set("leadId", id);
          setParams(next, { replace: true });
        }} />
      )}
      {leadId && <AddReceiptForm leadId={leadId} masters={masters} onSaved={load} />}
      <PeriodBar month={period.month} year={period.year} onChange={period.onChange} />
      <div className="mb-3 max-w-sm">
        <Field label="Search UTR / receipt / customer">
          <Input data-testid="payments-utr-search" type="search" enterKeyHint="search" value={q} placeholder="UTR, receipt, name, lead"
            onChange={(e) => setQ(e.target.value)} />
        </Field>
      </div>
      <Table rowKey="receiptNumber" columns={columns} rows={rows}
        empty={q.trim() ? `No receipt matches “${q.trim()}” in this period` : "No receipts in this period"} />
    </div>
  );
}

function LeadJump({ onOpen }) {
  const [id, setId] = useState("");
  const go = () => {
    const next = String(id || "").trim().toUpperCase();
    if (!next) return toast.error("Enter a lead ID to record a receipt");
    onOpen(next);
  };
  return (
    <Card className="p-4 mb-4" data-testid="payments-lead-jump">
      <div className="text-sm font-semibold text-ink mb-1">Record a receipt</div>
      <p className="text-xs text-ink-soft mb-3">
        Enter the lead ID (from Accounts Dashboard, Lead Register, or the file). Cash / UPI / cheque / NEFT / Finance all post here.
      </p>
      <div className="flex flex-wrap gap-2 items-end">
        <div className="min-w-[12rem] flex-1">
          <Field label="Lead ID">
            <Input data-testid="payments-jump-lead" value={id} placeholder="LD2600…"
              onChange={(e) => setId(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); go(); } }} />
          </Field>
        </div>
        <Button data-testid="payments-jump-open" onClick={go}><Wallet size={15} /> Open lead</Button>
      </div>
    </Card>
  );
}

function AddReceiptForm({ leadId, masters, onSaved }) {
  const [form, setForm] = useState({ amount: "", paymentMode: "Cash", paymentReference: "", narration: "", financerName: "", financeFileNumber: "", date: todayISO() });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const add = async (allowExcess = false) => {
    if (!form.amount || +form.amount <= 0) return toast.error("Enter a valid amount");
    if (!form.date) return toast.error("Payment date is required");
    if (form.paymentMode === "Finance" && !form.financerName) return toast.error("Select a Financer for a Finance receipt");
    if (paymentRefRequired(form.paymentMode, form.amount) && !String(form.paymentReference || "").trim()) {
      return toast.error(`Enter the ${paymentRefLabel(form.paymentMode).toLowerCase()}`);
    }
    try {
      await post(`/leads/${leadId}/payments`, { ...form, amount: +form.amount, allowExcess });
      toast.success(`Receipt added · ${inr(+form.amount)}`);
      setForm({ amount: "", paymentMode: "Cash", paymentReference: "", narration: "", financerName: "", financeFileNumber: "", date: todayISO() });
      onSaved();
    } catch (e) {
      const detail = apiErrorMessage(e, "Could not add receipt");
      if (!allowExcess && /excess payment/i.test(detail)) {
        if (window.confirm(`${detail}\n\nRecord ₹${+form.amount} anyway and hold the surplus as excess?`)) {
          return add(true);
        }
        return undefined;
      }
      toast.error(detail);
    }
    return undefined;
  };
  return (
    <Card className="p-4 mb-4" data-testid="payments-add-receipt">
      <div className="text-sm font-semibold text-ink mb-3">Add receipt for this lead</div>
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 items-end">
        <Field label={amountLabel("Amount (₹)", form.amount)}><Input data-testid="ledger-payment-amount" type="number" value={form.amount} onChange={set("amount")} /></Field>
        <Field label="Date"><Input type="date" value={form.date} onChange={set("date")} /></Field>
        <Field label="Mode">
          <Select data-testid="ledger-payment-mode" value={form.paymentMode} onChange={set("paymentMode")}>
            {(masters?.paymentModes || ["Cash", "UPI", "Cheque", "NEFT", "Finance"]).map((m) => <option key={m}>{m}</option>)}
          </Select>
        </Field>
        <Field label={paymentRefLabel(form.paymentMode)}>
          <Input data-testid="ledger-payment-ref" value={form.paymentReference} onChange={set("paymentReference")}
            placeholder={form.paymentMode === "Cheque" ? "Cheque number" : "UTR / transaction number"} />
        </Field>
        <Field label="Narration"><Input value={form.narration} onChange={set("narration")} /></Field>
        <Button data-testid="ledger-add-payment-btn" onClick={() => add(false)}><Wallet size={15} /> Add Receipt</Button>
      </div>
      {form.paymentMode === "Finance" && (
        <div className="grid grid-cols-2 gap-3 mt-3">
          <Field label="Financer">
            <Select value={form.financerName} onChange={set("financerName")}><option value="">—</option>{(masters?.financers || []).map((f) => <option key={f}>{f}</option>)}</Select>
          </Field>
          <Field label="Finance File Number"><Input value={form.financeFileNumber} onChange={set("financeFileNumber")} placeholder="Auto-generated on save" /></Field>
        </div>
      )}
    </Card>
  );
}
