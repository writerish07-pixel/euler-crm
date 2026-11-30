import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  Users, ClipboardCheck, Truck, TrendingUp, AlertCircle, Landmark,
  ReceiptText, Percent, Map, Warehouse, CalendarDays,
} from "lucide-react";
import { loadBoard } from "../lib/loadBoard";
import { compactInr, num, ytdCount, fmtTime } from "../lib/format";
import { Card, PageHeader, StatCard, Table, Button } from "../components/ui";
import ReportActions from "../components/ReportActions";
import YardStockCard from "../components/YardStockCard";
import PeriodBar from "../components/PeriodBar";
import ExecutiveScoreboard, {
  useMonthlyScoreboard, executiveLeadRegisterPath,
} from "../components/ExecutiveScoreboard";
import { thisMonth, thisYear } from "../lib/period";

/** Shared home for company ASM and RM — retail + pipeline hygiene. */
export default function FieldDashboard() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState("");
  const [month, setMonth] = useState(thisMonth());
  const [year, setYear] = useState(thisYear());
  const board = useMonthlyScoreboard(month, year);
  const load = useCallback(() => {
    setErr("");
    return loadBoard("/field/dashboard", setD, setErr, "Could not load field dashboard");
  }, []);
  useEffect(() => { load(); }, [load]);

  if (!d) {
    return (
      <div data-testid="field-dashboard">
        <PageHeader title="Field Dashboard" subtitle="ASM / RM · company retail"
          actions={<ReportActions onRefresh={load} />} />
        <div className={`text-sm ${err ? "text-red-700" : "text-ink-faint"}`}>
          {err || "Loading field dashboard…"}
        </div>
      </div>
    );
  }
  const k = d.kpis || {};

  return (
    <div data-testid="field-dashboard">
      <PageHeader
        title="Field Dashboard"
        subtitle={`ASM / RM · company retail · MTD + YTD · updated ${d.lastUpdated ? fmtTime(d.lastUpdated) : "—"}`}
        actions={<ReportActions onRefresh={load} />}
      />

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4" data-testid="field-period-kpis">
        <StatCard label="Leads (MTD)" value={num(k.leadsMtd)} sub={ytdCount(k.leadsYtd)} icon={Users} />
        <StatCard label="Bookings (MTD)" value={num(k.bookingsMtd)} sub={`${ytdCount(k.bookingsYtd)} · ${k.activeBookings || 0} active`} icon={ClipboardCheck} tone="text-emerald-600" />
        <StatCard label="Deliveries (MTD)" value={num(k.deliveriesMtd)} sub={`${ytdCount(k.deliveriesYtd)} · ${k.pendingDeliveries || 0} pending`} icon={Truck} tone="text-cobalt" />
        <StatCard label="Lead → Book" value={`${k.leadToBookPct || 0}%`}
          sub={`YTD ${k.leadToBookPctYtd || 0}% · Book → Del ${k.bookToDeliverPct || 0}%`} icon={TrendingUp} tone="text-violet-600" />
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mt-4">
        <StatCard label="Follow-ups overdue" value={num(k.followupOverdue)} sub={`${k.followupDue || 0} due today`} icon={AlertCircle} tone="text-red-600" />
        <StatCard label="Finance overdue" value={num(k.financeOverdueCount)}
          sub={compactInr(k.financeOverdueAmount)} icon={Landmark} tone="text-violet-600" />
        <StatCard label="Scheme use rate" value={`${k.schemeUseRate || 0}%`} icon={Percent} tone="text-amber-600" />
        <StatCard label="OEM claims open" value={compactInr(k.oemClaimsOpen)}
          sub={`${k.oemClaimsOpenCount || 0} lines · ${k.lostCount || 0} lost`} icon={ReceiptText} tone="text-amber-700" />
      </div>

      <div className="flex flex-wrap gap-2 mt-5">
        <Link to="/monthly"><Button variant="secondary" data-testid="field-go-monthly"><CalendarDays size={14} /> Monthly Register</Button></Link>
        <Link to="/followup-leads"><Button variant="secondary" data-testid="field-go-followup"><ClipboardCheck size={14} /> Follow-up register</Button></Link>
        <Link to="/leads"><Button variant="secondary" data-testid="field-go-leads"><Users size={14} /> Lead Register</Button></Link>
        <Link to="/bookings"><Button variant="secondary" data-testid="field-go-bookings"><ClipboardCheck size={14} /> Bookings</Button></Link>
        <Link to="/deliveries"><Button variant="secondary" data-testid="field-go-deliveries"><Truck size={14} /> Deliveries</Button></Link>
        <Link to="/finance"><Button variant="secondary" data-testid="field-go-finance"><Landmark size={14} /> Finance Register</Button></Link>
        <Link to="/inventory"><Button variant="secondary" data-testid="field-go-inventory"><Warehouse size={14} /> Inventory</Button></Link>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 mt-6">
        <Card className="p-5">
          <div className="flex items-center gap-2 mb-3">
            <Map size={16} className="text-ink-faint" />
            <h3 className="font-heading font-bold text-ink">Pipeline funnel</h3>
          </div>
          <div className="space-y-2">
            {(d.funnel || []).map((f) => (
              <div key={f.status} className="flex items-center justify-between text-sm">
                <span className="text-ink-soft">{f.status}</span>
                <span className="font-mono font-semibold tabular">{f.count}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card className="p-5">
          <h3 className="font-heading font-bold text-ink mb-3">Lead source mix (MTD)</h3>
          <Table
            rowKey="source"
            empty="No leads yet"
            columns={[
              { key: "source", label: "Source", render: (r) => <span className="font-semibold">{r.source}</span> },
              { key: "count", label: "Count", align: "right" },
            ]}
            rows={d.sourceMix || []}
          />
        </Card>

        <Card className="p-5">
          <h3 className="font-heading font-bold text-ink mb-3">Model mix (MTD)</h3>
          <Table
            rowKey="model"
            empty="No models yet"
            columns={[
              { key: "model", label: "Model", render: (r) => <span className="font-semibold">{r.model}</span> },
              { key: "leads", label: "L", align: "right" },
              { key: "bookings", label: "B", align: "right" },
              { key: "deliveries", label: "D", align: "right" },
            ]}
            rows={d.modelMix || []}
          />
        </Card>
      </div>

      <ExecutiveScoreboard
        rows={board}
        subtitle={`${month || year || "All"} · Click an executive to open Lead Register for that person · Book % = bookings÷leads · Del % = deliveries÷bookings. Follow-up overdue and pending delivery are live.`}
        hygieneByExec={Object.fromEntries((d.executiveScoreboard || []).map((r) => [r.executive, r]))}
        executiveHref={(r) => executiveLeadRegisterPath(r.executive, {
          month, year, from: "field",
        })}
      >
        <PeriodBar month={month} year={year} onChange={({ month: m, year: y }) => { setMonth(m || ""); setYear(y || ""); }} />
      </ExecutiveScoreboard>

      <div className="mt-6">
        <YardStockCard />
      </div>
    </div>
  );
}
