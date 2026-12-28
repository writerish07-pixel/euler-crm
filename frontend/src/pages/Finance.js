import React, { useEffect, useMemo, useState, useCallback, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { Landmark } from "lucide-react";
import { get, post, apiErrorMessage } from "../lib/api";
import { inr, fmtDate, todayISO } from "../lib/format";
import { PageHeader, Table, Badge, Button, Field, Input, Select, Card, Modal, useRevealOnOpen } from "../components/ui";
import { useAuth } from "../context/AuthContext";
import { useLeadDrawer, LeadLink } from "../components/LeadLink";
import PeriodBar from "../components/PeriodBar";
import ReportActions from "../components/ReportActions";
import { usePeriodState } from "../lib/period";

function openAmount(r) {
  const eff = Number(r?.effectiveOutstanding ?? r?.openOutstanding);
  if (Number.isFinite(eff)) return eff;
  const cash = Number(r?.fileOutstanding) || 0;
  const covered = Number(r?.taCoveredAmount) || 0;
  return Math.max(0, cash - covered);
}

function financerRollup(rows) {
  const map = new Map();
  for (const r of rows || []) {
    const key = (r.financer || "—").trim() || "—";
    const cur = map.get(key) || {
      financer: key,
      files: 0,
      pendingFiles: 0,
      sanctionedAmount: 0,
      receivedAgainstFile: 0,
      fileOutstanding: 0,
      taCoveredAmount: 0,
      openOutstanding: 0,
    };
    cur.files += 1;
    cur.sanctionedAmount += Number(r.sanctionedAmount) || 0;
    cur.receivedAgainstFile += Number(r.receivedAgainstFile) || 0;
    cur.fileOutstanding += Number(r.fileOutstanding) || 0;
    cur.taCoveredAmount += Number(r.taCoveredAmount) || 0;
    const open = openAmount(r);
    cur.openOutstanding += open;
    if (isPendingFile(r)) cur.pendingFiles += 1;
    map.set(key, cur);
  }
  return [...map.values()].sort((a, b) => b.openOutstanding - a.openOutstanding || a.financer.localeCompare(b.financer));
}

function isPendingFile(r) {
  if ((r?.status || "") === "Received") return false;
  return openAmount(r) > 0.01;
}

export default function Finance() {
  const { isMoneyDesk, isField, isExecutive } = useAuth();
  const [searchParams] = useSearchParams();
  const [rows, setRows] = useState([]);
  const [view, setView] = useState(() => {
    const q = (searchParams.get("view") || "").toLowerCase();
    return ["pending", "overdue", "all"].includes(q) ? q : "all";
  });
  const [receipt, setReceipt] = useState(false);
  const [shortfallFile, setShortfallFile] = useState(null);
  const [taTick, setTaTick] = useState(0);
  const period = usePeriodState();
  const load = useCallback(() => get("/finance", { view, ...period.params }).then(setRows).catch(() => {
    setRows([]);
    toast.error("Could not load finance files");
  }), [view, period.params]);
  useEffect(() => { load(); }, [load]);
  const views = [["all", "All Files"], ["pending", "Pending"], ["overdue", "Overdue"]];
  const [allFiles, setAllFiles] = useState([]);
  const [financerFilter, setFinancerFilter] = useState("");
  const [pendingOnly, setPendingOnly] = useState(() => searchParams.get("pending") === "1");
  useRevealOnOpen(financerFilter || (pendingOnly ? "pending" : ""), "finance-file-heading");
  useEffect(() => {
    if (!isMoneyDesk) return undefined;
    get("/finance", { view: "pending" }).then(setAllFiles);
    return undefined;
  }, [receipt, shortfallFile, isMoneyDesk]);

  const { openLead, drawer } = useLeadDrawer(load);
  const byFinancer = useMemo(() => financerRollup(rows), [rows]);
  const visible = useMemo(() => {
    let out = rows;
    if (financerFilter) {
      const key = financerFilter.toLowerCase();
      out = out.filter((r) => (r.financer || "").trim().toLowerCase() === key);
    }
    if (pendingOnly) out = out.filter(isPendingFile);
    return out;
  }, [rows, financerFilter, pendingOnly]);
  const pickFinancer = (name, { pending = false } = {}) => {
    const next = (name || "").trim();
    setFinancerFilter((cur) => {
      const same = cur === next;
      if (same && pendingOnly === pending) return "";
      return next;
    });
    setPendingOnly(!!pending && !!next);
  };

  return (
    <div data-testid="finance-register">
      <PageHeader
        title="Finance Register"
        subtitle={isExecutive
          ? "Your finance files only — disbursed vs still outstanding"
          : isField && !isMoneyDesk
          ? "Read-only · which financer has paid vs still outstanding"
          : "Financer files — committed vs disbursed"}
        actions={
          <div className="flex items-center gap-2">
            <div className="flex gap-1 bg-white rounded-lg p-1 border border-line shadow-card">
              {views.map(([k, l]) => (
                <button key={k} onClick={() => setView(k)} className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${view === k ? "bg-cobalt text-white" : "text-ink-soft hover:bg-zinc-100"}`}>{l}</button>
              ))}
            </div>
            <ReportActions onRefresh={load} />
            {isMoneyDesk && (
              <Button data-testid="record-financer-receipt-btn" onClick={() => setReceipt(true)}>
                <Landmark size={16} /> Record Financer Receipt
              </Button>
            )}
          </div>
        }
      />

      <PeriodBar month={period.month} year={period.year} onChange={period.onChange} />

      {isMoneyDesk && (
        <TradeAdvanceCard tick={taTick} onOpenLead={openLead} onChanged={() => { setTaTick((n) => n + 1); load(); }} />
      )}

      {byFinancer.length > 0 && (
        <Card className="p-5 mb-6" data-testid="finance-by-financer">
          <h3 className="font-heading font-bold text-ink mb-1">By financer</h3>
          <p className="text-xs text-ink-soft mb-3">
            Remaining is still open after cash receipts and Trade Advance cover. Click pending or remaining to list only open files.
          </p>
          <Table
            rowKey="financer"
            onRowClick={(r) => pickFinancer(r.financer, { pending: true })}
            rowClassName={(r) => (financerFilter === r.financer ? "bg-cobalt-tint" : undefined)}
            columns={[
              { key: "financer", label: "Financer", render: (r) => (
                <button type="button" className="text-left" onClick={(e) => { e.stopPropagation(); pickFinancer(r.financer); }}>
                  <Badge tone="bg-indigo-50 text-indigo-700 ring-indigo-600/20">{r.financer}</Badge>
                </button>
              ) },
              { key: "files", label: "Files", align: "right", render: (r) => (
                <button type="button" className="hover:underline" onClick={(e) => { e.stopPropagation(); pickFinancer(r.financer); }}>
                  {r.files}
                </button>
              ) },
              { key: "pendingFiles", label: "Pending", align: "right", render: (r) => (
                r.pendingFiles ? (
                  <button type="button" data-testid={`finance-pending-${r.financer}`}
                    className="text-amber-700 font-semibold hover:underline"
                    onClick={(e) => { e.stopPropagation(); pickFinancer(r.financer, { pending: true }); }}>
                    {r.pendingFiles}
                  </button>
                ) : "—"
              ) },
              { key: "sanctionedAmount", label: "Committed", align: "right", mono: true, render: (r) => inr(r.sanctionedAmount) },
              { key: "receivedAgainstFile", label: "Received", align: "right", mono: true, render: (r) => <span className="text-emerald-600">{inr(r.receivedAgainstFile)}</span> },
              { key: "openOutstanding", label: "Remaining", align: "right", mono: true, render: (r) => (
                <button
                  type="button"
                  data-testid={`finance-remaining-${r.financer}`}
                  onClick={(e) => { e.stopPropagation(); pickFinancer(r.financer, { pending: true }); }}
                  className={`hover:underline ${r.openOutstanding > 0 ? "text-red-600 font-semibold" : "text-ink"}`}
                  title={`Show ${r.financer} open files (after TA cover)`}
                >
                  {inr(r.openOutstanding)}
                </button>
              ) },
            ]}
            rows={byFinancer}
          />
        </Card>
      )}

      <div className="flex flex-wrap items-center justify-between gap-2 mb-3" data-testid="finance-file-heading">
        <div>
          <h3 className="font-heading font-bold text-ink">
            {financerFilter
              ? `${financerFilter} ${pendingOnly ? "pending files" : "files"}`
              : (pendingOnly ? "Pending files" : "Files")}
          </h3>
          <p className="text-xs text-ink-soft">
            {financerFilter
              ? `${visible.length} file${visible.length === 1 ? "" : "s"} for this financer — click a lead to open it`
              : `${visible.length} files · click pending or remaining above to split the list`}
          </p>
        </div>
        {financerFilter && (
          <Button variant="secondary" data-testid="finance-clear-financer" onClick={() => setFinancerFilter("")}>
            Show all financers
          </Button>
        )}
      </div>

      <Table
        rowKey="fileNumber"
        columns={[
          { key: "fileNumber", label: "File #", mono: true, render: (r) => <span className="font-semibold text-cobalt">{r.fileNumber}</span> },
          { key: "leadId", label: "Lead", render: (r) => <LeadLink leadId={r.leadId} onOpen={openLead} /> },
          { key: "customerName", label: "Customer", render: (r) => (
            <div>
              {r.leadId
                ? <button type="button" className="font-semibold text-left hover:underline" onClick={() => openLead(r.leadId)}>{r.customerName}</button>
                : <span className="font-semibold">{r.customerName}</span>}
              {r.executive ? <div className="text-[11px] text-ink-faint">{r.executive}</div> : null}
            </div>
          ) },
          { key: "financer", label: "Financer", render: (r) => <Badge tone="bg-indigo-50 text-indigo-700 ring-indigo-600/20">{r.financer}</Badge> },
          { key: "sanctionedAmount", label: "Committed", align: "right", mono: true, render: (r) => inr(r.sanctionedAmount) },
          { key: "receivedAgainstFile", label: "Disbursed", align: "right", mono: true, render: (r) => <span className="text-emerald-600">{inr(r.receivedAgainstFile)}</span> },
          { key: "taCoveredAmount", label: "TA covered", align: "right", mono: true, render: (r) => (
            (Number(r.taCoveredAmount) || 0) > 0.01
              ? <span className="text-amber-700" title="Dealer Trade Advance allocated against this file">{inr(r.taCoveredAmount)}</span>
              : "—"
          ) },
          { key: "openOutstanding", label: "Open", align: "right", mono: true, render: (r) => {
            const open = openAmount(r);
            return <span className={open > 0.01 ? "text-red-600 font-semibold" : ""}>{inr(open)}</span>;
          } },
          { key: "status", label: "Status", render: (r) => (
            <div className="flex flex-wrap gap-1">
              <Badge>{r.status}</Badge>
              {(Number(r.taCoveredAmount) || 0) > 0.01 && openAmount(r) <= 0.01 && r.status !== "Received" && (
                <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">TA covered</Badge>
              )}
            </div>
          ) },
          { key: "lastPaymentDate", label: "Last Receipt", render: (r) => fmtDate(r.lastPaymentDate) },
          ...(isMoneyDesk ? [{
            key: "actions", label: "", render: (r) => (
              isPendingFile(r) ? (
                <Button
                  variant="secondary"
                  className="!py-1 !px-2 text-xs"
                  data-testid={`finance-settle-${r.fileNumber}`}
                  onClick={(e) => { e.stopPropagation(); setShortfallFile(r); }}
                >
                  Settle remaining
                </Button>
              ) : null
            ),
          }] : []),
        ]}
        rows={visible}
        empty={financerFilter
          ? `No files for ${financerFilter} in this view`
          : "No finance files — created automatically when a Finance-mode payment is recorded on a lead"}
      />
      {drawer}
      {receipt && isMoneyDesk && (
        <FinanceReceiptModal files={allFiles} onClose={() => setReceipt(false)} onDone={() => { setReceipt(false); load(); }} />
      )}
      {shortfallFile && isMoneyDesk && (
        <FinanceShortfallModal
          file={shortfallFile}
          onClose={() => setShortfallFile(null)}
          onDone={() => { setShortfallFile(null); load(); }}
        />
      )}
    </div>
  );
}

function TradeAdvanceDeleteModal({ trancheId, onClose, onDone }) {
  const [preview, setPreview] = useState(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const path = `/trade-advances/${encodeURIComponent(trancheId)}`;

  const loadPreview = useCallback(async () => {
    try {
      setPreview(await get(`${path}/delete-preview`));
    } catch (e) {
      setPreview(null);
      setError(apiErrorMessage(e, "Could not load Trade Advance adjustments"));
    }
  }, [path]);

  useEffect(() => { loadPreview(); }, [loadPreview]);

  const submit = async () => {
    if (busy || !preview) return;
    setBusy(true);
    setError("");
    try {
      const result = await post(`${path}/delete`, {
        reason: reason.trim(), revision: preview.revision,
      }, { retry: false });
      const reversed = Number(result?.reversedAmount) || 0;
      toast.success(reversed > 0
        ? `Trade Advance deleted — reversed ${inr(reversed)} of adjustments`
        : "Trade Advance deleted");
      onDone();
    } catch (e) {
      const message = apiErrorMessage(e, "Could not delete Trade Advance");
      setError(message);
      if (e?.response?.status === 409) {
        setPreview(null);
        await loadPreview();
      }
      setBusy(false);
    }
  };

  const adjustments = preview?.adjustments || [];
  return (
    <Modal onClose={() => { if (!busy) onClose(); }} width="max-w-2xl">
      <div className="overflow-y-auto overscroll-contain p-6" data-testid="ta-delete-modal">
        <h3 className="font-heading text-lg font-bold text-ink mb-1">Delete Trade Advance?</h3>
        {error ? <p role="alert" className="text-sm text-rose-700 mb-3">{error}</p> : null}
        {!preview && !error ? <p className="text-sm text-ink-soft">Loading adjustments…</p> : null}
        {preview && (
          <>
            <p className="text-sm text-ink mb-3">
              <strong>{preview.financer}</strong> · {inr(preview.drawnAmount)} · drawn {fmtDate(preview.drawnOn)}
              {preview.reference ? ` · ${preview.reference}` : ""}
            </p>
            {adjustments.length > 0 ? (
              <>
                <p className="text-sm text-ink-soft mb-3">
                  Deleting this Trade Advance will reverse {inr(preview.reversedAmount)} of adjustments.
                  Those amounts will become outstanding again with the financer, unless the finance file
                  has already been received or settled.
                </p>
                <div className="overflow-x-auto border border-line rounded-lg mb-3">
                  <table className="w-full text-sm">
                    <thead className="bg-zinc-50 text-xs text-ink-soft">
                      <tr>
                        <th className="text-left p-2">File / Lead</th>
                        <th className="text-left p-2">Customer</th>
                        <th className="text-right p-2">Adjustment to reverse</th>
                      </tr>
                    </thead>
                    <tbody>
                      {adjustments.map((a, i) => (
                        <tr key={i} className="border-t border-line">
                          <td className="p-2">{a.financeFileNumber || a.leadId || "—"}</td>
                          <td className="p-2">{a.customerName || "—"}</td>
                          <td className="p-2 text-right whitespace-nowrap">{inr(a.amount)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <p className="text-sm text-ink-soft mb-3">This Trade Advance has no adjustments to reverse.</p>
            )}
            {Number(preview.repaid) > 0 ? (
              <p className="text-sm text-amber-700 mb-3">
                This Trade Advance has {inr(preview.repaid)} recorded as repaid. Deleting it will also remove that repayment record.
              </p>
            ) : null}
            <p className="text-xs text-ink-soft mb-4">
              Customer payments and adjustments from other Trade Advances will stay as they are.
            </p>
            <Field label="Reason (optional)">
              <Input data-testid="ta-delete-reason" value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Wrong amount or wrong financer" disabled={busy || preview.deletionPending} />
            </Field>
          </>
        )}
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="secondary" onClick={onClose} disabled={busy} data-testid="ta-delete-cancel">Cancel</Button>
          <Button variant="danger" onClick={submit} disabled={busy || !preview} data-testid="ta-confirm-delete-btn">
            {busy ? "Deleting…" : "Delete Trade Advance"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function TradeAdvanceAdjustedFiles({ financers, refreshKey, selectedFinancer, setSelectedFinancer,
                                      selectedTranche, setSelectedTranche, onOpenLead }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [search, setSearch] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setError("");
    setData(null);
    get("/trade-advances/adjusted-files")
      .then((d) => { if (!cancelled) setData(d); })
      .catch((e) => {
        if (!cancelled) setError(apiErrorMessage(e, "Could not load files adjusted against Trade Advance"));
      });
    return () => { cancelled = true; };
  }, [refreshKey, retry]);

  const norm = (v) => String(v || "").trim().toLowerCase();
  const options = useMemo(() => {
    const map = new Map();
    [...(data?.financers || []).map((f) => f.financer), ...(financers || [])].forEach((f) => {
      const key = norm(f);
      if (key && !map.has(key)) map.set(key, String(f).trim());
    });
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]));
  }, [data, financers]);

  const financerRows = (data?.rows || []).filter(
    (r) => !selectedFinancer || norm(r.financer) === selectedFinancer);
  const tranches = useMemo(() => {
    const map = new Map();
    (data?.rows || []).forEach((r) => {
      if (!selectedFinancer || norm(r.financer) === selectedFinancer) {
        if (!map.has(r.trancheId)) map.set(r.trancheId, r);
      }
    });
    return [...map.values()];
  }, [data, selectedFinancer]);

  const term = norm(search);
  const visible = financerRows.filter((r) => {
    if (selectedTranche && r.trancheId !== selectedTranche) return false;
    if (!term) return true;
    return [r.fileNumber, r.leadId, r.customerName, r.financer, r.reference, r.trancheId]
      .some((v) => norm(v).includes(term));
  });
  const total = Math.round(visible.reduce((sum, r) => sum + (Number(r.adjustedAmount) || 0), 0) * 100) / 100;
  const fileCount = new Set(visible.map((r) => r.fileNumber || r.leadId || r.id)).size;

  const summaries = (data?.financers || []).filter((f) => f.fileCount > 0);

  return (
    <div data-testid="ta-adjusted-files">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-3">
        <Field label="Financer">
          <Select data-testid="ta-adjusted-financer" value={selectedFinancer}
            onChange={(e) => { setSelectedFinancer(e.target.value); setSelectedTranche(""); }}>
            <option value="">All financers</option>
            {options.map(([key, name]) => <option key={key} value={key}>{name}</option>)}
          </Select>
        </Field>
        <Field label="Trade Advance">
          <Select data-testid="ta-adjusted-tranche" value={selectedTranche}
            onChange={(e) => setSelectedTranche(e.target.value)}>
            <option value="">All Trade Advances</option>
            {tranches.map((r) => (
              <option key={r.trancheId} value={r.trancheId}>
                {r.financer} · {inr(r.drawnAmount)} · {fmtDate(r.drawnOn)}{r.reference ? ` · ${r.reference}` : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Search">
          <Input data-testid="ta-adjusted-search" value={search} onChange={(e) => setSearch(e.target.value)}
            placeholder="File #, lead or customer" />
        </Field>
      </div>

      {error ? (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-rose-700">
          <span>{error}</span>
          <Button variant="secondary" onClick={() => setRetry((n) => n + 1)}>Retry</Button>
        </div>
      ) : !data ? (
        <p className="text-sm text-ink-soft py-4">Loading adjusted files…</p>
      ) : (
        <>
          {!selectedFinancer && summaries.length > 0 && (
            <div className="flex flex-wrap gap-2 mb-3" data-testid="ta-adjusted-financer-summary">
              {summaries.map((f) => (
                <Button key={norm(f.financer)} variant="secondary" className="!py-1 !px-2 text-xs"
                  data-testid={`ta-adjusted-by-${f.financer}`}
                  onClick={() => { setSelectedFinancer(norm(f.financer)); setSelectedTranche(""); }}>
                  {f.financer}: {f.fileCount} file{f.fileCount === 1 ? "" : "s"} · {inr(f.adjustedAmount)}
                </Button>
              ))}
            </div>
          )}
          <div className="flex flex-wrap justify-between gap-2 mb-2 text-sm" data-testid="ta-adjusted-summary">
            <span>{fileCount} file{fileCount === 1 ? "" : "s"} adjusted</span>
            <span>Total adjusted against TA: <strong>{inr(total)}</strong></span>
          </div>
          <Table
            rowKey="id"
            rows={visible}
            empty="No files adjusted against Trade Advance for this selection"
            columns={[
              { key: "financer", label: "Financer", render: (r) => <Badge tone="bg-indigo-50 text-indigo-700 ring-indigo-600/20">{r.financer}</Badge> },
              { key: "fileNumber", label: "File #", mono: true, render: (r) => r.fileNumber || "—" },
              { key: "leadId", label: "Lead", render: (r) => <LeadLink leadId={r.leadId} onOpen={onOpenLead} /> },
              { key: "customerName", label: "Customer", render: (r) => r.customerName || "—" },
              { key: "trancheId", label: "Trade Advance", render: (r) => (
                <div>
                  <div>{inr(r.drawnAmount)} · {fmtDate(r.drawnOn)}</div>
                  <div className="text-xs text-ink-soft">{r.reference || r.trancheId}</div>
                </div>
              ) },
              { key: "adjustedOn", label: "Adjusted on", render: (r) => fmtDate(r.adjustedOn) },
              { key: "adjustedAmount", label: "TA adjusted", align: "right", mono: true, render: (r) => inr(r.adjustedAmount) },
              { key: "remaining", label: "File remaining", align: "right", mono: true,
                render: (r) => r.remaining == null ? "—" : inr(r.remaining) },
            ]}
          />
        </>
      )}
    </div>
  );
}

function TradeAdvanceCard({ tick, onChanged, onOpenLead }) {
  const { isOwner } = useAuth();
  const [tab, setTab] = useState("draws");
  const [selectedFinancer, setSelectedFinancer] = useState("");
  const [selectedTranche, setSelectedTranche] = useState("");
  const [refreshKey, setRefreshKey] = useState(0);
  const [rows, setRows] = useState([]);
  const [financers, setFinancers] = useState([]);
  const [draw, setDraw] = useState(false);
  const [repayId, setRepayId] = useState("");
  const [deleteId, setDeleteId] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const loadSeq = useRef(0);
  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    setRefreshKey((n) => n + 1);
    const request = isOwner
      ? Promise.all([
          get("/trade-advances", { status: showClosed ? "Closed" : "Open" }),
          get("/trade-advances", { status: "Deleting" }),
        ]).then(([main, pending]) => showClosed ? main : [...main, ...pending])
      : get("/trade-advances", { status: "Open" });
    request
      .then((data) => { if (seq === loadSeq.current) setRows(data); })
      .catch(() => { if (seq === loadSeq.current) setRows([]); });
  }, [isOwner, showClosed]);
  useEffect(() => { load(); }, [load, tick]);
  useEffect(() => {
    get("/masters").then((m) => setFinancers(m?.financers || [])).catch(() => setFinancers([]));
  }, []);

  return (
    <Card className="p-5 mb-6" data-testid="trade-advance-card">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <div>
          <h3 className="font-heading font-bold text-ink">Trade Advance</h3>
          <p className="text-xs text-ink-soft">
            Dealer OD from the financer. Finance-mode receipts auto-deduct the oldest open tranche and
            cover that file&apos;s open amount (not cash Disbursed). WhatsApp daily at 10:30 IST.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {isOwner && tab === "draws" && (
            <Button variant="secondary" data-testid="ta-toggle-closed"
              onClick={() => { setRows([]); setShowClosed((v) => !v); }}>
              {showClosed ? "Show open TA" : "Show closed TA"}
            </Button>
          )}
          <Button data-testid="ta-record-draw-btn" onClick={() => setDraw(true)}>
            Record TA draw
          </Button>
        </div>
      </div>
      <div className="flex flex-wrap gap-2 my-3" role="tablist" aria-label="Trade Advance views">
        {[["draws", "Trade Advances"], ["adjusted", "Adjusted files"]].map(([key, label]) => (
          <button key={key} type="button" role="tab" aria-selected={tab === key}
            data-testid={`ta-tab-${key}`}
            onClick={() => setTab(key)}
            className={`px-3 py-1.5 text-sm rounded-md ${tab === key ? "bg-cobalt text-white" : "bg-white text-ink ring-1 ring-inset ring-line"}`}>
            {label}
          </button>
        ))}
      </div>
      {tab === "adjusted" ? (
        <TradeAdvanceAdjustedFiles
          financers={financers}
          refreshKey={refreshKey}
          selectedFinancer={selectedFinancer}
          setSelectedFinancer={setSelectedFinancer}
          selectedTranche={selectedTranche}
          setSelectedTranche={setSelectedTranche}
          onOpenLead={onOpenLead}
        />
      ) : (
      <Table
        rowKey="trancheId"
        columns={[
          { key: "financer", label: "Financer", render: (r) => <Badge tone="bg-indigo-50 text-indigo-700 ring-indigo-600/20">{r.financer}</Badge> },
          { key: "drawnAmount", label: "Drawn", align: "right", mono: true, render: (r) => inr(r.drawnAmount) },
          { key: "consumed", label: "Consumed", align: "right", mono: true, render: (r) => (
            Number(r.consumed) > 0 && r.status !== "Deleting" ? (
              <button type="button" className="text-cobalt underline underline-offset-2"
                title="View files adjusted against this Trade Advance"
                data-testid={`ta-view-files-${r.trancheId}`}
                onClick={() => {
                  setSelectedFinancer(String(r.financer || "").trim().toLowerCase());
                  setSelectedTranche(r.trancheId);
                  setTab("adjusted");
                }}>
                {inr(r.consumed)}
              </button>
            ) : inr(r.consumed)
          ) },
          { key: "balance", label: "Balance", align: "right", mono: true, render: (r) => (
            <span className={r.balance < 1000000 ? "text-amber-700 font-semibold" : ""}>{inr(r.balance)}</span>
          ) },
          { key: "drawnOn", label: "Drawn", render: (r) => fmtDate(r.drawnOn) },
          { key: "dueOn", label: "Due", render: (r) => fmtDate(r.dueOn) },
          { key: "daysLeft", label: "Days left", align: "right", render: (r) => (
            <span className={r.daysLeft <= 5 ? "text-red-600 font-semibold" : ""}>{r.daysLeft}</span>
          ) },
          { key: "actions", label: "", render: (r) => (
            <div className="flex flex-wrap gap-1">
              {r.status !== "Closed" && r.status !== "Deleting" && (
                <Button variant="secondary" className="!py-1 !px-2 text-xs"
                  data-testid={`ta-repay-${r.trancheId}`}
                  onClick={() => setRepayId(r.trancheId)}>Clear / repay</Button>
              )}
              {isOwner && (
                <Button variant="secondary" className="!py-1 !px-2 text-xs !text-red-600"
                  data-testid={`ta-delete-${r.trancheId}`}
                  onClick={() => setDeleteId(r.trancheId)}>
                  {r.status === "Deleting" ? "Retry delete" : "Delete"}
                </Button>
              )}
            </div>
          ) },
        ]}
        rows={rows}
        empty={showClosed ? "No closed Trade Advance" : "No open Trade Advance — record a draw when the financer credits the dealer"}
      />
      )}
      {draw && (
        <TradeAdvanceDrawModal
          financers={financers}
          onClose={() => setDraw(false)}
          onDone={() => { setDraw(false); load(); onChanged?.(); }}
        />
      )}
      {repayId && (
        <TradeAdvanceRepayModal
          tranche={rows.find((r) => r.trancheId === repayId)}
          onClose={() => setRepayId("")}
          onDone={() => { setRepayId(""); load(); onChanged?.(); }}
        />
      )}
      {deleteId && isOwner && (
        <TradeAdvanceDeleteModal
          trancheId={deleteId}
          onClose={() => { setDeleteId(""); load(); onChanged?.(); }}
          onDone={() => {
            if (selectedTranche === deleteId) setSelectedTranche("");
            setDeleteId(""); load(); onChanged?.();
          }}
        />
      )}
    </Card>
  );
}

function TradeAdvanceDrawModal({ financers, onClose, onDone }) {
  const options = financers?.length ? financers : ["Shriram", "Cholamandalam", "Mahindra Finance", "HDFC BANK"];
  const [form, setForm] = useState({
    financer: options[0] || "", amount: "", drawnOn: todayISO(), reference: "",
  });
  const [busy, setBusy] = useState(false);
  const [reviewFiles, setReviewFiles] = useState(null);
  const [choices, setChoices] = useState({});
  const [reviewError, setReviewError] = useState("");
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const round = (n) => Math.round(n * 100) / 100;

  const loadReview = async (financer) => {
    const files = await get("/trade-advances/open-files", { financer });
    if (!Array.isArray(files)) throw new Error("Could not load open finance files");
    return files;
  };

  const save = async (files) => {
    const financer = String(form.financer || "").trim();
    const row = await post("/trade-advances", {
      financer, amount: +form.amount, drawnOn: form.drawnOn, reference: form.reference,
      adjustFileNumbers: files.filter((f) => choices[f.fileNumber] === true).map((f) => f.fileNumber),
      reviewedFileNumbers: files.map((f) => f.fileNumber),
    });
    const back = Number(row?.backAdjusted) || 0;
    const n = Number(row?.backAdjustedFiles) || 0;
    if (back > 0) {
      toast.success(`Trade Advance recorded — adjusted ${inr(back)} against ${n} open finance file${n === 1 ? "" : "s"}`);
    } else {
      toast.success("Trade Advance recorded");
    }
    onDone();
  };

  const submit = async () => {
    if (busy) return;
    const financer = String(form.financer || "").trim();
    if (!financer) return toast.error("Select a financer (same list as Finance receipts)");
    if (!form.amount || +form.amount <= 0) return toast.error("Enter a valid amount");
    setBusy(true);
    try {
      let files;
      try {
        files = await loadReview(financer);
      } catch (e) {
        toast.error(apiErrorMessage(e, "Could not load open finance files. Try again."));
        setBusy(false);
        return;
      }
      setChoices({});
      setReviewError("");
      if (files.length) {
        setReviewFiles(files);
        setBusy(false);
        return;
      }
      await save([]);
    } catch (e) {
      if (e?.response?.status === 409) {
        try {
          const files = await loadReview(financer);
          if (files.length) {
            setReviewFiles(files);
            setChoices({});
            setReviewError(apiErrorMessage(e, "Open finance files changed. Review the files again."));
            setBusy(false);
            return;
          }
        } catch (_) {
          // Show the original error below.
        }
      }
      toast.error(apiErrorMessage(e, "Could not record Trade Advance"));
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (busy || !reviewFiles) return;
    setBusy(true);
    try {
      await save(reviewFiles);
    } catch (e) {
      if (e?.response?.status === 409) {
        try {
          const files = await loadReview(String(form.financer || "").trim());
          setReviewFiles(files.length ? files : null);
          setChoices({});
          const message = apiErrorMessage(e, "Open finance files changed. Review the files again.");
          setReviewError(message);
          toast.error(message);
          setBusy(false);
          return;
        } catch (_) {
          setReviewFiles(null);
          setChoices({});
        }
      }
      toast.error(apiErrorMessage(e, "Could not record Trade Advance"));
      setBusy(false);
    }
  };

  if (reviewFiles) {
    let remaining = round(+form.amount || 0);
    const preview = reviewFiles.map((f) => {
      const outstanding = Number(f.outstanding) || 0;
      const yes = choices[f.fileNumber] === true;
      const adjusted = yes ? round(Math.min(remaining, outstanding)) : 0;
      remaining = round(remaining - adjusted);
      return { ...f, yes, adjusted, after: round(outstanding - adjusted) };
    });
    const totalAdjusted = round((+form.amount || 0) - remaining);
    const markAll = (value) => setChoices(
      Object.fromEntries(reviewFiles.map((f) => [f.fileNumber, value])));
    return (
      <Modal onClose={() => { if (!busy) onClose(); }} width="max-w-3xl">
        <div className="overflow-y-auto overscroll-contain p-6" data-testid="ta-adjust-review">
          <h3 className="font-heading text-lg font-bold text-ink mb-1">Adjust open finance files?</h3>
          <p className="text-sm text-ink-soft mb-4">
            {form.financer} has open finance files. Choose Yes for each file to adjust against this
            Trade Advance of {inr(+form.amount)}. Files marked No will remain outstanding with {form.financer}.
          </p>
          {reviewError ? <p role="alert" className="text-sm text-rose-700 mb-3">{reviewError}</p> : null}
          <div className="flex flex-wrap gap-2 mb-3">
            <Button type="button" variant="secondary" disabled={busy} onClick={() => markAll(true)} data-testid="ta-all-yes">All Yes</Button>
            <Button type="button" variant="secondary" disabled={busy} onClick={() => markAll(false)} data-testid="ta-all-no">All No</Button>
          </div>
          <div className="overflow-x-auto border border-line rounded-lg">
            <table className="w-full text-sm">
              <thead className="bg-zinc-50 text-xs text-ink-soft">
                <tr>
                  <th className="text-left p-2">File / Customer</th>
                  <th className="text-right p-2">Outstanding</th>
                  <th className="text-center p-2">Adjust with TA</th>
                  <th className="text-right p-2">TA adjustment</th>
                  <th className="text-right p-2">Remaining outstanding</th>
                </tr>
              </thead>
              <tbody>
                {preview.map((f) => (
                  <tr key={f.fileNumber} className="border-t border-line" data-testid={`ta-file-${f.fileNumber}`}>
                    <td className="p-2">
                      <div className="font-semibold">{f.fileNumber}</div>
                      <div className="text-xs text-ink-soft">{f.customerName}</div>
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">{inr(f.outstanding)}</td>
                    <td className="p-2">
                      <div className="flex justify-center gap-1" role="group" aria-label={`Adjust ${f.fileNumber} with Trade Advance`}>
                        <Button type="button" variant={f.yes ? "primary" : "secondary"} aria-pressed={f.yes}
                          disabled={busy} data-testid={`ta-yes-${f.fileNumber}`}
                          onClick={() => setChoices((c) => ({ ...c, [f.fileNumber]: true }))}>Yes</Button>
                        <Button type="button" variant={!f.yes ? "primary" : "secondary"} aria-pressed={!f.yes}
                          disabled={busy} data-testid={`ta-no-${f.fileNumber}`}
                          onClick={() => setChoices((c) => ({ ...c, [f.fileNumber]: false }))}>No</Button>
                      </div>
                    </td>
                    <td className="p-2 text-right whitespace-nowrap">{inr(f.adjusted)}</td>
                    <td className="p-2 text-right whitespace-nowrap">{inr(f.after)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="flex flex-wrap justify-between gap-2 mt-4 text-sm" data-testid="ta-adjust-summary">
            <span>Total TA adjustment: <strong>{inr(totalAdjusted)}</strong></span>
            <span>Remaining TA balance: <strong>{inr(remaining)}</strong></span>
          </div>
          {preview.some((f) => f.yes && f.after > 0.01) ? (
            <p className="text-xs text-amber-700 mt-2">
              This Trade Advance does not cover all selected files. Files are adjusted in the order shown, and any uncovered amount remains outstanding.
            </p>
          ) : null}
          <div className="flex flex-wrap justify-end gap-2 mt-5">
            <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
            <Button variant="secondary" disabled={busy} data-testid="ta-review-back"
              onClick={() => { setReviewFiles(null); setChoices({}); setReviewError(""); }}>Back</Button>
            <Button data-testid="ta-confirm-draw-btn" onClick={confirm} disabled={busy}>
              {busy ? "Saving…" : "Confirm and save"}
            </Button>
          </div>
        </div>
      </Modal>
    );
  }

  return (
    <Modal onClose={onClose} width="max-w-lg">
      <div className="overflow-y-auto overscroll-contain p-6" data-testid="ta-draw-modal">
        <h3 className="font-heading text-lg font-bold text-ink mb-1">Record Trade Advance draw</h3>
        <p className="text-xs text-ink-soft mb-4">
          Money the financer credited to the dealership (dealer OD). Due in 30 days from the drawn date.
          Use the same financer name as Finance receipts so auto-deduct matches.
          If that financer already has open finance outstanding, you can choose which files to adjust before saving.
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Financer">
            <Select data-testid="ta-financer" value={form.financer} onChange={set("financer")}>
              <option value="">— Select —</option>
              {options.map((f) => <option key={f} value={f}>{f}</option>)}
            </Select>
          </Field>
          <Field label="Amount (₹)">
            <Input data-testid="ta-amount" type="number" value={form.amount} onChange={set("amount")} placeholder="10000000" />
          </Field>
          <Field label="Drawn on">
            <Input data-testid="ta-drawn-on" type="date" value={form.drawnOn} onChange={set("drawnOn")} />
          </Field>
          <Field label="Reference">
            <Input value={form.reference} onChange={set("reference")} placeholder="UTR / note" />
          </Field>
        </div>
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button data-testid="ta-save-draw-btn" onClick={submit} disabled={busy}>
            {busy ? "Saving…" : "Save draw"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function TradeAdvanceRepayModal({ tranche, onClose, onDone }) {
  const [amount, setAmount] = useState(tranche ? String(tranche.balance) : "");
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!tranche || busy) return;
    if (!amount || +amount <= 0) return toast.error("Enter a valid amount");
    setBusy(true);
    try {
      await post(`/trade-advances/${encodeURIComponent(tranche.trancheId)}/repay`, { amount: +amount });
      toast.success("Trade Advance cleared");
      onDone();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not clear Trade Advance"));
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} width="max-w-md">
      <div className="overflow-y-auto overscroll-contain p-6" data-testid="ta-repay-modal">
        <h3 className="font-heading text-lg font-bold text-ink mb-1">Clear Trade Advance</h3>
        <p className="text-xs text-ink-soft mb-4">
          {tranche?.financer} · drawn {fmtDate(tranche?.drawnOn)} · balance {inr(tranche?.balance)}
        </p>
        <Field label="Repay amount (₹)">
          <Input data-testid="ta-repay-amount" type="number" value={amount}
            onChange={(e) => setAmount(e.target.value)} disabled={busy} />
        </Field>
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button data-testid="ta-save-repay-btn" onClick={submit} disabled={busy}>
            {busy ? "Saving…" : "Clear balance"}
          </Button>
        </div>
      </div>
    </Modal>
  );
}

function FinanceReceiptModal({ files, onClose, onDone }) {
  const [fileNumber, setFileNumber] = useState("");
  const [form, setForm] = useState({ amount: "", date: todayISO(), reference: "" });
  const sel = files.find((f) => f.fileNumber === fileNumber);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async () => {
    if (!sel) return toast.error("Select a finance file");
    if (!form.amount || +form.amount <= 0) return toast.error("Enter a valid amount");
    try {
      await post(`/finance/${encodeURIComponent(sel.fileNumber)}/receipt`, { amount: +form.amount, date: form.date, reference: form.reference });
      toast.success("Financer receipt recorded");
      onDone();
    } catch (e) { toast.error(apiErrorMessage(e, "Failed")); }
  };
  return (
    <Modal onClose={onClose} width="max-w-lg">
      <div className="overflow-y-auto overscroll-contain p-6">
        <h3 className="font-heading text-lg font-bold text-ink mb-1">Record Financer Receipt</h3>
        <p className="text-xs text-ink-soft mb-4">Money actually disbursed by the financer. This does not change the customer's outstanding.</p>
        <Field label="Finance file (financer · customer · outstanding)">
          <Select data-testid="finance-receipt-select" value={fileNumber} onChange={(e) => setFileNumber(e.target.value)}>
            <option value="">— Select —</option>
            {files.map((f) => <option key={f.fileNumber} value={f.fileNumber}>{f.fileNumber} · {f.financer} · {f.customerName} · {inr(f.fileOutstanding)}</option>)}
          </Select>
        </Field>
        {sel && (
          <div className="grid grid-cols-3 gap-3 mt-3">
            <Field label="Amount Received (₹)"><Input data-testid="finance-receipt-amount" type="number" value={form.amount} onChange={set("amount")} placeholder={String(sel.fileOutstanding)} /></Field>
            <Field label="Date"><Input type="date" value={form.date} onChange={set("date")} /></Field>
            <Field label="Reference / UTR"><Input value={form.reference} onChange={set("reference")} /></Field>
          </div>
        )}
        {sel && <p className="text-xs text-ink-soft mt-2">Outstanding: <span className="font-mono font-semibold text-red-600">{inr(sel.fileOutstanding)}</span></p>}
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button data-testid="save-finance-receipt-btn" onClick={submit}>Record Receipt</Button>
        </div>
      </div>
    </Modal>
  );
}

function FinanceShortfallModal({ file, onClose, onDone }) {
  const max = openAmount(file);
  const [form, setForm] = useState({
    amount: String(max || ""), date: todayISO(), reason: "", mode: "customer",
  });
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const submit = async () => {
    if (busy || !file) return;
    if (!form.amount || +form.amount <= 0) return toast.error("Enter a valid amount");
    if (+form.amount > max + 0.01) return toast.error(`At most ${inr(max)} is still open on this file`);
    if (form.mode === "finance" && !(form.reason || "").trim()) {
      return toast.error("Reason is required when settling in finance");
    }
    setBusy(true);
    try {
      const r = await post(`/finance/${encodeURIComponent(file.fileNumber)}/settle`, {
        amount: +form.amount, date: form.date, reason: form.reason, mode: form.mode,
      });
      if (form.mode === "finance") {
        toast.success(`₹${(+form.amount).toLocaleString("en-IN")} settled in finance · file closed without charging customer`);
      } else {
        toast.success(
          `₹${(+form.amount).toLocaleString("en-IN")} moved to customer collectable`
          + (r?.customerOutstanding != null ? ` · customer OS ${inr(r.customerOutstanding)}` : ""),
        );
      }
      onDone();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not settle remaining"));
      setBusy(false);
    }
  };
  return (
    <Modal onClose={onClose} width="max-w-lg">
      <div className="overflow-y-auto overscroll-contain p-6" data-testid="finance-settle-modal">
        <h3 className="font-heading text-lg font-bold text-ink mb-1">Settle remaining</h3>
        <p className="text-xs text-ink-soft mb-4">
          Financer short / leftover. Choose whether to recover it from the customer or close it
          on the finance file without charging the customer.
        </p>
        <p className="text-sm text-ink mb-3">
          <span className="font-semibold text-cobalt">{file?.fileNumber}</span>
          {" · "}{file?.financer}{" · "}{file?.customerName}
        </p>
        <div className="grid grid-cols-1 gap-2 mb-3" role="radiogroup" aria-label="Settle mode">
          <label className={`flex items-start gap-2 rounded-lg border p-3 cursor-pointer ${form.mode === "customer" ? "border-cobalt bg-cobalt-tint/40" : "border-line"}`}>
            <input type="radio" name="settle-mode" className="mt-1" checked={form.mode === "customer"}
              data-testid="finance-settle-mode-customer"
              onChange={() => setForm((f) => ({ ...f, mode: "customer" }))} disabled={busy} />
            <span>
              <span className="font-semibold text-ink text-sm">Recover from customer</span>
              <span className="block text-xs text-ink-soft">Shrinks the file and reopens the same amount as customer outstanding.</span>
            </span>
          </label>
          <label className={`flex items-start gap-2 rounded-lg border p-3 cursor-pointer ${form.mode === "finance" ? "border-cobalt bg-cobalt-tint/40" : "border-line"}`}>
            <input type="radio" name="settle-mode" className="mt-1" checked={form.mode === "finance"}
              data-testid="finance-settle-mode-finance"
              onChange={() => setForm((f) => ({ ...f, mode: "finance" }))} disabled={busy} />
            <span>
              <span className="font-semibold text-ink text-sm">Settle in finance</span>
              <span className="block text-xs text-ink-soft">Write off / accept the short on the file. Does not charge the customer.</span>
            </span>
          </label>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Field label="Amount (₹)">
            <Input data-testid="finance-shortfall-amount" type="number" value={form.amount}
              onChange={set("amount")} placeholder={String(max)} disabled={busy} />
          </Field>
          <Field label="Date">
            <Input data-testid="finance-shortfall-date" type="date" value={form.date}
              onChange={set("date")} disabled={busy} />
          </Field>
          <div className="sm:col-span-2">
            <Field label={form.mode === "finance" ? "Reason (required)" : "Reason / note"}>
              <Input data-testid="finance-shortfall-reason" value={form.reason}
                onChange={set("reason")}
                placeholder={form.mode === "finance" ? "Rounding / charges / accepted short" : "Partial disbursement / customer will pay"}
                disabled={busy} />
            </Field>
          </div>
        </div>
        <p className="text-xs text-ink-soft mt-2">
          Still open: <span className="font-mono font-semibold text-red-600">{inr(max)}</span>
          {(Number(file?.taCoveredAmount) || 0) > 0.01 && (
            <> · TA covered {inr(file.taCoveredAmount)}</>
          )}
        </p>
        <div className="flex justify-end gap-2 mt-5">
          <Button variant="secondary" onClick={onClose} disabled={busy}>Cancel</Button>
          <Button data-testid="save-finance-shortfall-btn" onClick={submit} disabled={busy}>
            {busy ? "Saving…" : (form.mode === "finance" ? "Settle in finance" : "Move to customer")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
