import React, { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { RefreshCw, AlertTriangle, FileText, Clock, XCircle, Link2Off, ExternalLink, RotateCcw, Link2, Plus } from "lucide-react";
import { toast } from "sonner";
import { get, post, apiErrorMessage } from "../lib/api";
import { inr, fmtDate } from "../lib/format";
import { REGISTER_MATCH, registerMatchOf, claimsHref, componentLabel, DocFlag, QueryMark, oemLineText, lineNeedsCreate, lineLeadIds, lineLeadLabel, lineChassisList, looksCombinedSupport, matchRegisterLeadRows, matchableExtraUnitRows, extraSupportLeadOptions, extraSupportMatchUnitSnos, isOpenRegisterRow, isRelinkableRegisterRow, registerMatchKeys, rowLeadIds, rowLineItems } from "../lib/claimMatch";
import { Card, PageHeader, StatCard, Table, Badge, Button, Select, Input, Modal, Field } from "../components/ui";
import ReportActions from "../components/ReportActions";
import { useLeadDrawer, LeadLink } from "../components/LeadLink";
import { useAuth } from "../context/AuthContext";
import ClaimsDeskSwitch from "../components/ClaimsDeskSwitch";

// Euler's own ladder. Approval stages are the ones worth chasing; the terminal
// three have stopped moving and are toned apart so they never read as "pending".
const TERMINAL = ["Settled", "Rejected", "Cancelled"];
const STATUS_TONE = {
  Settled: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  Rejected: "bg-rose-50 text-rose-700 ring-rose-600/20",
  Cancelled: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  "Credit Note Generated": "bg-blue-50 text-blue-700 ring-blue-600/20",
  "Sales Invoice Generated": "bg-blue-50 text-blue-700 ring-blue-600/20",
};
const tone = (s) => STATUS_TONE[s] || "bg-amber-50 text-amber-800 ring-amber-600/20";

// Days a single desk has been holding the claim. Colour is the whole point:
// a week is a nudge, a fortnight is a phone call.
function stageTone(days) {
  if (days > 15) return "text-rose-600 font-semibold";
  if (days >= 7) return "text-amber-700 font-semibold";
  return "text-ink-soft";
}

function rowChassisList(r) {
  const fromLines = rowLineItems(r).flatMap((li) => lineChassisList(li));
  const direct = String(r.chassis || r.chassisNumber || "").trim();
  const found = [...fromLines, direct].map((c) => String(c || "").trim().toUpperCase()).filter(Boolean);
  return [...new Set(found)];
}

function groupClaimsByChassis(rows) {
  const groups = [];
  const index = new Map();
  for (const r of rows) {
    const keys = rowChassisList(r);
    const chassisKeys = keys.length ? keys : ["No chassis"];
    for (const chassis of chassisKeys) {
      let g = index.get(chassis);
      if (!g) {
        g = { chassis, claims: [] };
        index.set(chassis, g);
        groups.push(g);
      }
      g.claims.push(r);
    }
  }
  for (const g of groups) {
    g.claims.sort((a, b) => String(a.createdAt || a.createdDate || "").localeCompare(String(b.createdAt || b.createdDate || "")));
  }
  groups.sort((a, b) => {
    const hold = (g) => Math.max(0, ...g.claims.map((c) => (c.terminal ? 0 : Number(c.stageDays) || 0)));
    return hold(b) - hold(a) || a.chassis.localeCompare(b.chassis);
  });
  return groups;
}

export default function OemClaims({ missingVehicleOnly = false }) {
  const { canSyncOemClaims } = useAuth();
  const [params, setParams] = useSearchParams();
  const [summary, setSummary] = useState(null);
  const [rows, setRows] = useState([]);
  const [status, setStatus] = useState("");
  const [unlinked, setUnlinked] = useState(false);
  const [missingDoc, setMissingDoc] = useState(false);
  const [inQuery, setInQuery] = useState(false);
  const [matchFilter, setMatchFilter] = useState("");
  const [q, setQ] = useState(params.get("q") || "");
  const [syncing, setSyncing] = useState(false);
  const [matchRow, setMatchRow] = useState(null);
  const [groupByChassis, setGroupByChassis] = useState(true);
  const [overdueOnly, setOverdueOnly] = useState(false);

  const chassis = params.get("chassis") || "";
  const invoice = params.get("invoice") || "";
  const leadId = params.get("leadId") || "";
  const qParam = params.get("q") || "";

  const load = useCallback(() => {
    return Promise.all([
      get("/oem-claims/summary").then(setSummary).catch(() => setSummary(null)),
      get("/oem-claims", {
      ...(status ? { status } : {}),
      ...(unlinked ? { unlinked: true } : {}),
      ...(missingDoc ? { missingDoc: true } : {}),
      ...(inQuery ? { inQuery: true } : {}),
      ...(missingVehicleOnly ? { missingVehicle: true } : {}),
      ...(!missingVehicleOnly && !qParam && !chassis && !invoice && !leadId
        ? { excludeMissingVehicle: true } : {}),
      ...(qParam ? { q: qParam } : {}),
      ...(chassis ? { chassis } : {}),
      ...(invoice ? { invoice } : {}),
      ...(leadId ? { leadId } : {}),
    }).then((r) => setRows(Array.isArray(r) ? r : [])).catch(() => setRows([])),
    ]);
  }, [status, unlinked, missingDoc, inQuery, qParam, chassis, invoice, leadId, missingVehicleOnly]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { setQ(qParam); }, [qParam]);
  const { openLead, drawer } = useLeadDrawer(load);

  const applySearch = (e) => {
    e?.preventDefault?.();
    const next = new URLSearchParams(params);
    if (q.trim()) next.set("q", q.trim());
    else next.delete("q");
    setParams(next, { replace: true });
  };

  const clearJoin = () => {
    const next = new URLSearchParams(params);
    next.delete("chassis");
    next.delete("invoice");
    next.delete("leadId");
    next.delete("q");
    setQ("");
    setParams(next, { replace: true });
  };

  const sync = async () => {
    setSyncing(true);
    try {
      const r = await post("/integrations/coulson/sync-claims", {});
      toast.success(`${r.claimsMirrored} claims mirrored from Euler`);
      if (r.claimsIncomplete) {
        toast.error(`Only ${r.claimsMirrored} of ${r.claimsExpected} claims came back`);
      }
      if ((r.claimsWithVehicle || 0) < (r.claimsMirrored || 0)) {
        toast.error(
          `Chassis/invoice on ${r.claimsWithVehicle || 0} of ${r.claimsMirrored} claims — sync again after deploy if this stays 0`
        );
      }
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not reach Coulson"));
    } finally {
      setSyncing(false);
    }
  };

  if (!summary) return <div className="text-ink-faint text-sm">Loading OEM claims…</div>;

  const totals = summary.totals || {};
  const mirror = summary.mirror || {};
  const buckets = Array.isArray(summary.buckets) ? summary.buckets : [];
  const rejected = Array.isArray(summary.rejected) ? summary.rejected : [];
  const invoiceConflicts = Array.isArray(summary.invoiceConflicts) ? summary.invoiceConflicts : [];
  const openCount = buckets
    .filter((b) => !TERMINAL.includes(b.status))
    .reduce((s, b) => s + (b.count || 0), 0);
  const joinActive = Boolean(chassis || invoice || leadId || qParam);

  const visibleRows = (matchFilter
    ? rows.filter((r) => (r.registerMatch?.state || "") === matchFilter)
    : rows).filter((r) => !overdueOnly || r.stageOverdue);
  const chassisGroups = groupByChassis ? groupClaimsByChassis(visibleRows) : [];
  const matchCounts = rows.reduce((acc, r) => {
    const s = r.registerMatch?.state;
    if (s) acc[s] = (acc[s] || 0) + 1;
    return acc;
  }, {});

  return (
    <div>
      <PageHeader
        title={missingVehicleOnly ? "OEM claims without chassis / invoice" : "OEM Claim Settlements"}
        subtitle={missingVehicleOnly
          ? `${mirror.missingVehicle || rows.length} Euler claims with no vehicle id · Match or Create after you pick a lead`
          : `${summary.total} claims filed with Euler${
            mirror.syncedAt ? ` · synced ${fmtDate(String(mirror.syncedAt).slice(0, 10))}` : ""
          }`}
        actions={<div className="flex items-center gap-2">
          <ClaimsDeskSwitch />
          <ReportActions onRefresh={load} />
          <Link to="/claims" data-testid="open-scheme-register"
            className="inline-flex items-center gap-1.5 text-sm font-medium text-cobalt hover:underline">
            Scheme Claim Register <ExternalLink size={14} />
          </Link>
          {missingVehicleOnly ? (
            <Link to="/oem-claims" className="text-sm font-medium text-cobalt hover:underline">
              All OEM settlements
            </Link>
          ) : (
            <Link to="/oem-claims/no-vehicle" data-testid="open-oem-no-vehicle"
              className="text-sm font-medium text-amber-800 hover:underline">
              No chassis / invoice ({mirror.missingVehicle || 0})
            </Link>
          )}
          {canSyncOemClaims ? (
            <Button data-testid="sync-oem-claims" onClick={sync} disabled={syncing}>
              <RefreshCw size={16} className={syncing ? "animate-spin" : ""} />
              {syncing ? "Syncing…" : "Sync from Euler"}
            </Button>
          ) : null}
        </div>}
      />

      {/* A mirror holding a fraction of the register is worse than none at all —
          it looks like an answer. Say so before any number below is believed. */}
      {mirror.incomplete && (
        <Card className="mb-4 border-rose-200 bg-rose-50 p-4 flex items-start gap-3">
          <AlertTriangle size={18} className="text-rose-600 shrink-0 mt-0.5" />
          <div className="text-sm text-rose-800">
            <div className="font-semibold">This list is incomplete.</div>
            Euler reports {mirror.expected} claims; {mirror.mirrored} were mirrored. Every
            total on this page is understated until the next sync succeeds.
          </div>
        </Card>
      )}

      {!missingVehicleOnly && summary.total > 0 && (mirror.withVehicle || 0) < summary.total && (
        <Card className="mb-4 border-amber-200 bg-amber-50 p-4 flex items-start gap-3" data-testid="oem-missing-chassis">
          <AlertTriangle size={18} className="text-amber-700 shrink-0 mt-0.5" />
          <div className="text-sm text-amber-900">
            <div className="font-semibold">Chassis and invoice are missing on some claims.</div>
            {mirror.withVehicle || 0} of {summary.total} have a vehicle id. Use{" "}
            <b>Sync from Euler</b> — the detail call is{" "}
            <code className="text-xs">debit-note/journey</code>, not the list row.{" "}
            <Link to="/oem-claims/no-vehicle" className="font-semibold underline">
              Open the {mirror.missingVehicle || 0} claims without chassis or invoice
            </Link>
            {" "}to Match or Create them against a lead.
          </div>
        </Card>
      )}

      {joinActive && (
        <Card className="mb-4 p-3 flex flex-wrap items-center gap-2 text-sm" data-testid="oem-join-filter">
          <span className="text-ink-soft">Showing claims matching</span>
          {qParam && <Badge tone="bg-cobalt/10 text-cobalt ring-cobalt/20">claim {qParam}</Badge>}
          {chassis && <Badge tone="bg-cobalt/10 text-cobalt ring-cobalt/20">chassis {chassis}</Badge>}
          {invoice && <Badge tone="bg-cobalt/10 text-cobalt ring-cobalt/20">invoice {invoice}</Badge>}
          {leadId && <Badge tone="bg-cobalt/10 text-cobalt ring-cobalt/20">lead {leadId}</Badge>}
          <button className="text-xs text-cobalt hover:underline" onClick={clearJoin}>Clear</button>
        </Card>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6" data-testid="oem-claim-totals">
        <StatCard label="Open with Euler" value={openCount} sub={inr(totals.openClaimed)}
          icon={Clock} tone="text-amber-600" />
        <StatCard label="Total Claimed" value={inr(totals.claimed)} icon={FileText} />
        <StatCard label="Approved" value={inr(totals.approved)} tone="text-emerald-600" />
        <StatCard label="No document"
          value={mirror.missingDocument ?? "—"}
          sub="Each claim item needs its own file"
          icon={FileText}
          tone={(mirror.missingDocument || 0) > 0 ? "text-rose-600" : "text-ink"} />
      </div>

      {/* Reverse of the Scheme Claim Register colours: Euler has it, this app may not. */}
      <Card className="mb-6 p-4" data-testid="register-crosscheck">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
          <div className="text-xs font-semibold text-ink-faint uppercase tracking-wide">
            Cross-check with Scheme Claim Register
          </div>
          {matchFilter && (
            <button className="text-xs text-cobalt hover:underline" onClick={() => setMatchFilter("")}>
              Clear filter
            </button>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          {["in_register", "missing_register", "unmapped", "unknown_lead"].map((s) => (
            matchCounts[s] ? (
              <button key={s} onClick={() => setMatchFilter(matchFilter === s ? "" : s)}
                data-testid={`register-filter-${s}`}
                className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                  matchFilter === s ? "border-cobalt bg-cobalt/5" : "border-line hover:bg-zinc-50"}`}>
                <Badge tone={REGISTER_MATCH[s].tone}>{REGISTER_MATCH[s].label}</Badge>
                <div className="text-lg font-semibold text-ink mt-1">{matchCounts[s]}</div>
              </button>
            ) : null
          ))}
        </div>
        {(matchCounts.missing_register || matchCounts.unknown_lead) ? (
          <p className="mt-3 text-sm text-violet-800">
            Violet rows still need a lead. Grey rows never matched a chassis or invoice.
            Once a claim is matched to a lead it leaves this unmatched list.
          </p>
        ) : null}
      </Card>

      {/* Money the books may still be carrying as receivable that Euler has refused. */}
      {rejected.length > 0 && (
        <Card className="mb-6 p-4 border-rose-200">
          <div className="flex items-center gap-2 mb-3 text-rose-700 font-semibold text-sm">
            <XCircle size={16} /> {rejected.length} rejected by Euler
          </div>
          <p className="text-xs text-ink-faint mb-3">
            Euler does not reopen a rejected debit note — a resubmission is a new claim
            on the same chassis. Check the Scheme Claim Register if these are still listed
            as eligible.
          </p>
          <div className="flex flex-wrap gap-2">
            {rejected.map((r) => (
              <div key={r.claimNumber} className="rounded-lg border border-rose-200 bg-rose-50/60 px-3 py-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-mono font-semibold text-rose-800">{r.claimNumber}</span>
                  <span className="text-ink-soft">{inr(r.claimedAmount)}</span>
                  {r.rejectedDate
                    ? <span className="text-rose-800">Rejected {fmtDate(r.rejectedDate)}</span>
                    : <span className="text-ink-faint">Rejection date not on the journey yet</span>}
                  {r.rejectedBy ? <span className="text-ink-faint">by {r.rejectedBy}</span> : null}
                  {r.resubmittedBy
                    ? <Badge tone="bg-sky-50 text-sky-700 ring-sky-600/20">Refiled as {r.resubmittedBy}</Badge>
                    : r.needsResubmission
                      ? <Badge tone="bg-rose-100 text-rose-800 ring-rose-600/30">
                          <RotateCcw size={11} className="inline mr-0.5" /> Needs refile
                        </Badge>
                      : null}
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-1.5">
                  {rowLeadIds(r).length
                    ? rowLeadIds(r).map((id) => (
                      <LeadLink key={id} leadId={id} onOpen={openLead} />
                    ))
                    : <span className="text-ink-faint">not linked</span>}
                </div>
              </div>
            ))}
          </div>
        </Card>
      )}

      {invoiceConflicts.length > 0 && (
        <Card className="mb-6 p-4 border-amber-200">
          <div className="flex items-center gap-2 mb-2 text-amber-800 font-semibold text-sm">
            <AlertTriangle size={16} /> Invoice disagreements
          </div>
          <p className="text-xs text-ink-faint mb-2">
            Chassis still matches the lead. The OEM claim was filed on the cancelled
            invoice; the new tax invoice is on the lead.
          </p>
          <ul className="text-xs text-ink-soft space-y-1">
            {invoiceConflicts.map((c, i) => (
              <li key={i}>
                <span className="font-mono">{c.claimNumber}</span>
                {c.invoiceCancelled || (c.cancelledInvoice && c.newInvoice)
                  ? <> — {c.chassis || "chassis"}: invoice <span className="font-mono">{c.cancelledInvoice}</span> cancelled; new invoice <span className="font-mono">{c.newInvoice}</span>{c.leadId ? <> on <span className="font-mono">{c.leadId}</span></> : null}</>
                  : <> — {c.detail}</>}
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card className="mb-6 p-4">
        <div className="text-xs font-semibold text-ink-faint uppercase tracking-wide mb-3">
          Where the claims are sitting
        </div>
        <div className="flex flex-wrap gap-2">
          {buckets.map((b) => (
            <button key={b.status} onClick={() => setStatus(status === b.status ? "" : b.status)}
              className={`text-left rounded-lg border px-3 py-2 transition-colors ${
                status === b.status ? "border-cobalt bg-cobalt/5" : "border-line hover:bg-zinc-50"}`}>
              <div className="text-[11px] text-ink-faint uppercase tracking-wide">{b.status}</div>
              <div className="text-lg font-semibold text-ink">{b.count}</div>
              <div className="text-xs text-ink-faint">{inr(b.claimed)}</div>
            </button>
          ))}
        </div>
      </Card>

      <form onSubmit={applySearch} className="flex flex-wrap items-center gap-2 mb-4">
        <Input
          data-testid="oem-claim-search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Claim no. / chassis / invoice / lead"
          className="max-w-xs"
        />
        <Button type="submit" variant="secondary">Search</Button>
        <Select value={status} onChange={(e) => setStatus(e.target.value)} className="max-w-xs">
          <option value="">All statuses</option>
          {buckets.map((b) => <option key={b.status}>{b.status}</option>)}
        </Select>
        <Button type="button" variant={unlinked ? "primary" : "secondary"} onClick={() => setUnlinked((v) => !v)}>
          <Link2Off size={16} /> Not linked to a lead
        </Button>
        <Button type="button" variant={missingDoc ? "primary" : "secondary"}
          data-testid="oem-missing-doc-filter"
          onClick={() => setMissingDoc((v) => !v)}>
          <FileText size={16} /> No document
        </Button>
        <Button type="button" variant={groupByChassis ? "primary" : "secondary"}
          data-testid="oem-group-chassis"
          onClick={() => setGroupByChassis((v) => !v)}>
          Group by chassis
        </Button>
        <Button type="button" variant={overdueOnly ? "primary" : "secondary"}
          data-testid="oem-overdue-filter"
          onClick={() => setOverdueOnly((v) => !v)}>
          Over 15 days at a desk
        </Button>
        <Button type="button" variant={inQuery ? "primary" : "secondary"}
          data-testid="oem-in-query-filter"
          onClick={() => setInQuery((v) => !v)}>
          Euler is asking
        </Button>
      </form>

      {groupByChassis && (
        <div className="space-y-3 mb-6 overflow-y-auto overscroll-contain" data-testid="oem-chassis-trail" style={{ maxHeight: "min(28rem, calc(100dvh - 14rem))" }}>
          {chassisGroups.length === 0 ? (
            <p className="text-sm text-ink-faint">No chassis trail matches this filter.</p>
          ) : chassisGroups.map((g) => (
            <Card key={g.chassis} className="p-4" data-testid={`oem-chassis-${g.chassis}`}>
              <div className="flex flex-wrap items-baseline justify-between gap-2 mb-2">
                <div className="font-mono font-semibold text-ink">{g.chassis}</div>
                <div className="text-xs text-ink-faint">{g.claims.length} claim{g.claims.length === 1 ? "" : "s"}</div>
              </div>
              <div className="space-y-2">
                {g.claims.map((r) => (
                  <div key={r.claimNumber} className="rounded-lg border border-line px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-semibold text-cobalt">{r.claimNumber}</span>
                      <Badge tone={tone(r.status)}>{r.status}</Badge>
                      <span className="text-xs text-ink-faint">Raised {fmtDate(r.createdDate)}</span>
                      {r.status === "Rejected" ? (
                        <span className="text-xs text-rose-700">
                          {r.rejectedDate ? `Rejected ${fmtDate(r.rejectedDate)}` : "Rejected · date not on journey"}
                          {r.rejectedBy ? ` by ${r.rejectedBy}` : ""}
                        </span>
                      ) : null}
                    </div>
                    {!r.terminal && r.stageLabel ? (
                      <div className={`text-xs mt-1 ${stageTone(r.stageDays)}`}>
                        {r.stageDays}d under {r.stageLabel}
                        {r.stageSinceDate ? ` since ${fmtDate(r.stageSinceDate)}` : ""}
                        {r.stageOverdue ? " · past the 15-day limit" : ""}
                      </div>
                    ) : null}
                    <div className="text-xs text-ink-soft mt-1">
                      Claimed {inr(r.claimedAmount)} · Approved {inr(r.approvedAmount)}
                      {r.registerMatch?.resubmittedBy ? ` · refiled as ${r.registerMatch.resubmittedBy}` : ""}
                    </div>
                  </div>
                ))}
              </div>
            </Card>
          ))}
        </div>
      )}
      <Table
        rowKey="claimNumber"
        rowClassName={(r) => registerMatchOf(r).row}
        columns={[
          { key: "claimNumber", label: "Claim", mono: true, render: (r) => (
            <div>
              <div className="font-semibold text-cobalt">{r.claimNumber}</div>
              <div className="text-xs text-ink-faint">{r.settlementType}</div>
            </div>
          )},
          { key: "registerMatch", label: "In this app", render: (r) => {
            const m = registerMatchOf(r);
            return (
              <div className="flex flex-col items-start gap-1" title={r.registerMatch?.detail || ""}>
                <Badge tone={m.tone}>{m.label}</Badge>
                {(r.registerMatch?.mappedComponents || []).length ? (
                  <span className="text-[10px] text-ink-faint">
                    {(r.registerMatch.mappedComponents || []).map(componentLabel).join(", ")}
                  </span>
                ) : null}
                {r.registerMatch?.resubmittedBy
                  ? <span className="text-[10px] text-sky-700">Refiled as {r.registerMatch.resubmittedBy}</span>
                  : r.registerMatch?.needsResubmission
                    ? <span className="text-[10px] text-rose-700">Needs refile</span>
                    : null}
              </div>
            );
          }},
          { key: "status", label: "Status", render: (r) => (
            <div className="flex flex-col gap-1 items-start">
              <Badge tone={tone(r.status)}>{r.status}</Badge>
              {!r.terminal && r.stageLabel && (
                <span className={`text-xs ${stageTone(r.stageDays)}`}>
                  {r.stageDays}d at {r.stageLabel}
                  {r.stageSinceDate ? ` · since ${fmtDate(r.stageSinceDate)}` : ""}
                  {r.stageOverdue ? " · over 15 days" : ""}
                </span>
              )}
              {r.status === "Rejected" && r.rejectedDate ? (
                <span className="text-xs text-rose-700">Rejected {fmtDate(r.rejectedDate)}</span>
              ) : null}
            </div>
          )},
          { key: "lead", label: "Lead", render: (r) => (
            rowLeadIds(r).length ? (
              <div className="flex flex-col items-start gap-0.5">
                {rowLeadIds(r).map((id) => (
                  <LeadLink key={id} leadId={id} onOpen={openLead}
                    subtitle={lineLeadLabel(
                      rowLineItems(r).find((li) => lineLeadIds(li).includes(id)) || {},
                      id)} />
                ))}
                <Link to={claimsHref({ leadId: rowLeadIds(r)[0] })}
                  onClick={(e) => e.stopPropagation()}
                  className="text-[10px] text-cobalt hover:underline">Scheme register</Link>
              </div>
            ) : <Badge tone="bg-zinc-100 text-zinc-600 ring-zinc-500/20">Not linked</Badge>
          )},
          { key: "vehicle", label: "Claim items", render: (r) => (
            rowLineItems(r).length ? (
            <div className="text-xs space-y-2">
              {rowLineItems(r).map((li, i) => (
                <div key={li.lineId || i} className="mb-1 pb-1 border-b border-zinc-100 last:border-0 last:mb-0 last:pb-0"
                  data-testid={`oem-line-${r.claimNumber}-${li.lineId || i}`}>
                  <div className="font-medium text-ink whitespace-normal leading-snug">
                    {oemLineText(li)}
                  </div>
                  {li.claimType && oemLineText(li) !== li.claimType ? (
                    <div className="text-[10px] text-ink-faint">{li.claimType}</div>
                  ) : null}
                  <div className="text-ink-faint">
                    {[li.model, li.variant].filter(Boolean).join(" ")
                      || li.chassis
                      || li.sourceInvoiceNumber
                      || ""}
                  </div>
                  {lineChassisList(li).map((ch) => (
                    <div key={ch} className="font-mono text-ink-faint">
                      {ch}{li.unitSno ? ` · unit ${li.unitSno}` : ""}
                    </div>
                  ))}
                  {li.sourceInvoiceNumber
                    ? <div className="font-mono text-ink-faint">{li.sourceInvoiceNumber}</div>
                    : null}
                  {li.invoiceCancelled || li.invoiceMismatch ? (
                    <div className="text-[10px] text-amber-800">
                      Invoice cancelled
                      {li.cancelledInvoiceNumber ? ` ${li.cancelledInvoiceNumber}` : ""}
                      {li.newInvoiceNumber ? ` · new ${li.newInvoiceNumber}` : ""}
                    </div>
                  ) : null}
                  {li.totalAmount ? (
                    <div className="font-mono text-ink-soft">{inr(li.totalAmount)}</div>
                  ) : null}
                  {lineLeadIds(li).length > 1 ? (
                    <div className="text-[10px] text-violet-800">
                      Matched to {lineLeadIds(li).length} leads
                    </div>
                  ) : looksCombinedSupport(li) ? (
                    <div className="text-[10px] text-amber-800">
                      Combined amount — match each lead
                    </div>
                  ) : null}
                  <div className={(li.documentCount || 0) > 0 ? "text-emerald-700" : "text-rose-600"}>
                    {(li.documentCount || 0) > 0
                      ? `${li.documentCount} doc${li.documentCount === 1 ? "" : "s"}`
                      : "No docs"}
                  </div>
                  {li.inQuery || li.queryRemark ? (
                    <div className="text-[10px] text-orange-800">
                      Euler is asking{li.queryRemark ? `: ${li.queryRemark}` : ""}
                    </div>
                  ) : null}
                  <div className="flex flex-wrap items-center gap-2 mt-0.5">
                    <button type="button"
                      data-testid={`oem-manual-match-${r.claimNumber}-${li.lineId || i}`}
                      onClick={(e) => { e.stopPropagation(); setMatchRow({ ...r, matchLine: li }); }}
                      className="text-xs text-cobalt hover:underline inline-flex items-center gap-1">
                      <Link2 size={12} /> {lineLeadIds(li).length ? "Add lead" : "Match"}
                    </button>
                    <RelinkButton row={r} line={li}
                      onClick={(e) => { e.stopPropagation(); setMatchRow({ ...r, matchLine: li, relink: true }); }} />
                    {lineNeedsCreate(r, li) ? (
                      <CreateOemButton row={r} line={li} onDone={load} />
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
            ) : <span className="text-xs text-ink-faint">Not pulled — sync again</span>
          )},
          { key: "claimedAmount", label: "Claimed", align: "right", mono: true,
            render: (r) => inr(r.claimedAmount) },
          { key: "approvedAmount", label: "Approved", align: "right", mono: true,
            render: (r) => <span className={r.approvedAmount > 0 ? "text-emerald-600 font-semibold" : "text-ink-faint"}>{inr(r.approvedAmount)}</span> },
          { key: "createdDate", label: "Raised", render: (r) => (
            <div className="text-xs">
              <div>{fmtDate(r.createdDate)}</div>
              {!r.terminal && <div className="text-ink-faint">{r.claimAgeingDays}d old</div>}
            </div>
          )},
          { key: "doc", label: "Docs", render: (r) => (
            <DocFlag yes={r.hasDocument} url={r.claimDocumentUrl} count={r.documentCount}
              lines={r.lineItemCount} documented={r.documentedLineCount} />
          )},
          { key: "inQuery", label: "In query", render: (r) => (
            <QueryMark on={r.hasInQuery} remark={r.queryRemark} />
          )},
          { key: "match", label: "", render: (r) => (
            rowLineItems(r).length > 1 ? (
              <span className="text-[10px] text-ink-faint">Match each item</span>
            ) : (
            <div className="flex flex-col items-end gap-1">
              <button type="button" data-testid={`oem-manual-match-${r.claimNumber}`}
                onClick={(e) => { e.stopPropagation(); setMatchRow({ ...r, matchLine: rowLineItems(r)[0] }); }}
                className="text-xs text-cobalt hover:underline inline-flex items-center gap-1">
                <Link2 size={12} /> {lineLeadIds(rowLineItems(r)[0] || {}).length ? "Add lead" : "Match"}
              </button>
              <RelinkButton row={r} line={rowLineItems(r)[0] || {}}
                onClick={(e) => { e.stopPropagation(); setMatchRow({ ...r, matchLine: rowLineItems(r)[0], relink: true }); }} />
              {lineNeedsCreate(r, rowLineItems(r)[0] || {}) ? (
                <CreateOemButton row={r} line={rowLineItems(r)[0] || {}} onDone={load} />
              ) : null}
            </div>
            )
          )},
        ]}
        rows={visibleRows}
        empty={mirror.syncedAt ? "No claims match this filter" : "Not synced from Euler yet"}
      />
      {drawer}
      {matchRow && (
        <MatchRegisterModal row={matchRow} onClose={() => setMatchRow(null)}
          onDone={() => { setMatchRow(null); load(); }} />
      )}
    </div>
  );
}

export function CreateOemButton({ row, line, onDone }) {
  const [busy, setBusy] = useState(false);
  const go = async (e) => {
    e?.stopPropagation?.();
    setBusy(true);
    try {
      const out = await post("/claims/oem-create", {
        claimNumber: row.claimNumber,
        lineId: line.lineId || "",
      });
      const name = out.register?.customer || out.register?.claimId || "register row";
      toast.success(out.created
        ? `Created ${name} from ${row.claimNumber}`
        : `${name} is already on the scheme register`);
      onDone();
    } catch (err) {
      toast.error(apiErrorMessage(err, "Could not create the register row"));
    } finally { setBusy(false); }
  };
  return (
    <button type="button" data-testid={`oem-create-${row.claimNumber}-${line?.lineId || "0"}`}
      onClick={go} disabled={busy}
      className="text-xs text-violet-800 hover:underline inline-flex items-center gap-1">
      <Plus size={12} /> {busy ? "Creating…" : "Create"}
    </button>
  );
}

function canRelinkTo(row) {
  return !["Cancelled", "Rejected"].includes(row?.status || "");
}

export function RelinkButton({ row, line, onClick }) {
  if (!canRelinkTo(row)) return null;
  return (
    <button type="button" data-testid={`oem-relink-${row.claimNumber}${line?.lineId ? `-${line.lineId}` : ""}`}
      onClick={onClick}
      className="text-xs text-cobalt hover:underline inline-flex items-center gap-1">
      <RotateCcw size={12} /> Relink
    </button>
  );
}

function optionId(r) {
  return `${r.leadId}::${r.unitSno || 0}`;
}

function optionLabel(r, { packUnitCount = 0 } = {}) {
  const bits = [r.leadId, r.customer || r.customerName || ""];
  if (packUnitCount > 1) bits.push(`${packUnitCount} units`);
  else if (r.unitSno) bits.push(`Unit ${r.unitSno}`);
  if (r.chassisNumber && packUnitCount <= 1) bits.push(r.chassisNumber);
  if (Number(r.claimAmount) > 0 && packUnitCount <= 1) bits.push(inr(r.claimAmount));
  if (r.relinkable && r.linkedOemClaimNumber) bits.push(`was ${r.linkedOemClaimNumber}`);
  return bits.filter(Boolean).join(" · ");
}

export function MatchRegisterModal({ row, onClose, onDone }) {
  const relink = !!row.relink;
  const line = row.matchLine || {};
  const already = lineLeadIds(line);
  const inferredKey = line.componentKey || (row.registerMatch?.mappedComponents || [])[0] || "";
  const relatedKey = registerMatchKeys(inferredKey)[0] || inferredKey;
  const [register, setRegister] = useState([]);
  const [loading, setLoading] = useState(true);
  const [leadId, setLeadId] = useState(already[0] || rowLeadIds(row)[0] || "");
  const [unitSno, setUnitSno] = useState(null);
  const [unitSnos, setUnitSnos] = useState([]);
  const [extraLeadIds, setExtraLeadIds] = useState(already.slice(1));
  const [addId, setAddId] = useState("");
  const [componentKey, setComponentKey] = useState(relatedKey);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setLoading(true);
    get("/claims/match-options")
      .then((rows) => setRegister(Array.isArray(rows) ? rows : []))
      .catch((e) => {
        toast.error(apiErrorMessage(e, "Could not load the scheme register"));
        setRegister([]);
      })
      .finally(() => setLoading(false));
  }, []);

  const lineChassisKey = lineChassisList(line).join("|");
  const packUnits = (relatedKey === "oemExtraSupport" || componentKey === "oemExtraSupport") && leadId
    ? matchableExtraUnitRows(register, leadId, relink)
    : [];
  const packUnitKey = packUnits.map((r) => `${r.unitSno}:${r.relinkable ? 1 : 0}`).join(",");
  useEffect(() => {
    if (!leadId || loading) return;
    const siblings = matchableExtraUnitRows(register, leadId, relink);
    if (siblings.length === 1 && siblings[0]?.unitSno) {
      setUnitSnos((cur) => (cur.length ? cur : [Number(siblings[0].unitSno)]));
      return;
    }
    if (siblings.length < 2) return;
    const chassis = lineChassisKey.split("|").filter(Boolean).map((c) => c.toUpperCase());
    const chassisHit = siblings
      .filter((r) => chassis.includes(String(r.chassisNumber || "").toUpperCase()))
      .map((r) => Number(r.unitSno));
    const cancelled = siblings.filter((r) => r.relinkable).map((r) => Number(r.unitSno));
    setUnitSnos((cur) => {
      if (cur.length) return cur;
      if (relink && cancelled.length) return cancelled;
      if (chassisHit.length) return chassisHit;
      if (unitSno) return [unitSno];
      return siblings[0]?.unitSno ? [Number(siblings[0].unitSno)] : [];
    });
  }, [leadId, loading, packUnitKey, lineChassisKey, unitSno, relink, register]);

  const picked = [leadId, ...extraLeadIds].filter(Boolean);
  const poolRows = register.filter((r) => (
    relink ? (isRelinkableRegisterRow(r) || isOpenRegisterRow(r)) : isOpenRegisterRow(r)
  ));
  // Prefer this scheme component, but if the OEM chip mapped to a key the
  // register does not use (Additional Discount Claim), still list unmatched files.
  const leadSource = matchRegisterLeadRows(poolRows, relatedKey);
  const extraPack = relatedKey === "oemExtraSupport" || componentKey === "oemExtraSupport";
  const leads = extraPack
    ? extraSupportLeadOptions(leadSource)
    : [...new Map(leadSource.map((r) => [optionId(r), r])).values()];
  for (const id of picked) {
    if (id && !leads.some((r) => r.leadId === id)) {
      const hit = poolRows.find((r) => r.leadId === id);
      if (hit) leads.unshift(hit);
    }
  }
  const leadRows = leadId
    ? register.filter((r) => r.leadId === leadId && (extraPack || !unitSno || (r.unitSno || 0) === unitSno))
    : [];
  const scopedLeadRows = leadRows.filter((r) => (
    relink ? (isRelinkableRegisterRow(r) || isOpenRegisterRow(r)) : isOpenRegisterRow(r)
  ));
  const relatedKeys = registerMatchKeys(relatedKey);
  let options = relatedKeys.length
    ? scopedLeadRows.filter((r) => relatedKeys.includes(r.componentKey))
    : scopedLeadRows;
  if (!options.length) options = scopedLeadRows;
  const extraCandidates = extraSupportLeadOptions(leads.filter((r) => r.leadId && !picked.includes(r.leadId)
    && (!componentKey || register.some((c) => c.leadId === r.leadId && c.componentKey === componentKey
      && (relink ? (isRelinkableRegisterRow(c) || isOpenRegisterRow(c)) : isOpenRegisterRow(c))))));
  const lineChassis = lineChassisList(line).map((c) => c.toUpperCase());
  const leadSelectValue = extraPack
    ? (leadId || "")
    : (leadId ? `${leadId}::${unitSno || 0}` : "");

  const save = async () => {
    if (!leadId || !componentKey) return toast.error("Pick a lead and a scheme component");
    if (packUnits.length > 1 && !extraSupportMatchUnitSnos(packUnits, unitSnos, unitSno).length) {
      return toast.error("Select which pack units this Extra Support claim applies to");
    }
    setBusy(true);
    try {
      const selectedUnits = extraPack
        ? extraSupportMatchUnitSnos(packUnits, unitSnos, unitSno)
        : (unitSno ? [unitSno] : []);
      await post("/claims/oem-match", {
        leadId, leadIds: picked, componentKey,
        claimNumber: row.claimNumber, lineId: line.lineId || "",
        ...(selectedUnits[0] ? { unitSno: selectedUnits[0] } : {}),
        ...(selectedUnits.length ? { unitSnos: selectedUnits } : {}),
      });
      toast.success(relink
        ? (picked.length > 1
          ? `Relinked ${row.claimNumber} to ${picked.length} leads`
          : `Relinked ${row.claimNumber} in place of the cancelled OEM claim`)
        : (picked.length > 1
          ? `Matched ${row.claimNumber} to ${picked.length} leads`
          : `Matched ${row.claimNumber} to the scheme register`));
      onDone();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save match"));
    } finally { setBusy(false); }
  };

  const clear = async () => {
    if (!leadId || !componentKey) return toast.error("Pick the register row to unlink");
    setBusy(true);
    try {
      const selectedUnits = extraPack
        ? extraSupportMatchUnitSnos(packUnits, unitSnos, unitSno)
        : (unitSno ? [unitSno] : []);
      await post("/claims/oem-match/clear", {
        leadId, componentKey,
        ...(selectedUnits[0] ? { unitSno: selectedUnits[0] } : {}),
        ...(selectedUnits.length ? { unitSnos: selectedUnits } : {}),
      });
      toast.success("Manual match cleared");
      onDone();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not clear match"));
    } finally { setBusy(false); }
  };

  return (
    <Modal onClose={onClose} width="max-w-lg" testid="oem-match-register-modal">
      <div className="p-5 border-b border-line">
        <div className="font-heading font-bold text-ink">
          {relink ? "Relink to Scheme Claim Register" : "Match to Scheme Claim Register"}
        </div>
        <div className="text-xs text-ink-faint mt-1 font-mono">{row.claimNumber}</div>
        {oemLineText(line) ? (
          <div className="text-xs text-ink-soft mt-2 whitespace-normal leading-snug">{oemLineText(line)}</div>
        ) : null}
      </div>
      <div className="p-5 space-y-3 overflow-y-auto">
        <p className="text-sm text-ink-soft">
          {relink
            ? "Use this when the previous OEM claim was cancelled and refiled under the right head, or to attach remaining pack units to this new debit note. Ticked vehicles move here. Money stays on the register."
            : "New Extra Support claims match by the chassis filled in the OEM app. Use this for older notes with no vehicle, or when wording did not join automatically. One OEM claim can cover some units of a pack; the rest stay open until they are matched. Money stays on the register; this only links the OEM claim."}
        </p>
        {looksCombinedSupport(line) ? (
          <p className="text-xs text-amber-800">
            Combined amount — add the second lead that has the same open component.
          </p>
        ) : null}
        <Field label="Lead">
          <Select data-testid="oem-match-lead" disabled={loading} value={leadSelectValue}
            onChange={(e) => {
              const raw = String(e.target.value || "");
              const [id, sno] = extraPack ? [raw, "0"] : raw.split("::");
              const nextId = id || "";
              const nextSno = Number(sno) || null;
              setLeadId(nextId);
              setUnitSno(extraPack ? null : nextSno);
              setExtraLeadIds([]);
              setComponentKey(relatedKey);
              const siblings = matchableExtraUnitRows(register, nextId, relink);
              const chassisHit = siblings
                .filter((r) => lineChassis.includes(String(r.chassisNumber || "").toUpperCase()))
                .map((r) => Number(r.unitSno));
              const cancelled = siblings.filter((r) => r.relinkable).map((r) => Number(r.unitSno));
              setUnitSnos(relink && cancelled.length
                ? cancelled
                : extraSupportMatchUnitSnos(siblings, chassisHit, nextSno));
            }}>
            <option value="">{loading ? "Loading register…" : "— pick lead —"}</option>
            {leads.map((r) => {
              const unitCount = matchableExtraUnitRows(register, r.leadId, relink).length;
              return (
                <option key={extraPack ? r.leadId : optionId(r)}
                  value={extraPack ? r.leadId : optionId(r)}>
                  {optionLabel(r, { packUnitCount: extraPack ? unitCount : 0 })
                    || `${r.leadId} · ${lineLeadLabel(line, r.leadId)}`}
                </option>
              );
            })}
          </Select>
          {!loading && !leads.length ? (
            <p className="text-xs text-amber-800 mt-1">
              {relink
                ? "No Extra Support units left to relink. Use Match for a lead that is not already attached, or cancel the previous OEM claim first."
                : relatedKey === "oemExtraSupport"
                  ? "No Extra Support files in CRM to match. Enter OEM Extra Support on the lead first — Match lists that file even before it is on Scheme Claim Register."
                  : "No Scheme Claim Register rows yet for this component. Open Scheme Claim Register, or enter the amount on the lead."}
            </p>
          ) : null}
        </Field>
        {packUnits.length > 1 ? (
          <Field label="Units this Extra Support claim covers">
            <p className="text-[11px] text-ink-faint mb-1.5">
              Tick only the vehicles on this debit note. Other units with Extra Support stay open until they are matched.
            </p>
            <div className="space-y-1" data-testid="oem-match-units">
              {packUnits.map((r) => {
                const sno = Number(r.unitSno);
                const checked = unitSnos.includes(sno);
                return (
                  <label key={optionId(r)} className="flex items-center gap-2 text-sm">
                    <input type="checkbox" data-testid={`oem-match-unit-${sno}`}
                      checked={checked}
                      onChange={() => setUnitSnos((cur) => (
                        checked ? cur.filter((n) => n !== sno) : [...cur, sno].sort((a, b) => a - b)
                      ))} />
                    <span>{optionLabel(r)}</span>
                  </label>
                );
              })}
            </div>
          </Field>
        ) : null}
        <Field label="Scheme component">
          <Select disabled={loading} value={componentKey} onChange={(e) => setComponentKey(e.target.value)}>
            <option value="">{loading ? "Loading…" : "— pick component —"}</option>
            {options.map((r) => (
              <option key={`${r.leadId}-${r.componentKey}`} value={r.componentKey}>
                {r.component || componentLabel(r.componentKey) || r.componentKey} · {r.claimStatus}
                {r.linkedOemClaimNumber ? ` · was ${r.linkedOemClaimNumber}` : ""}
              </option>
            ))}
          </Select>
        </Field>
        {(looksCombinedSupport(line) || extraLeadIds.length > 0 || extraCandidates.length > 0) ? (
          <Field label="Add another lead">
            <Select data-testid="oem-match-add-lead" value={addId}
              onChange={(e) => {
                const id = e.target.value;
                setAddId("");
                if (id && !picked.includes(id)) setExtraLeadIds((cur) => [...cur, id]);
              }}>
              <option value="">— pick lead —</option>
              {extraCandidates.map((r) => (
                <option key={r.leadId} value={r.leadId}>{r.leadId} · {r.customer || r.customerName || ""}</option>
              ))}
            </Select>
            {extraLeadIds.length ? (
              <div className="mt-1.5 space-y-1" data-testid="oem-match-lead-list">
                {extraLeadIds.map((id) => {
                  const r = leads.find((x) => x.leadId === id) || {};
                  return (
                    <div key={id} className="flex items-center justify-between gap-2 text-xs">
                      <span>{id} · {r.customer || r.customerName || lineLeadLabel(line, id)}</span>
                      <button type="button" className="text-cobalt hover:underline"
                        onClick={() => setExtraLeadIds((cur) => cur.filter((x) => x !== id))}>Remove</button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </Field>
        ) : null}
      </div>
      <div className="p-4 border-t border-line flex justify-between gap-2">
        <Button variant="ghost" onClick={clear} disabled={busy}>Clear match</Button>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onClose}>Cancel</Button>
          <Button onClick={save} disabled={busy} data-testid="oem-create-save">
            {busy ? "Saving…" : (relink ? "Relink" : "Save match")}
          </Button>
        </div>
      </div>
    </Modal>
  );
}
