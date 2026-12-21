import React, { useCallback, useEffect, useState } from "react";
import { Coins } from "lucide-react";
import { toast } from "sonner";
import { get } from "../lib/api";
import { inr } from "../lib/format";
import { PageHeader, Table, Badge, StatCard } from "../components/ui";
import PeriodBar from "../components/PeriodBar";
import ReportActions from "../components/ReportActions";
import { usePeriodState } from "../lib/period";

export default function DealerEarnings() {
  const [data, setData] = useState({ rows: [], total: 0 });
  const [loadError, setLoadError] = useState("");
  const period = usePeriodState();
  const load = useCallback(() => get("/dealer-earnings", period.params).then((payload) => {
    setLoadError("");
    setData(payload || { rows: [], total: 0 });
  }).catch(() => {
    setLoadError("Dealer earnings did not load. Refresh to try again.");
    toast.error("Could not load dealer earnings");
  }), [period.params]);
  useEffect(() => { load(); }, [load]);
  const { rows, total } = data;
  const margin = rows.reduce((s, r) => s + Number(r.dealerMarginNetExGst || 0), 0);
  const scheme = rows.reduce((s, r) => s + Number(r.dealerSchemeRetained || 0), 0);
  const oemExtra = rows.reduce((s, r) => s + Number(r.oemExtraSupportRetained || 0), 0);
  const buyAdv = rows.reduce((s, r) => s + Number(r.oemBuyAdvantage || 0), 0);
  const funded = rows.reduce((s, r) => s + Number(r.dealerFundedBenefit || 0), 0);
  const writeOff = rows.reduce((s, r) => s + Number(r.oemUnpayableWriteOff || 0), 0);

  return (
    <div>
      <PageHeader title="Dealer Earnings" subtitle="Owner-only margin & retained-benefit analytics"
        actions={<ReportActions onRefresh={load} showRebuild />} />
      <PeriodBar month={period.month} year={period.year} onChange={period.onChange} />
      {loadError ? <p className="text-sm text-rose-700 mb-3" data-testid="dealer-earnings-error">{loadError}</p> : null}
      <div className="grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-7 gap-4 mb-6">
        <StatCard label="Total Dealer Earnings" value={inr(total)} icon={Coins} tone="text-amber-600" />
        <StatCard label="Dealer Margin (Net)" value={inr(margin)} tone="text-cobalt" />
        <StatCard label="Scheme Retained" value={inr(scheme)} tone="text-emerald-600" />
        <StatCard label="OEM Extra Retained" value={inr(oemExtra)} tone="text-amber-700" />
        <StatCard label="OEM buy advantage" value={inr(buyAdv)} tone="text-amber-800" />
        <StatCard label="Dealer-Funded Benefit" value={funded ? `−${inr(funded)}` : inr(0)} tone="text-rose-600" />
        <StatCard label="Unpayable / Dropped" value={writeOff ? `−${inr(writeOff)}` : inr(0)} tone="text-rose-600" />
      </div>
      <Table
        rowKey="leadId"
        columns={[
          { key: "customerName", label: "Customer", render: (r) => <span className="font-semibold">{r.customerName}</span> },
          { key: "model", label: "Vehicle", render: (r) => <div className="text-sm">{r.model}<div className="text-xs text-ink-faint">{r.variant}</div></div> },
          { key: "executive", label: "Executive" },
          { key: "chassisPriceBasis", label: "Cost", render: (r) => (
            r.chassisPriceBasis
              ? <Badge>{String(r.chassisPriceBasis).toUpperCase()} · {inr(r.chassisCostEx)}</Badge>
              : "—"
          ) },
          { key: "dealerMarginNetExGst", label: "Margin (Net)", align: "right", mono: true, render: (r) => inr(r.dealerMarginNetExGst) },
          { key: "dealerSchemeRetained", label: "Scheme Retained", align: "right", mono: true, render: (r) => inr(r.dealerSchemeRetained) },
          { key: "oemExtraSupportRetained", label: "OEM Extra Retained", align: "right", mono: true,
            render: (r) => <span className="text-amber-700">{inr(r.oemExtraSupportRetained)}</span> },
          { key: "oemBuyAdvantage", label: "Buy advantage", align: "right", mono: true,
            render: (r) => <span className="text-amber-800">{inr(r.oemBuyAdvantage)}</span> },
          { key: "dealerInsuranceIncome", label: "Insurance Inc.", align: "right", mono: true, render: (r) => inr(r.dealerInsuranceIncome) },
          { key: "dealerFundedBenefit", label: "Dealer-Funded Benefit", align: "right", mono: true,
            render: (r) => {
              const v = Number(r.dealerFundedBenefit || 0);
              return <span className={v ? "text-rose-600" : ""}>{v ? `−${inr(v)}` : inr(0)}</span>;
            } },
          { key: "oemUnpayableWriteOff", label: "Unpayable / Dropped", align: "right", mono: true,
            render: (r) => {
              const v = Number(r.oemUnpayableWriteOff || 0);
              return <span className={v ? "text-rose-600" : ""}>{v ? `−${inr(v)}` : inr(0)}</span>;
            } },
          { key: "currentStage", label: "Stage", render: (r) => <Badge>{r.currentStage}</Badge> },
          { key: "totalDealerEarnings", label: "Total Earnings", align: "right", mono: true,
            render: (r) => <span className="font-bold text-amber-600">{inr(r.totalDealerEarnings)}</span> },
        ]}
        rows={rows}
      />
      <p className="text-xs text-ink-faint mt-3">
        Total Earnings = Margin + Scheme Retained + OEM Extra Retained + OEM buy advantage (list − locked chassis cost)
        + insurance expected + extras − Dealer-Funded Benefit − unpayable / dropped OEM claims.
        Cx Demand and deals are not changed by the cost lock.
      </p>
    </div>
  );
}
