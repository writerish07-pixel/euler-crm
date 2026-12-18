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
  appClaimFiles, chassisKey, chassisTrail, coulsonClaimNumbers, coulsonClaimTrail, coulsonRegisterCounts,
  eulerChassisList, eulerFile, groupCoulsonByChassis, liveCoulsonRows,
  claimAmountMismatch, claimIsComplete, missingFromApp, missingFromCoulson, registerStatus,
} from "../lib/claimsDeskList";
import { PageHeader, Table, Badge, Button, Card, Input, ScrollBox, PANEL_MAX_H, useRevealOnOpen } from "../components/ui";
import { useLeadDrawer, LeadLink } from "../components/LeadLink";
import { useAuth } from "../context/AuthContext";
import PeriodBar from "../components/PeriodBar";
import { usePeriodState } from "../lib/period";
import ClaimsDeskSwitch from "../components/ClaimsDeskSwitch";
import { ClaimReceiptModal, ManualClaimModal, MatchOemModal, SettleModal } from "./Claims";
import { CreateOemButton, MatchRegisterModal, RelinkButton } from "./OemClaims";

function claimStatusTone(status) {
  if (status === "Cancelled" || status === "Dropped") return "bg-zinc-100 text-zinc-600 ring-zinc-400/30";
  if (status === "Received" || status === "Approved" || status === "Settled" || status === "Credit Note Generated") {
    return "bg-emerald-50 text-emerald-700 ring-emerald-600/20";
  }
  if (status === "Submitted") return "bg-blue-50 text-blue-700 ring-blue-600/20";
  if (status === "Rejected") return "bg-rose-50 text-rose-700 ring-rose-600/20";
  if (status === "Partial") return "bg-amber-50 text-amber-700 ring-amber-600/20";
  return undefined;
}

function inPeriod(bookingDate, period) {
  if (!period || (!period.month && !period.year)) return true;
  const day = String(bookingDate || "").slice(0, 10);
  if (period.month) return day.startsWith(period.month);
  if (period.year) return day.startsWith(String(period.year));
  return true;
}

function matchesSearch(blob, q) {
  const needle = String(q || "").trim().toLowerCase();
  if (!needle) return true;
  return String(blob || "").toLowerCase().includes(needle);
}

function ageText(days, since) {
  const n = Number(days || 0);
  if (!since && !n) return "";
  return `${n} day${n === 1 ? "" : "s"} since last status${since ? ` · ${fmtDate(String(since).slice(0, 10))}` : ""}`;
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

  const tab = params.get("tab") === "coulson" ? "coulson" : "app";
  const pile = params.get("pile") === "complete" ? "complete" : params.get("pile") === "mismatch" ? "mismatch" : "pending";
  const leadFilter = params.get("leadId") || "";
  const chassisFilter = params.get("chassis") || "";
  const invoiceFilter = params.get("invoice") || "";
  const missingOnly = params.get("missing") === "1";
  const statusFilter = params.get("status") || "";

  const load = useCallback(() => {
    setLoading(true);
    return Promise.resolve(post("/claims/book-coulson-receipts", {}, { timeout: 60000 })).catch(() => null).then(() => Promise.all([
      get("/claims", {}, { timeout: 60000 })
        .then((r) => setScheme(Array.isArray(r) ? r : []))
        .catch((err) => {
          toast.error(apiErrorMessage(err, "Could not load our claims"));
          setScheme([]);
        }),
      get("/oem-claims")
        .then((r) => setEuler(Array.isArray(r) ? r : []))
        .catch((err) => {
          toast.error(apiErrorMessage(err, "Could not load Coulson claims"));
          setEuler([]);
        }),
      get("/oem-claims/summary").then((r) => setSummary(r && !Array.isArray(r) ? r : null)).catch(() => setSummary(null)),
    ])).finally(() => setLoading(false));
  }, []);

  useEffect(() => { load(); }, [load]);
  const { openLead, drawer } = useLeadDrawer(load);
  useRevealOnOpen(selectedId, "claims-desk-detail");

  const setParam = (key, value) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    setParams(next, { replace: true });
    setSelectedId("");
  };

  const setView = (patch) => {
    const next = new URLSearchParams(params);
    Object.entries(patch).forEach(([key, value]) => {
      if (value) next.set(key, value);
      else next.delete(key);
    });
    setParams(next, { replace: true });
    setSelectedId("");
  };

  const clearJoin = () => {
    const next = new URLSearchParams(params);
    next.delete("leadId");
    next.delete("chassis");
    next.delete("invoice");
    next.delete("q");
    next.delete("missing");
    next.delete("status");
    setQ("");
    setParams(next, { replace: true });
  };

  const appFiles = useMemo(() => appClaimFiles(scheme).filter((file) => {
    if (leadFilter && file.leadId !== leadFilter) return false;
    if (chassisFilter && chassisKey(file.chassis) !== chassisKey(chassisFilter)) return false;
    if (invoiceFilter && String(file.invoice || "").toLowerCase() !== invoiceFilter.toLowerCase()) return false;
    return true;
  }), [scheme, leadFilter, chassisFilter, invoiceFilter]);

  const coulsonRows = useMemo(() => liveCoulsonRows(euler).filter((row) => {
    if (leadFilter && !(row.leadIds || []).includes(leadFilter) && row.leadId !== leadFilter) return false;
    if (chassisFilter && !eulerChassisList(row).includes(chassisKey(chassisFilter))) return false;
    if (invoiceFilter) {
      const hit = rowLineItems(row).some((line) => String(line.sourceInvoiceNumber || "").toLowerCase() === invoiceFilter.toLowerCase());
      if (!hit) return false;
    }
    return true;
  }), [euler, leadFilter, chassisFilter, invoiceFilter]);

  const coulsonNumbers = useMemo(() => coulsonClaimNumbers(euler), [euler]);
  const appVisible = appFiles.filter((file) => {
    if (missingOnly && !missingFromCoulson(file, coulsonNumbers, !loading)) return false;
    if (tab === "app" && pile === "pending" && claimIsComplete(file)) return false;
    if (tab === "app" && pile === "complete" && !claimIsComplete(file)) return false;
    if (tab === "app" && pile === "mismatch" && !claimAmountMismatch(file)) return false;
    if (tab === "app" && statusFilter && file.coulson !== statusFilter && file.status !== statusFilter) return false;
    if (!missingOnly && !inPeriod(file.bookingDate, period)) return false;
    return matchesSearch([
      file.customer, file.leadId, file.chassis, file.invoice, file.claimNo, file.component, file.coulson, file.status,
      ...(file.trail || []).map((step) => step.claimNumber),
    ].join(" "), q);
  });

  const coulsonVisible = coulsonRows.filter((row) => {
    if (missingOnly && !missingFromApp(row)) return false;
    if (statusFilter && registerStatus(row.status) !== statusFilter) return false;
    return matchesSearch([
      row.claimNumber, row.status, row.queryRemark,
      ...(row.leadIds || []),
      ...rowLineItems(row).flatMap((line) => [line.chassis, line.sourceInvoiceNumber, line.description, line.claimType]),
    ].join(" "), q);
  });

  const appMissing = appFiles.filter((file) => missingFromCoulson(file, coulsonNumbers, !loading)).length;
  const coulsonMissing = coulsonRows.filter(missingFromApp).length;
  const heldOff = (Array.isArray(euler) ? euler : []).filter((row) => row.missingFromOem).length;
  const register = coulsonRegisterCounts(coulsonRows);
  const chassisGroups = groupCoulsonByChassis(coulsonVisible);
  const trail = chassisFilter ? chassisTrail(chassisFilter, appFiles, coulsonRows) : null;
  const selectedApp = appFiles.find((file) => file.id === selectedId) || null;
  const selectedCoulson = coulsonRows.find((row) => row.claimNumber === selectedId) || null;
  const selectedChassis = selectedCoulson ? eulerChassisList(selectedCoulson)[0] : "";
  const claimChassis = selectedChassis ? chassisTrail(selectedChassis, appFiles, coulsonRows) : null;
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
      toast.success(`${r.claimsMirrored} claims mirrored from Coulson`);
      if (r.claimsIncomplete) toast.error(`Only ${r.claimsMirrored} of ${r.claimsExpected} claims came back`);
      setNotice("Sync from Coulson finished. A claim filed in Coulson joins our file by chassis and invoice.");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not reach Coulson"));
    } finally {
      setSyncing(false);
    }
  };

  const runNext = (file) => {
    setSelectedId(file.id);
    if (file.next === "File in Coulson") {
      setNotice("File this claim in Coulson. After Sync from Coulson, the status changes here. You do not mark it filed by hand.");
      return;
    }
    if (file.next === "Match" || file.next === "Relink") {
      setMatchClaim(file.scheme);
      return;
    }
    if (file.next === "Record money") {
      setReceipt(true);
    }
  };

  return (
    <div data-testid="claims-desk">
      <PageHeader
        title="Claims"
        subtitle={loading ? "Loading…" : "Our claims are the files in this app. Coulson claims are the debit notes on the OEM register. One Coulson note can cover several files."}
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
                {syncing ? "Syncing…" : "Sync from Coulson"}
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
            <div className="font-semibold">This Coulson list is incomplete.</div>
            Coulson reports {mirror.expected} claims; {mirror.mirrored} were mirrored. Sync again before trusting the totals.
          </div>
        </Card>
      ) : null}

      <Card className="mb-4 p-4" data-testid="claims-mismatch">
        <div className="text-xs font-semibold uppercase tracking-wide text-ink-faint">Cross-check</div>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            data-testid="claims-missing-coulson"
            onClick={() => setView({ tab: "", missing: missingOnly && tab === "app" ? "" : "1" })}
            className="rounded-lg border border-line px-3 py-2 text-left hover:bg-zinc-50"
          >
            <div className="text-lg font-semibold text-rose-700">{appMissing}</div>
            <div className="text-xs text-ink-soft">In this app, not in Coulson</div>
          </button>
          <button
            type="button"
            data-testid="claims-missing-app"
            onClick={() => setView({ tab: "coulson", missing: missingOnly && tab === "coulson" ? "" : "1" })}
            className="rounded-lg border border-line px-3 py-2 text-left hover:bg-zinc-50"
          >
            <div className="text-lg font-semibold text-violet-800">{coulsonMissing}</div>
            <div className="text-xs text-ink-soft">In Coulson, not matched in this app</div>
          </button>
        </div>
        {(appMissing || coulsonMissing) ? (
          <p className="mt-2 text-sm text-ink-soft">
            A claim in this app with no Coulson note still has to be filed. A Coulson note with no match still has to be tied to a lead.
          </p>
        ) : (
          <p className="mt-2 text-sm text-ink-soft">Every app claim has a Coulson note, and every Coulson note is matched here.</p>
        )}
      </Card>

      <div className="flex flex-wrap gap-2 mb-3" data-testid="claims-tabs">
        <button
          type="button"
          data-testid="claims-tab-app"
          onClick={() => setView({ tab: "", missing: "", status: "" })}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${tab === "app" ? "bg-cobalt text-white" : "bg-zinc-100 text-ink-soft"}`}
        >
          Our claims · {appFiles.length}
        </button>
        <button
          type="button"
          data-testid="claims-tab-coulson"
          onClick={() => setView({ tab: "coulson", missing: "", status: "" })}
          className={`rounded-lg px-3 py-1.5 text-sm font-medium ${tab === "coulson" ? "bg-cobalt text-white" : "bg-zinc-100 text-ink-soft"}`}
        >
          Coulson claims · {coulsonRows.length}
        </button>
      </div>

      {tab === "app" ? (
        <div className="mb-3 flex flex-wrap gap-2" data-testid="claims-pile-tabs">
          {[
            ["pending", "Pending claims", appFiles.filter((file) => !claimIsComplete(file)).length],
            ["complete", "Complete claims", appFiles.filter((file) => claimIsComplete(file)).length],
            ["mismatch", "Amount mismatch", appFiles.filter((file) => claimAmountMismatch(file)).length],
          ].map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              data-testid={`claims-pile-${id}`}
              onClick={() => setView({ pile: id === "pending" ? "" : id, status: "" })}
              className={`rounded-lg px-3 py-1.5 text-sm font-medium ${pile === id ? "bg-cobalt text-white" : "bg-zinc-100 text-ink-soft"}`}
            >
              {label} · {count}
            </button>
          ))}
        </div>
      ) : null}

      {tab === "app" ? (
        <div className="mb-3 flex flex-wrap gap-2" data-testid="claims-paid-filters">
          {[
            ["Credit Note Generated", "Credit note"],
            ["Settled", "Settled"],
            ["Bill Posted in SAP", "Bill posted in SAP"],
          ].map(([status, label]) => (
            <button
              key={status}
              type="button"
              data-testid={`claims-paid-${status}`}
              onClick={() => setParam("status", statusFilter === status ? "" : status)}
              className={`rounded-lg border px-2.5 py-1.5 text-left text-xs ${statusFilter === status ? "border-cobalt bg-cobalt/5" : "border-line"}`}
            >
              <span className="font-semibold">{appFiles.filter((file) => file.coulson === status || file.status === status).length}</span> {label}
            </button>
          ))}
        </div>
      ) : null}

      {tab === "app" ? <PeriodBar month={period.month} year={period.year} onChange={period.onChange} /> : null}

      {(leadFilter || chassisFilter || invoiceFilter || missingOnly || statusFilter) ? (
        <p className="mb-3 text-xs text-ink-soft" data-testid="claims-join-filter">
          Filtered to {[leadFilter, chassisFilter, invoiceFilter, missingOnly ? "mismatch only" : "", statusFilter].filter(Boolean).join(" · ")}.{" "}
          {leadFilter ? <LeadLink leadId={leadFilter} onOpen={openLead} /> : null}{" "}
          <button type="button" className="text-cobalt hover:underline" onClick={clearJoin}>Show every claim</button>
        </p>
      ) : null}

      {notice ? <Card className="mb-4 p-3 text-sm text-ink-soft" data-testid="claims-notice">{notice}</Card> : null}

      {trail ? <ChassisTrail trail={trail} onOpenClaim={(id) => setSelectedId(id)} /> : null}

      {tab === "app" ? (
        <>
          <p className="mb-3 text-sm text-ink-soft" data-testid="claims-app-count">
            {appVisible.length} claim files in this app. Still to collect {inr(appFiles.filter((file) => file.bucket !== "paid").reduce((sum, file) => sum + file.due, 0))}.
            {mirror.syncedAt ? ` Coulson synced ${fmtDate(String(mirror.syncedAt).slice(0, 10))}.` : ""}
          </p>
          <div className="space-y-2 md:hidden overflow-y-auto overscroll-contain" data-testid="claims-mobile-list" style={{ maxHeight: PANEL_MAX_H }}>
            {appVisible.length ? appVisible.map((file) => (
              <div key={file.id} data-testid={`claims-mobile-${file.id}`} onClick={() => setSelectedId(file.id)}
                className="w-full cursor-pointer rounded-xl border border-line bg-white p-3 text-left">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold">{file.customer}</div>
                    <div className="text-xs text-ink-faint">{file.leadId || "No lead"}</div>
                  </div>
                  <div className="font-mono text-sm">{inr(file.due)}</div>
                </div>
                {file.chassis ? (
                  <button type="button" className="mt-2 font-mono text-xs text-cobalt" onClick={(e) => { e.stopPropagation(); setParam("chassis", file.chassis); }}>
                    {file.chassis}
                  </button>
                ) : <div className="mt-2 font-mono text-xs text-ink-faint">Chassis missing</div>}
                <div className="text-xs text-ink-faint">{file.invoice || "No invoice"}</div>
                <div className="mt-1 text-sm">{file.component}</div>
                <div className="mt-2 text-sm">{file.coulson}</div>
                {ageText(file.days, file.since) ? <div className="text-xs text-ink-faint">{ageText(file.days, file.since)}</div> : null}
                {file.rejectedDate ? <div className="text-xs text-rose-700">Rejected {fmtDate(file.rejectedDate)}{file.rejectedBy ? ` by ${file.rejectedBy}` : ""}</div> : null}
                {file.trail.length > 1 ? <div className="text-[11px] text-ink-faint">{file.trail.map((step) => step.claimNumber).join(" → ")}</div> : null}
                <div className="mt-3">
                  <Button variant="secondary" data-testid={`claims-mobile-next-${file.id}`} onClick={(e) => { e.stopPropagation(); runNext(file); }}>
                    {file.next}
                  </Button>
                </div>
              </div>
            )) : <Card className="p-4 text-sm text-ink-faint">{loading ? "Loading…" : "No claim files on this view"}</Card>}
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
                    {file.chassis ? (
                      <button type="button" className="text-cobalt hover:underline" onClick={(e) => { e.stopPropagation(); setParam("chassis", file.chassis); }}>
                        {file.chassis}
                      </button>
                    ) : <span className="text-ink-faint">Chassis missing</span>}
                    <div className="text-xs text-ink-faint">{file.invoice || file.claimNo || "No invoice"}</div>
                  </div>
                ) },
                { key: "what", label: "What", render: (file) => file.component },
                { key: "due", label: "Still due", align: "right", mono: true, render: (file) => (
                  <div>
                    <div>{inr(file.due)}</div>
                    {file.coulsonAmount > 0 ? <div className="text-[11px] text-ink-faint">Coulson {inr(file.coulsonAmount)}</div> : null}
                    {claimAmountMismatch(file) ? <div className="text-[11px] text-rose-700">Amount differs</div> : null}
                  </div>
                ) },
                { key: "status", label: "Coulson status", render: (file) => (
                  <div>
                    <div>{file.coulson}</div>
                    {ageText(file.days, file.since) ? <div className="text-[11px] text-ink-faint">{ageText(file.days, file.since)}</div> : null}
                    {file.rejectedDate ? <div className="text-[11px] text-rose-700">Rejected {fmtDate(file.rejectedDate)}{file.rejectedBy ? ` by ${file.rejectedBy}` : ""}</div> : null}
                    {file.trail.length > 1 ? <div className="text-[11px] text-ink-faint">{file.trail.map((step) => step.claimNumber).join(" → ")}</div> : file.claimNo ? <div className="text-[11px] text-ink-faint font-mono">{file.claimNo}</div> : null}
                  </div>
                ) },
                { key: "next", label: "Next", render: (file) => (
                  <Button variant="secondary" data-testid={`claims-next-${file.id}`} onClick={(e) => { e.stopPropagation(); runNext(file); }}>
                    {file.next}
                  </Button>
                ) },
              ]}
              rows={appVisible}
              empty={loading ? "Loading…" : "No claim files on this view"}
            />
          </div>
        </>
      ) : (
        <>
          <div className="mb-3 flex flex-wrap gap-2" data-testid="coulson-register">
            {register.map((desk) => (
              <button
                key={desk.status}
                type="button"
                data-testid={`coulson-stage-${desk.status}`}
                onClick={() => setParam("status", statusFilter === desk.status ? "" : desk.status)}
                className={`rounded-lg border px-2.5 py-1.5 text-left text-xs ${statusFilter === desk.status ? "border-cobalt bg-cobalt/5" : "border-line"}`}
              >
                <span className="font-semibold">{desk.count}</span> {desk.status}
              </button>
            ))}
          </div>
          <p className="mb-3 text-sm text-ink-soft" data-testid="claims-coulson-count">
            {coulsonVisible.length} Coulson claims. Grouped by chassis so every claim on one vehicle stays together.
            {!chassisFilter && !statusFilter && !missingOnly && !q && heldOff ? ` ${heldOff} older claim${heldOff === 1 ? " is" : "s are"} kept off this list because Coulson no longer shows ${heldOff === 1 ? "it" : "them"}.` : ""}
          </p>
          <div className="space-y-3 overflow-y-auto overscroll-contain" data-testid="coulson-chassis-groups" style={{ maxHeight: PANEL_MAX_H }}>
            {chassisGroups.length ? chassisGroups.map((group) => (
              <Card key={group.chassis} className="p-3" data-testid={`coulson-chassis-${group.chassis}`}>
                <button type="button" className="font-mono text-sm font-semibold text-cobalt" onClick={() => setParam("chassis", group.chassis === "No chassis" ? "" : group.chassis)}>
                  {group.chassis}
                </button>
                <div className="text-xs text-ink-faint mb-2">{group.claims.length} claim{group.claims.length === 1 ? "" : "s"} on this chassis</div>
                <div className="space-y-2">
                  {group.claims.map((row) => (
                    <button
                      key={row.claimNumber}
                      type="button"
                      data-testid={`coulson-row-${row.claimNumber}`}
                      onClick={() => setSelectedId(row.claimNumber)}
                      className="block w-full rounded-lg border border-line px-3 py-2 text-left"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono font-semibold">{row.claimNumber}</span>
                        <Badge tone={claimStatusTone(row.status)}>{registerStatus(row.status) || "Open"}</Badge>
                        <span className="text-xs text-ink-faint">{registerMatchOf(row).label}</span>
                      </div>
                      <div className="mt-1 text-xs text-ink-soft">
                        {ageText(row.stageDays, row.stageSinceDate) || "Last status date not on the journey yet"}
                      </div>
                      {row.status === "Rejected" ? (
                        <div className="text-xs text-rose-700">
                          {row.rejectedDate ? `Rejected ${fmtDate(row.rejectedDate)}` : "Rejection date not on the journey yet"}
                          {row.rejectedBy ? ` by ${row.rejectedBy}` : ""}
                          {row.resubmittedBy ? ` · Refiled as ${row.resubmittedBy}` : row.needsResubmission ? " · Needs refile" : ""}
                        </div>
                      ) : null}
                      {row.status === "Cancelled" && row.stageSinceDate ? (
                        <div className="text-xs text-ink-faint">Cancelled {fmtDate(row.stageSinceDate)}</div>
                      ) : null}
                    </button>
                  ))}
                </div>
              </Card>
            )) : <Card className="p-4 text-sm text-ink-faint">{loading ? "Loading…" : "No Coulson claims on this view"}</Card>}
          </div>
        </>
      )}

      {selectedApp ? (
        <SchemeDetail
          file={selectedApp}
          isMoneyDesk={isMoneyDesk}
          onMatch={() => setMatchClaim(selectedApp.scheme)}
          onReceipt={() => setReceipt(true)}
          onSettle={() => setSettle(selectedApp.scheme)}
          onClose={() => setSelectedId("")}
          onDrop={() => {
            post("/claims/drop-extra-support", { claimId: selectedApp.scheme.claimId, leadId: selectedApp.scheme.leadId })
              .then(() => { toast.success("Extra Support dropped"); setSelectedId(""); load(); })
              .catch((err) => toast.error(apiErrorMessage(err, "Could not drop")));
          }}
        />
      ) : null}

      {selectedCoulson ? (
        <EulerDetail
          row={selectedCoulson}
          file={{ ...eulerFile(selectedCoulson), trail: coulsonClaimTrail(selectedCoulson, coulsonRows) }}
          onMatch={(line, relink) => setMatchRow({ ...selectedCoulson, matchLine: line, relink: Boolean(relink) })}
          onDone={() => { setSelectedId(""); load(); }}
          onClose={() => setSelectedId("")}
          trail={claimChassis}
          onOpenClaim={(id) => setSelectedId(id)}
        />
      ) : null}

      {drawer}
      {settle ? <SettleModal claim={settle} onClose={() => setSettle(null)} onDone={() => { setSettle(null); setSelectedId(""); load(); }} /> : null}
      {receipt ? <ClaimReceiptModal rows={outstandingRows} onClose={() => setReceipt(false)} onDone={() => { setReceipt(false); load(); }} /> : null}
      {manual ? <ManualClaimModal leads={leads} onClose={() => setManual(false)} onDone={() => { setManual(false); load(); }} /> : null}
      {matchClaim ? <MatchOemModal claim={matchClaim} onClose={() => setMatchClaim(null)} onDone={() => { setMatchClaim(null); setSelectedId(""); load(); }} /> : null}
      {matchRow ? <MatchRegisterModal row={matchRow} onClose={() => setMatchRow(null)} onDone={() => { setMatchRow(null); setSelectedId(""); load(); }} /> : null}
    </div>
  );
}

function ChassisTrail({ trail, onOpenClaim }) {
  return (
    <Card className="mb-4 p-4" data-testid="chassis-claim-trail">
      <div className="font-semibold">All claims on {trail.chassis}</div>
      <div className="mt-2 text-xs font-semibold uppercase tracking-wide text-ink-faint">This app</div>
      {trail.app.length ? trail.app.map((file) => (
        <button key={file.id} type="button" className="mt-1 block text-left text-sm" onClick={() => onOpenClaim(file.id)}>
          {file.customer} · {file.component} · {file.coulson}
          {file.trail.length ? ` · ${file.trail.map((step) => step.claimNumber).join(" → ")}` : ""}
        </button>
      )) : <p className="text-sm text-ink-faint">No app claim on this chassis.</p>}
      <div className="mt-3 text-xs font-semibold uppercase tracking-wide text-ink-faint">Coulson</div>
      {trail.coulson.length ? trail.coulson.map((row) => (
        <button key={row.claimNumber} type="button" className="mt-1 block text-left text-sm" onClick={() => onOpenClaim(row.claimNumber)}>
          <span className="font-mono">{row.claimNumber}</span> · {registerStatus(row.status)}
          {row.stageSinceDate ? ` · last status ${fmtDate(row.stageSinceDate)}` : ""}
          {row.rejectedDate ? ` · rejected ${fmtDate(row.rejectedDate)}` : ""}
          {row.resubmittedBy ? ` · refiled as ${row.resubmittedBy}` : ""}
        </button>
      )) : <p className="text-sm text-ink-faint">No Coulson claim on this chassis.</p>}
    </Card>
  );
}

function ClaimTrail({ trail }) {
  if (!trail || !trail.length) {
    return <p className="text-sm text-ink-faint mt-2">No Coulson claim on this file yet.</p>;
  }
  return (
    <div className="mt-3" data-testid="claim-trail">
      <div className="text-xs font-semibold text-ink-faint uppercase tracking-wide mb-2">Claim trail</div>
      <div className="space-y-2">
        {trail.map((step, index) => {
          const prev = trail[index - 1];
          const refiled = prev && prev.oemStatus === "Rejected";
          return (
            <div key={step.claimNumber} className="rounded-lg border border-line px-3 py-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-mono font-semibold">{step.claimNumber}</span>
                <Badge tone={claimStatusTone(step.oemStatus)}>{registerStatus(step.oemStatus) || "Open"}</Badge>
                {step.current ? <span className="text-xs text-ink-soft">Current claim</span> : <span className="text-xs text-ink-faint">Earlier claim</span>}
              </div>
              <div className="text-xs text-ink-faint mt-1">
                {step.createdAt ? `Raised ${fmtDate(String(step.createdAt).slice(0, 10))}. ` : ""}
                {refiled && step.createdAt ? `Refiled ${fmtDate(String(step.createdAt).slice(0, 10))}. ` : ""}
                {step.oemStatus === "Rejected" && step.rejectedDate ? `Rejected ${fmtDate(step.rejectedDate)}` : ""}
                {step.rejectedBy ? ` by ${step.rejectedBy}` : ""}
                {step.stageSinceDate && step.oemStatus !== "Rejected" ? ` Last status ${fmtDate(step.stageSinceDate)}.` : ""}
                {step.stageLabel && step.oemStatus !== "Rejected" ? ` ${step.stageDays || 0} days since that update.` : ""}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function SchemeDetail({ file, isMoneyDesk, onMatch, onReceipt, onSettle, onDrop, onClose }) {
  const row = file.scheme;
  const relink = file.next === "Relink";
  return (
    <Card className="mt-4 p-4 overflow-y-auto overscroll-contain" data-testid="claims-desk-detail" style={{ maxHeight: PANEL_MAX_H }}>
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="font-heading font-bold text-ink">{row.customer || "Claim"}</div>
          <div className="text-xs text-ink-faint mt-1">
            {row.leadId} · {file.component} · {file.chassis || "chassis missing"} · {file.invoice || "invoice missing"}
          </div>
          <div className="text-sm text-ink-soft mt-2">
            Eligible {inr(row.eligibleClaim)}. Coulson {inr(row.coulsonAmount || 0)}. Received {inr(row.receivedAmount)}. Still due {inr(file.due)}.
            {claimAmountMismatch(file) ? " Coulson amount differs from this claim." : ""}
            {" "}{file.status}.
            {ageText(file.days, file.since) ? ` ${ageText(file.days, file.since)}.` : ""}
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
          {file.due > 0.01 && file.bucket !== "paid" ? <Button variant="secondary" onClick={onReceipt}>Record money</Button> : null}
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
          File this in Coulson with this chassis, invoice, and the document for the claim item. Then Sync from Coulson. The status changes here after that sync.
        </p>
      ) : null}
      <ClaimTrail trail={file.trail} />
    </Card>
  );
}

function EulerDetail({ row, file, onMatch, onDone, onClose, trail, onOpenClaim }) {
  const match = registerMatchOf(row);
  const lines = rowLineItems(row);
  return (
    <Card className="mt-4 p-4 overflow-y-auto overscroll-contain" data-testid="claims-desk-detail" style={{ maxHeight: PANEL_MAX_H }}>
      <div className="font-heading font-bold text-ink">{row.claimNumber}</div>
      <div className="text-sm text-ink-soft mt-1">
        {registerStatus(row.status) || "Open"}. Claimed {inr(row.claimedAmount)}.
        {row.createdDate ? ` Raised ${fmtDate(row.createdDate)}.` : ""}
        {ageText(row.stageDays, row.stageSinceDate) ? ` ${ageText(row.stageDays, row.stageSinceDate)}.` : ""}
        {row.status === "Rejected" && row.rejectedDate ? ` Rejected ${fmtDate(row.rejectedDate)}${row.rejectedBy ? ` by ${row.rejectedBy}` : ""}.` : ""}
        {row.resubmittedBy ? ` Refiled as ${row.resubmittedBy}.` : ""}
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
      {trail ? <div className="mt-3"><ChassisTrail trail={trail} onOpenClaim={onOpenClaim} /></div> : null}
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
