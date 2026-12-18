import React, { useEffect, useState, useCallback, useRef } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { Plus, ChevronRight, Upload } from "lucide-react";
import ReportActions from "../components/ReportActions";
import { toast } from "sonner";
import { get, apiErrorMessage } from "../lib/api";
import { inr } from "../lib/format";
import { PageHeader, Button, Table, Badge, Input, Select } from "../components/ui";
import LeadDrawer from "./LeadDrawer";
import LeadImport from "./LeadImport";
import NewLeadDrawer from "./NewLeadDrawer";
import { useAuth } from "../context/AuthContext";
import PeriodBar from "../components/PeriodBar";
import { usePeriodState } from "../lib/period";
import CallLink from "../components/CallLink";
import CompleteFormatDrawer from "../components/CompleteFormatDrawer";
import { useDebouncedValue } from "../lib/useDebounced";

const REGISTER_STATUS_FILTERS = ["all", "Booked", "Finance Process", "Delivered", "Close Won"];
const FOLLOWUP_STATUS_FILTERS = ["all", "New", "Contacted", "Follow-up", "In Progress", "Lost"];

export default function Leads({ followup = false }) {
  const { isField, isExecutive, isShowroomAdmin, canManageShowroom } = useAuth();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [leads, setLeads] = useState([]);
  const [status, setStatus] = useState("all");
  const [needsUpdateOnly, setNeedsUpdateOnly] = useState(() => searchParams.get("needsUpdate") === "1");
  const [outstandingOnly, setOutstandingOnly] = useState(() => searchParams.get("outstanding") === "1");
  const [executive, setExecutive] = useState(() => searchParams.get("executive") || "");
  const fromField = searchParams.get("from") === "field";
  const [q, setQ] = useState("");
  const [loadError, setLoadError] = useState("");
  const [elsewhere, setElsewhere] = useState("");
  const [active, setActive] = useState(null);
  const [proceed, setProceed] = useState(null);
  const [showNew, setShowNew] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [masters, setMasters] = useState(null);
  const period = usePeriodState(searchParams.get("month") || "", searchParams.get("year") || "");
  const statusFilters = followup ? FOLLOWUP_STATUS_FILTERS : REGISTER_STATUS_FILTERS;
  // Search after typing stops, and keep only the newest answer — an older,
  // slower reply must not replace the list for what is in the box now.
  const searchQ = useDebouncedValue(q.trim(), 300);
  const loadSeq = useRef(0);
  const showExecFilter = !isExecutive;
  const execOptions = masters?.executives || [];

  const load = useCallback(() => {
    const seq = ++loadSeq.current;
    const params = {
      status, q: searchQ || undefined, ...period.params,
      ...(followup ? { followup: 1 } : {}),
      ...(!followup && outstandingOnly ? { outstanding: 1 } : {}),
      ...(executive ? { executive } : {}),
    };
    return get("/leads", params)
      .then((data) => {
        if (seq !== loadSeq.current) return Array.isArray(data) ? data : [];
        const rows = Array.isArray(data) ? data : [];
        setLeads(rows);
        setLoadError("");
        if (!followup && searchQ && rows.length === 0) {
          get("/leads", { q: searchQ, scope: "all", status: "all" })
            .then((all) => {
              if (seq !== loadSeq.current) return;
              const hit = Array.isArray(all) ? all[0] : null;
              if (!hit) {
                setElsewhere("");
                return;
              }
              const booked = /book|finance|deliver|close won/i.test(hit.currentStatus || "")
                || hit.deliveryStatus === "Delivered" || hit.bookingDate;
              const periodOn = Boolean(period.params.month || period.params.year);
              const statusOn = Boolean(status && status !== "all");
              const when = String(
                hit.deliveryDate || hit.bookingDate || hit.soldDate || hit.createdDate || ""
              ).slice(0, 10);
              // Period mismatch is the usual reason a search finds a file on All
              // but not on This month — do not blame the status tab.
              if (booked && periodOn) {
                setElsewhere(
                  `${hit.leadId} is ${hit.currentStatus || "Booked"}`
                  + (when ? ` (${when})` : "")
                  + " but outside this period. Try All or another month.",
                );
                return;
              }
              if (booked && statusOn) {
                setElsewhere(
                  `${hit.leadId} is on this register as ${hit.currentStatus || "Booked"}.`,
                );
                return;
              }
              setElsewhere(booked
                ? `${hit.leadId} is on this register as ${hit.currentStatus || "Booked"}.`
                : `${hit.leadId} is on Follow-up Lead Register as ${hit.currentStatus || "New"}.`);
            })
            .catch(() => { if (seq === loadSeq.current) setElsewhere(""); });
        } else {
          setElsewhere("");
        }
        return rows;
      })
      .catch((err) => {
        if (seq !== loadSeq.current) return [];
        setLeads([]);
        setElsewhere("");
        const message = apiErrorMessage(err, followup ? "Could not load follow-up leads" : "Could not load leads");
        setLoadError(message);
        toast.error(message);
        return [];
      });
  }, [status, searchQ, period.params, followup, outstandingOnly, executive]);

  useEffect(() => { load(); }, [load]);
  useEffect(() => { get("/masters").then(setMasters).catch(() => {}); }, []);
  useEffect(() => {
    const open = searchParams.get("open");
    if (!open) return undefined;
    setActive(open);
    const next = new URLSearchParams(searchParams);
    next.delete("open");
    setSearchParams(next, { replace: true });
    return undefined;
  }, [searchParams, setSearchParams]);
  useEffect(() => {
    if (followup) return undefined;
    const on = searchParams.get("outstanding") === "1";
    setOutstandingOnly(on);
    return undefined;
  }, [searchParams, followup]);
  useEffect(() => {
    setExecutive(searchParams.get("executive") || "");
  }, [searchParams]);

  const toggleOutstanding = () => {
    setOutstandingOnly((v) => {
      const nextVal = !v;
      const next = new URLSearchParams(searchParams);
      if (nextVal) next.set("outstanding", "1");
      else next.delete("outstanding");
      setSearchParams(next, { replace: true });
      return nextVal;
    });
  };

  const setExecutiveFilter = (name) => {
    const nextName = String(name || "").trim();
    setExecutive(nextName);
    const next = new URLSearchParams(searchParams);
    if (nextName) next.set("executive", nextName);
    else {
      next.delete("executive");
      next.delete("from");
    }
    setSearchParams(next, { replace: true });
  };

  const openLead = (r) => { setActive(r.leadId); };

  const startApproval = async (r) => {
    try {
      const row = await get(`/leads/${r.leadId}/approval-request`);
      setProceed(row);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not start approval"));
    }
  };

  const columns = [
    { key: "leadId", label: "Lead ID", mono: true, render: (r) => <span className="font-semibold text-cobalt">{r.leadId}</span> },
    { key: "customerName", label: "Customer", render: (r) => (
      <div>
        <div className="font-semibold text-ink">{r.customerName}</div>
        <CallLink mobile={r.mobile} compact />
      </div>
    )},
    { key: "vehicle", label: "Vehicle", render: (r) => {
      const n = Number(r.vehicleCount || (r.units || []).length || 1);
      if (n > 1) {
        return (
          <div className="text-sm" data-testid={`lead-units-${r.leadId}`}>
            <div className="font-medium">{n} units</div>
            <div className="text-xs text-ink-faint">
              {(r.units || []).map((u) => [u.model, u.variant].filter(Boolean).join(" ")).filter(Boolean).join(" · ")
                || `${r.interestedModel || "—"} ${r.variant || ""}`}
            </div>
          </div>
        );
      }
      // Prefer OEM-billed SKU when chassis is sold so Lead Register matches OEM Billing.
      const model = r.oemBilledModel || r.interestedModel || "—";
      const variant = r.oemBilledVariant || r.variant || "";
      return <div className="text-sm"><div>{model}</div><div className="text-xs text-ink-faint">{variant}</div></div>;
    } },
    { key: "executive", label: "Executive", render: (r) => (
      r.executive ? (
        <div>
          <div className="font-medium">{r.executive}</div>
          {isExecutive && r.assignmentPending && (
            <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">Awaiting approval</Badge>
          )}
        </div>
      ) : <span className="text-ink-faint">—</span>
    ) },
    { key: "currentStatus", label: "Status", render: (r) => (
      <div className="flex flex-wrap items-center gap-1">
        <Badge>{r.currentStatus}</Badge>
        {/* A lead that has walked away before is worth seeing before the next call —
            including one that has since come back and reads as "New" again. */}
        {Number(r.cancelCount || 0) > 0 && (
          <Badge tone="bg-rose-50 text-rose-700 ring-rose-600/20"
            title={`${r.lastCancelReason || "Cancelled"}${r.lastCancelDate ? ` · ${r.lastCancelDate}` : ""}`}>
            {Number(r.cancelCount) === 1 ? "Cancelled once" : `Cancelled ${r.cancelCount}×`}
          </Badge>
        )}
        {canManageShowroom && r.dealVerifyMismatch && (
          <Badge tone="bg-rose-50 text-rose-800 ring-rose-600/20" data-testid={`deal-verify-flag-${r.leadId}`}>
            Deal mismatch
          </Badge>
        )}
      </div>
    ) },
    ...(!followup && isShowroomAdmin ? [{
      key: "updateFlags",
      label: "Needs update",
      render: (r) => {
        const flags = r.updateFlags || [];
        if (!flags.length) {
          return <span className="text-[11px] text-emerald-700">Ready</span>;
        }
        return (
          <div className="max-w-[22rem] space-y-0.5" data-testid={`lead-gaps-${r.leadId}`}>
            {flags.map((f) => (
              <Badge key={f.code} tone="bg-amber-50 text-amber-900 ring-amber-600/20">
                {f.message}
              </Badge>
            ))}
          </div>
        );
      },
    }] : []),
    ...(!isField && !followup ? [
      { key: "customerPayable", label: "Payable", align: "right", mono: true, render: (r) => inr(r.customerPayable) },
      { key: "customerOutstanding", label: "Outstanding", align: "right", mono: true, render: (r) => <span className={r.customerOutstanding > 0 ? "text-red-600 font-semibold" : "text-emerald-600"}>{inr(r.customerOutstanding)}</span> },
      // Money held above Customer Payable, and what has already gone back.
      { key: "excessReceived", label: "Excess / Refund", align: "right", mono: true, render: (r) => {
        // Live deals: customer cash refunds only (API fills customerRefundedAmount
        // from Refund rows when the field is still missing post-deploy). Cancelled:
        // Refund + DO reverse via refundedAmount.
        const shownRefund = r.dealCancelled
          ? Number(r.refundedAmount || 0)
          : Number(r.customerRefundedAmount || 0);
        return (
          <div className="text-xs">
            <div className={r.excessReceived > 0 ? "text-amber-700 font-semibold" : "text-ink-faint"}>{inr(r.excessReceived || 0)}</div>
            {shownRefund > 0 && <div className="text-ink-faint">refunded {inr(shownRefund)}</div>}
          </div>
        );
      }},
    ] : []),
    { key: "go", label: "", align: "right", render: (r) => (
      isExecutive && r.assignmentPending
        ? (
          <Button data-testid={`proceed-${r.leadId}`} className="!py-1 !px-2.5 text-xs"
            onClick={(e) => { e.stopPropagation(); startApproval(r); }}>
            Proceed
          </Button>
        )
        : <ChevronRight size={16} className="text-ink-faint inline" />
    ) },
  ];

  const pendingN = isExecutive ? leads.filter((l) => l.assignmentPending).length : 0;
  const updateN = !followup && isShowroomAdmin ? leads.filter((l) => l.needsUpdate).length : 0;
  const shown = !followup && isShowroomAdmin && needsUpdateOnly ? leads.filter((l) => l.needsUpdate) : leads;

  return (
    <div>
      <PageHeader
        title={followup ? "Follow-up Lead Register" : (outstandingOnly ? "Lead Outstanding Register" : "Lead Register")}
        subtitle={followup
          ? `${shown.length} enquiries · Convert to booking (Owner / GM approve a discount) to land on Lead Register${pendingN ? ` · ${pendingN} to Proceed` : ""}${executive ? ` · ${executive}` : ""}`
          : outstandingOnly
            ? `${shown.length} leads with customer outstanding · click a row to open the file${executive ? ` · ${executive}` : ""}`
            : `${shown.length} booked files · ${shown.reduce((n, r) => n + (Number(r.vehicleCount || (r.units || []).length) || 1), 0)} vehicles${isField ? " · field view" : ""}${pendingN ? ` · ${pendingN} to Proceed` : ""}${updateN ? ` · ${updateN} need update` : ""}${executive ? ` · ${executive}` : ""}`}
        actions={<div className="flex gap-2">
          <ReportActions onRefresh={load} />
          {!isField && !isExecutive && (
            <Button variant="secondary" data-testid="import-leads-btn" onClick={() => setShowImport(true)}><Upload size={16} /> Import</Button>
          )}
          {!isField && (
            <Button data-testid="new-lead-btn" onClick={() => setShowNew(true)}><Plus size={16} /> {isExecutive ? "Request lead" : "New Lead"}</Button>
          )}
        </div>}
      />

      {(fromField || executive) && (
        <nav
          className="mb-3 flex flex-wrap items-center gap-1.5 text-xs text-ink-soft"
          data-testid="lead-register-exec-chain"
          aria-label="Register filter path"
        >
          {fromField ? (
            <Link to="/field" className="text-cobalt hover:underline font-medium" data-testid="back-to-field-dashboard">
              Field Dashboard
            </Link>
          ) : (
            <span className="font-medium text-ink">Lead Register</span>
          )}
          {executive ? (
            <>
              <ChevronRight size={12} className="text-ink-faint shrink-0" />
              <span className="font-semibold text-ink" data-testid="chain-executive-name">{executive}</span>
              <button
                type="button"
                data-testid="clear-executive-filter"
                onClick={() => setExecutiveFilter("")}
                className="ml-1 text-cobalt hover:underline"
              >
                Clear
              </button>
            </>
          ) : null}
        </nav>
      )}

      <PeriodBar month={period.month} year={period.year} onChange={period.onChange} />

      <div className="flex flex-col gap-2 mb-4 sm:flex-row sm:flex-wrap sm:items-center">
        <div className="flex gap-1 overflow-x-auto bg-white rounded-lg p-1 border border-line shadow-card scrollbar-thin -mx-1 px-1 sm:mx-0 sm:flex-wrap">
          {!followup && !isField && (
            <button
              data-testid="filter-outstanding"
              onClick={toggleOutstanding}
              className={`shrink-0 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${outstandingOnly ? "bg-red-600 text-white" : "text-red-700 hover:bg-red-50"}`}
            >
              Outstanding
            </button>
          )}
          {!followup && isShowroomAdmin && (
            <button
              data-testid="filter-needs-update"
              onClick={() => setNeedsUpdateOnly((v) => !v)}
              className={`shrink-0 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${needsUpdateOnly ? "bg-amber-600 text-white" : "text-amber-800 hover:bg-amber-50"}`}
            >
              Needs update{updateN ? ` (${updateN})` : ""}
            </button>
          )}
          {statusFilters.map((s) => (
            <button
              key={s}
              data-testid={`filter-${s}`}
              onClick={() => setStatus(s)}
              className={`shrink-0 px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${status === s ? "bg-cobalt text-white" : "text-ink-soft hover:bg-zinc-100"}`}
            >
              {s === "all" ? "All" : s}
            </button>
          ))}
        </div>
        {showExecFilter && (
          <Select
            data-testid="filter-executive"
            value={executive}
            onChange={(e) => setExecutiveFilter(e.target.value)}
            className="w-full sm:w-auto sm:min-w-[11rem] max-w-[16rem]"
          >
            <option value="">All executives</option>
            {execOptions.map((name) => (
              <option key={name} value={name}>{name}</option>
            ))}
            {executive && !execOptions.includes(executive) ? (
              <option value={executive}>{executive}</option>
            ) : null}
          </Select>
        )}
        <div className="w-full sm:flex-1 sm:min-w-[200px]">
          <Input data-testid="lead-search" type="search" enterKeyHint="search" placeholder="Search name / mobile / ID…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
      </div>

      <Table
        rowKey="leadId"
        onRowClick={(r) => openLead(r)}
        columns={columns}
        rows={shown}
        empty={loadError
          ? loadError
          : q.trim()
            ? (elsewhere || `Nothing matches “${q.trim()}”. Check the spelling or the last digits of the mobile, or pick another month.`)
            : (followup ? "No follow-up enquiries match this filter" : "No booked files match this filter")}
      />

      {active && (
        <LeadDrawer leadId={active} masters={masters} onClose={() => setActive(null)} onChanged={load} />
      )}
      {proceed && (
        <CompleteFormatDrawer
          row={proceed}
          onClose={() => setProceed(null)}
          onSaved={() => { setProceed(null); load(); }}
        />
      )}
      {showNew && (
        <NewLeadDrawer
          masters={masters}
          onClose={() => setShowNew(false)}
          onCreated={(id) => {
            setShowNew(false);
            load();
            if (!id) return;
            if (followup) setActive(id);
            else navigate(`/followup-leads?open=${encodeURIComponent(id)}`);
          }}
        />
      )}
      {showImport && (
        <LeadImport onClose={() => setShowImport(false)} onDone={() => { setShowImport(false); load(); }} />
      )}
    </div>
  );
}
