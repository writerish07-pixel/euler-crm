import React, { useCallback, useEffect, useMemo, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { toast } from "sonner";
import { AlertTriangle, HandCoins, Plus, RefreshCw } from "lucide-react";
import { get, post, apiErrorMessage } from "../lib/api";
import { inr, fmtDate } from "../lib/format";
import {
  DocFlag, QueryMark, componentLabel, lineChassisList, lineLeadIds, lineNeedsCreate,
  looksCombinedSupport, oemLineText, registerMatchOf, rowLineItems, schemeClaimJob,
} from "../lib/claimMatch";
import {
  CLAIM_FILTERS, WORK_PARTS, buildClaimFiles, claimBucket, coulsonDeskCounts,
  fileVisible, pileCounts, workPart,
} from "../lib/claimsDeskList";
import { PageHeader, Table, Badge, Button, Card, Input, StatCard } from "../components/ui";
import { useLeadDrawer, LeadLink } from "../components/LeadLink";
import { useAuth } from "../context/AuthContext";
import PeriodBar from "../components/PeriodBar";
import { usePeriodState } from "../lib/period";
import ClaimsDeskSwitch from "../components/ClaimsDeskSwitch";
import { ClaimReceiptModal, ManualClaimModal, MatchOemModal, SettleModal } from "./Claims";
import { CreateOemButton, MatchRegisterModal, RelinkButton } from "./OemClaims";

function claimStatusTone(status) {
  if (status === "Cancelled" || status === "Dropped") return "bg-zinc-100 text-zinc-600 ring-zinc-400/30";
  if (status === "Received" || status === "Approved") return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  if (status === "Submitted") return "bg-blue-50 text-blue-700 ring-blue-600/20";
  if (status === "Rejected") return "bg-rose-50 text-rose-700 ring-rose-600/20";
  if (status === "Partial") return "bg-amber-50 text-amber-700 ring-amber-600/20";
  return undefined;
}

export default function ClaimsDesk() {
  const { canSyncOemClaims, isMoneyDesk } = useAuth();
  const [params, setParams] = useSearchParams();
  const period = usePeriodState();
  const [scheme, setScheme] = useState([]);
  const [euler, setEuler] = useState([]);
  const [summary, setSummary] = useState(null);
  const [loading, setLoading] = useState(true);
  const [q, setQ] = useState(params.get("q") || "");
  const [selectedId, setSelectedId] = useState("");
  const [matchClaim, setMatchClaim] = useState(null);
  const [matchRow, setMatchRow] = useState(null);
  const [receipt, setReceipt] = useState(false);
  const [manual, setManual] = useState(false);
  const [leads, setLeads] = useState([]);
  const [syncing, setSyncing] = useState(false);
  const [notice, setNotice] = useState("");
  const [settle, setSettle] = useState(null);

  const leadFilter = params.get("leadId") || "";
  const chassisFilter = params.get("chassis") || "";
  const invoiceFilter = params.get("invoice") || "";
  const filter = CLAIM_FILTERS.some((f) => f.id === params.get("list")) ? params.get("list") : "work";

  const load = useCallback(() => {
    setLoading(true);
    return Promise.all([
      get("/claims", {}, { timeout: 60000 })
        .then((r) => setScheme(Array.isArray(r) ? r : []))
        .catch((err) => {
          toast.error(apiErrorMessage(err, "Could not load our claims"));
          setScheme([]);
        }),
      get("/oem-claims")
        .then((r) => setEuler(Array.isArray(r) ? r : []))
        .catch((err) => {
          toast.error(apiErrorMessage(err, "Could not load Euler claims"));
          setEuler([]);
        }),
      get("/oem-claims/summary").then((r) => setSummary(r && !Array.isArray(r) ? r : null)).catch(() => setSummary(null)),
    ]).finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  const { openLead, drawer } = useLeadDrawer(load);

  const setFilter = (next) => {
    const copy = new URLSearchParams(params);
    if (next && next !== "work") copy.set("list", next);
    else copy.delete("list");
    setParams(copy, { replace: true });
    setSelectedId("");
  };

  const clearJoin = () => {
    const next = new URLSearchParams(params);
    next.delete("leadId");
    next.delete("chassis");
    next.delete("invoice");
    next.delete("q");
    setQ("");
    setParams(next, { replace: true });
  };

  const files = useMemo(() => {
    const joined = buildClaimFiles(scheme, euler).filter((file) => {
      if (leadFilter && file.leadId !== leadFilter) return false;
      if (chassisFilter && String(file.chassis || "").replace(/\s+/g, "").toUpperCase() !== chassisFilter.replace(/\s+/g, "").toUpperCase()) return false;
      if (invoiceFilter && String(file.invoice || "").toLowerCase() !== invoiceFilter.toLowerCase()) return false;
      return true;
    });
    return joined;
  }, [scheme, euler, leadFilter, chassisFilter, invoiceFilter]);

  const periodOn = filter === "all" || filter === "paid";
  const visible = files.filter((file) => fileVisible(file, {
    filter,
    q,
    period: periodOn ? { month: period.month, year: period.year } : null,
  }));
  const searched = files.filter((file) => fileVisible(file, { filter: "all", q }));
  const piles = pileCounts(searched);
  const live = files.filter((file) => file.bucket !== "dropped");
  const stillDue = live.reduce((sum, file) => sum + (file.kind === "scheme" ? file.due : 0), 0);
  const workFiles = searched.filter((file) => claimBucket(file) === "work");
  const workBits = WORK_PARTS.map((part) => ({
    ...part,
    count: workFiles.filter((file) => workPart(file) === part.id).length,
  })).filter((part) => part.count);
  const coulsonDesks = coulsonDeskCounts(summary?.buckets);
  const selected = files.find((file) => file.id === selectedId) || null;
  const outstandingRows = scheme.filter((row) => Math.max(0, Number(row.eligibleClaim || 0) - Number(row.receivedAmount || 0)) > 0.01);
  const mirror = summary?.mirror || {};

  const openManual = () => {
    setManual(true);
    if (!leads.length) get("/leads", { scope: "all" }).then(setLeads).catch(() => setLeads([]));
  };

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await post("/integrations/coulson/sync-claims", {});
      toast.success(`${r.claimsMirrored} claims mirrored from Euler`);
      if (r.claimsIncomplete) toast.error(`Only ${r.claimsMirrored} of ${r.claimsExpected} claims came back`);
      setNotice("Sync from Euler finished. A claim filed in Coulson moves here by chassis and invoice.");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not reach Euler"));
    } finally {
      setSyncing(false);
    }
  };

  const runNext = (file) => {
    setSelectedId(file.id);
    if (file.next === "File in Coulson") {
      setNotice("File this claim in Coulson. After Sync from Euler, the status changes here. You do not mark it filed by hand.");
      return;
    }
    if (file.next === "Match" || file.next === "Relink") {
      if (file.kind === "scheme") setMatchClaim(file.scheme);
      else if (file.euler) setMatchRow({ ...file.euler, matchLine: rowLineItems(file.euler)[0] || {}, relink: file.next === "Relink" });
      return;
    }
    if (file.next === "Sync") {
      sync();
      return;
    }
    if (file.next === "Record money") {
      setReceipt(true);
      return;
    }
    if (file.next === "Chase Euler") {
      setNotice("Chase the Euler desk. The file stays on this list until Euler moves it.");
    }
  };

  return (
    <div data-testid="claims-desk">
      <PageHeader
        title="Claims"
        subtitle={loading ? "Loading…" : "These are our claim files. Coulson counts debit notes. One Coulson note can cover several files."}
        actions={(
          <div className="flex flex-wrap items-center gap-2">
            <Input
              data-testid="claims-desk-search"
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Name, lead, chassis, invoice, claim no."
              className="w-64"
            />
            {canSyncOemClaims ? (
              <Button data-testid="sync-oem-claims" onClick={sync} disabled={syncing}>
                <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />
                {syncing ? "Syncing…" : "Sync from Euler"}
              </Button>
            ) : null}
            <Button data-testid="record-claim-receipt-btn" onClick={() => setReceipt(true)}>
              <HandCoins size={16} /> Record money
            </Button>
            <Button variant="secondary" data-testid="add-manual-claim-btn" onClick={openManual}>
              <Plus size={16} /> Add manual claim
            </Button>
            <ClaimsDeskSwitch className="text-xs font-medium text-ink-faint hover:text-ink" />
          </div>
        )}
      />

      {mirror.incomplete ? (
        <Card className="mb-4 border-rose-200 bg-rose-50 p-4 flex items-start gap-3">
          <AlertTriangle size={18} className="text-rose-600 shrink-0 mt-0.5" />
          <div className="text-sm text-rose-800">
            <div className="font-semibold">This Euler list is incomplete.</div>
            Euler reports {mirror.expected} claims; {mirror.mirrored} were mirrored. Sync again before trusting the totals.
          </div>
        </Card>
      ) : null}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-2" data-testid="claim-totals">
        <StatCard label="Needs work" value={`${piles.work} files`} tone="text-amber-700" />
        <StatCard label="Waiting on Euler" value={`${piles.waiting} files`} tone="text-ink" />
        <StatCard label="Collect money" value={`${piles.collect} files`} tone="text-emerald-700" />
        <StatCard label="Paid" value={`${piles.paid} files`} tone="text-ink" />
      </div>
      <p className="mb-3 text-sm text-ink-soft" data-testid="claims-pile-sum">
        {piles.work} + {piles.waiting} + {piles.collect} + {piles.paid} = {piles.all} claim files.
        Still to collect on our files {inr(stillDue)}.
        {mirror.syncedAt ? ` Euler synced ${fmtDate(String(mirror.syncedAt).slice(0, 10))}.` : ""}
      </p>

      <Card className="mb-4 p-3" data-testid="coulson-debit-notes">
        <div className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Coulson debit notes</div>
        <p className="mt-1 text-xs text-ink-soft">These counts are Coulson notes. They are not the claim-file counts above.</p>
        <div className="mt-2 flex flex-wrap gap-2">
          {coulsonDesks.map((desk) => (
            <div key={desk.status} className="rounded-lg bg-zinc-50 px-2.5 py-1.5 text-xs text-ink">
              <span className="font-semibold">{desk.count}</span>
              {" "}{desk.status}
            </div>
          ))}
        </div>
      </Card>

      <div className="flex flex-wrap gap-2 mb-3" data-testid="claims-filters">
        {CLAIM_FILTERS.map((item) => {
          const count = item.id === "all" ? piles.all : piles[item.id];
          const active = filter === item.id;
          return (
            <button
              key={item.id}
              type="button"
              data-testid={`claims-filter-${item.id}`}
              onClick={() => setFilter(item.id)}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${active ? "bg-cobalt text-white" : "bg-zinc-100 text-ink-soft hover:bg-zinc-200"}`}
            >
              {item.label} · {count}
            </button>
          );
        })}
      </div>

      {filter === "work" && workBits.length ? (
        <p className="mb-4 text-sm text-ink-soft" data-testid="claims-work-breakdown">
          Needs work is {workBits.map((part) => `${part.label} ${part.count}`).join(" · ")}.
        </p>
      ) : null}

      {periodOn ? <PeriodBar month={period.month} year={period.year} onChange={period.onChange} /> : null}

      {(leadFilter || chassisFilter || invoiceFilter) ? (
        <p className="mb-3 text-xs text-ink-soft" data-testid="claims-join-filter">
          Filtered to {[leadFilter, chassisFilter, invoiceFilter].filter(Boolean).join(" · ")}.{" "}
          {leadFilter ? <LeadLink leadId={leadFilter} onOpen={openLead} /> : null}{" "}
          <button type="button" className="text-cobalt hover:underline" onClick={clearJoin}>Show every claim</button>
        </p>
      ) : null}

      {notice ? (
        <Card className="mb-4 p-3 text-sm text-ink-soft" data-testid="claims-notice">{notice}</Card>
      ) : null}

      <div className="space-y-2 md:hidden" data-testid="claims-mobile-list">
        {visible.length ? visible.map((file) => (
          <div
            key={file.id}
            data-testid={`claims-mobile-${file.id}`}
            onClick={() => setSelectedId(file.id)}
            className="w-full cursor-pointer rounded-xl border border-line bg-white p-3 text-left"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="font-semibold">{file.customer}</div>
                <div className="text-xs text-ink-faint">{file.leadId || "No lead"}</div>
              </div>
              <div className="font-mono text-sm">{inr(file.due)}</div>
            </div>
            <div className="mt-2 font-mono text-xs text-ink-soft">
              {file.chassis || "Chassis missing"} · {file.invoice || file.claimNo || "No invoice"}
            </div>
            <div className="mt-1 text-sm">{file.component}</div>
            <div className="mt-2 text-sm">{file.coulson}</div>
            {file.days && (file.bucket === "waiting" || file.job === "overdue") ? (
              <div className="text-xs text-ink-faint">Waiting {file.days} days</div>
            ) : null}
            {file.trail.length > 1 ? (
              <div className="text-[11px] text-ink-faint">{file.trail.map((step) => step.claimNumber).join(" → ")}</div>
            ) : file.claimNo ? (
              <div className="text-[11px] text-ink-faint font-mono">{file.claimNo}</div>
            ) : null}
            {file.shared > 1 ? (
              <div className="text-[11px] text-ink-faint">Same Coulson note on {file.shared} files</div>
            ) : null}
            <div className="mt-3">
              <Button
                variant="secondary"
                data-testid={`claims-mobile-next-${file.id}`}
                onClick={(e) => { e.stopPropagation(); runNext(file); }}
              >
                {file.next}
              </Button>
            </div>
          </div>
        )) : (
          <Card className="p-4 text-sm text-ink-faint">{loading ? "Loading…" : "Nothing on this filter"}</Card>
        )}
      </div>

      <div className="hidden md:block">
      <Table
        rowKey="id"
        onRowClick={(file) => setSelectedId(file.id)}
        columns={[
          { key: "customer", label: "Customer / lead", render: (file) => (
            <div>
              <div className="font-semibold">{file.customer}</div>
              <div className="text-xs text-ink-faint">{file.leadId || "No lead"}</div>
            </div>
          ) },
          { key: "vehicle", label: "Chassis and invoice", mono: true, render: (file) => (
            <div>
              <div>{file.chassis || "Chassis missing"}</div>
              <div className="text-xs text-ink-faint">{file.invoice || file.claimNo || "No invoice"}</div>
            </div>
          ) },
          { key: "what", label: "What", render: (file) => file.component },
          { key: "due", label: "Still due", align: "right", mono: true, render: (file) => inr(file.due) },
          { key: "status", label: "Coulson status", render: (file) => (
            <div>
              <div>{file.coulson}</div>
              {file.days && (file.bucket === "waiting" || file.job === "overdue") ? (
                <div className="text-[11px] text-ink-faint">Waiting {file.days} days</div>
              ) : null}
              {file.trail.length > 1 ? (
                <div className="text-[11px] text-ink-faint">{file.trail.map((step) => step.claimNumber).join(" → ")}</div>
              ) : file.claimNo ? (
                <div className="text-[11px] text-ink-faint font-mono">{file.claimNo}</div>
              ) : null}
              {file.shared > 1 ? (
                <div className="text-[11px] text-ink-faint">Same Coulson note on {file.shared} files</div>
              ) : null}
            </div>
          ) },
          { key: "next", label: "Next", render: (file) => (
            <Button
              variant="secondary"
              data-testid={`claims-next-${file.id}`}
              onClick={(e) => { e.stopPropagation(); runNext(file); }}
            >
              {file.next}
            </Button>
          ) },
        ]}
        rows={visible}
        empty={loading ? "Loading…" : "Nothing on this filter"}
      />
      </div>

      {selected && selected.kind === "scheme" ? (
        <SchemeDetail
          file={selected}
          isMoneyDesk={isMoneyDesk}
          onMatch={() => setMatchClaim(selected.scheme)}
          onReceipt={() => setReceipt(true)}
          onSettle={() => setSettle(selected.scheme)}
          onClose={() => setSelectedId("")}
          onDrop={() => {
            post("/claims/drop-extra-support", { claimId: selected.scheme.claimId, leadId: selected.scheme.leadId })
              .then(() => { toast.success("Extra Support dropped"); setSelectedId(""); load(); })
              .catch((err) => toast.error(apiErrorMessage(err, "Could not drop")));
          }}
        />
      ) : null}

      {selected && selected.kind === "euler" ? (
        <EulerDetail
          row={selected.euler}
          file={selected}
          onMatch={(line, relink) => setMatchRow({ ...selected.euler, matchLine: line, relink: Boolean(relink) })}
          onDone={() => { setSelectedId(""); load(); }}
          onClose={() => setSelectedId("")}
        />
      ) : null}

      {drawer}
      {settle ? (
        <SettleModal claim={settle} onClose={() => setSettle(null)}
          onDone={() => { setSettle(null); setSelectedId(""); load(); }} />
      ) : null}
      {receipt ? (
        <ClaimReceiptModal rows={outstandingRows} onClose={() => setReceipt(false)}
          onDone={() => { setReceipt(false); load(); }} />
      ) : null}
      {manual ? (
        <ManualClaimModal leads={leads} onClose={() => setManual(false)}
          onDone={() => { setManual(false); load(); }} />
      ) : null}
      {matchClaim ? (
        <MatchOemModal claim={matchClaim} onClose={() => setMatchClaim(null)}
          onDone={() => { setMatchClaim(null); setSelectedId(""); load(); }} />
      ) : null}
      {matchRow ? (
        <MatchRegisterModal row={matchRow} onClose={() => setMatchRow(null)}
          onDone={() => { setMatchRow(null); setSelectedId(""); load(); }} />
      ) : null}
    </div>
  );
}

function ClaimTrail({ trail }) {
  if (!trail || !trail.length) {
    return <p className="text-sm text-ink-faint mt-2">No Euler claim on this file yet.</p>;
  }
  return (
    <div className="mt-3" data-testid="claim-trail">
      <div className="text-xs font-semibold text-ink-faint uppercase tracking-wide mb-2">Claim trail</div>
      <div className="space-y-2">
        {trail.map((step) => (
          <div key={step.claimNumber} className="rounded-lg border border-line px-3 py-2 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono font-semibold">{step.claimNumber}</span>
              <Badge tone={claimStatusTone(step.oemStatus)}>{step.oemStatus || "Open"}</Badge>
              {step.current ? <span className="text-xs text-ink-soft">Current claim</span> : <span className="text-xs text-ink-faint">Earlier claim</span>}
            </div>
            <div className="text-xs text-ink-faint mt-1">
              {step.createdAt ? `Raised ${fmtDate(String(step.createdAt).slice(0, 10))}. ` : ""}
              {step.oemStatus === "Rejected" && step.rejectedDate ? `Rejected ${fmtDate(step.rejectedDate)}` : ""}
              {step.rejectedBy ? ` by ${step.rejectedBy}` : ""}
              {step.stageLabel && step.oemStatus !== "Rejected" ? ` ${step.stageDays || 0}d at ${step.stageLabel}` : ""}
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function SchemeDetail({ file, isMoneyDesk, onMatch, onReceipt, onSettle, onDrop, onClose }) {
  const row = file.scheme;
  const relink = file.next === "Relink";
  return (
    <Card className="mt-4 p-4" data-testid="claims-desk-detail">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-heading font-bold text-ink">{row.customer || "Claim"}</div>
          <div className="text-xs text-ink-faint mt-1">
            {row.leadId} · {file.component} · {file.chassis || "chassis missing"} · {file.invoice || "invoice missing"}
          </div>
          <div className="text-sm text-ink-soft mt-2">
            Eligible {inr(row.eligibleClaim)}. Received {inr(row.receivedAmount)}. Still due {inr(file.due)}.
            {" "}{file.status}.
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <Badge tone={claimStatusTone(row.claimStatus)}>{row.claimStatus || "—"}</Badge>
            {!row.manual ? (
              <DocFlag yes={row.oemMatch?.hasDocument} url={row.oemMatch?.claimDocumentUrl} count={row.oemMatch?.documentCount} />
            ) : null}
            {row.oemMatch?.hasInQuery ? <QueryMark on remark={row.oemMatch.queryRemark} explain /> : null}
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {!row.manual ? (
            <Button data-testid="claims-desk-match" onClick={onMatch}>
              {relink ? "Relink" : schemeClaimJob(row) === "rejected" ? "Match refile" : "Match OEM claim"}
            </Button>
          ) : null}
          {file.due > 0.01 ? <Button variant="secondary" onClick={onReceipt}>Record money</Button> : null}
          <Button variant="secondary" onClick={onSettle}>Update status</Button>
          {isMoneyDesk && row.componentKey === "oemExtraSupport" && row.claimStatus !== "Dropped" && Number(row.receivedAmount || 0) <= 0.01 ? (
            <button
              type="button"
              className="text-xs font-semibold text-rose-700 hover:underline"
              onClick={() => {
                if (!window.confirm("Drop this OEM Extra Support? It leaves the claim register, is recorded on Dropped Extra Support, and is taken out of dealer earnings.")) return;
                onDrop();
              }}
            >
              Drop
            </button>
          ) : null}
          <Button variant="ghost" onClick={onClose}>Close</Button>
        </div>
      </div>
      {file.next === "File in Coulson" ? (
        <p className="mt-3 text-sm text-ink-soft">
          File this in Coulson with this chassis, invoice, and the document for the claim item. Then Sync from Euler. The status changes here after that sync.
        </p>
      ) : null}
      <ClaimTrail trail={file.trail} />
    </Card>
  );
}

function EulerDetail({ row, file, onMatch, onDone, onClose }) {
  const match = registerMatchOf(row);
  const lines = rowLineItems(row);
  return (
    <Card className="mt-4 p-4" data-testid="claims-desk-detail">
      <div className="font-heading font-bold text-ink">{row.claimNumber}</div>
      <div className="text-sm text-ink-soft mt-1">
        {row.status || "Open"}. Claimed {inr(row.claimedAmount)}.
        {row.createdDate ? ` Raised ${fmtDate(row.createdDate)}.` : ""}
        {!row.terminal && row.stageLabel ? ` ${row.stageDays || 0}d at ${row.stageLabel}.` : ""}
        {row.status === "Rejected" && row.rejectedDate ? ` Rejected ${fmtDate(row.rejectedDate)}${row.rejectedBy ? ` by ${row.rejectedBy}` : ""}.` : ""}
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <Badge tone={match.tone}>{match.label}</Badge>
        {(row.registerMatch?.mappedComponents || []).length ? (
          <span className="text-xs text-ink-faint">{row.registerMatch.mappedComponents.map(componentLabel).join(", ")}</span>
        ) : null}
        <DocFlag yes={row.hasDocument} url={row.claimDocumentUrl} count={row.documentCount}
          lines={row.lineItemCount} documented={row.documentedLineCount} />
        <QueryMark on={row.hasInQuery} remark={row.queryRemark} explain />
      </div>
      <ClaimTrail trail={file?.trail} />
      <div className="mt-3 space-y-3">
        {(lines.length ? lines : [{}]).map((line, i) => (
          <div key={line.lineId || i} className="border-t border-line pt-3" data-testid={`oem-line-${row.claimNumber}-${line.lineId || i}`}>
            <div className="text-sm font-medium">{oemLineText(line) || "Not pulled — sync again"}</div>
            <div className="text-xs text-ink-faint">
              {lineChassisList(line).join(" · ")}
              {line.sourceInvoiceNumber ? ` · ${line.sourceInvoiceNumber}` : ""}
              {line.totalAmount ? ` · ${inr(line.totalAmount)}` : ""}
            </div>
            {lineLeadIds(line).length > 1 ? (
              <div className="text-[10px] text-violet-800">Matched to {lineLeadIds(line).length} leads</div>
            ) : looksCombinedSupport(line) ? (
              <div className="text-[10px] text-amber-800">Combined amount — match each lead</div>
            ) : null}
            <div className="flex flex-wrap gap-2 mt-2">
              <Button data-testid={`claims-desk-link-${line.lineId || i}`} onClick={() => onMatch(line, false)}>
                {lineLeadIds(line).length ? "Add lead" : "Match"}
              </Button>
              <RelinkButton row={row} line={line} onClick={() => onMatch(line, true)} />
              {lineNeedsCreate(row, line) ? <CreateOemButton row={row} line={line} onDone={onDone} /> : null}
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3">
        <Button variant="ghost" onClick={onClose}>Close</Button>
      </div>
    </Card>
  );
}
