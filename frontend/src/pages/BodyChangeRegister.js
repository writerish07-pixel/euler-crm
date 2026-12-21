import React, { useCallback, useEffect, useState } from "react";
import { get, apiErrorMessage } from "../lib/api";
import { inr, fmtDate } from "../lib/format";
import { PageHeader, Table, StatCard } from "../components/ui";
import { LeadLink, useLeadDrawer } from "../components/LeadLink";
import PeriodBar from "../components/PeriodBar";
import ReportActions from "../components/ReportActions";
import { usePeriodState } from "../lib/period";

export default function BodyChangeRegister() {
  const [rows, setRows] = useState([]);
  const [loadError, setLoadError] = useState("");
  const period = usePeriodState();
  const load = useCallback(() => {
    setLoadError("");
    return get("/body-change-register", period.params)
      .then((payload) => {
        const list = payload && Array.isArray(payload.rows) ? payload.rows : [];
        setRows(list);
      })
      .catch((e) => {
        setRows([]);
        setLoadError(apiErrorMessage(e, "Body change register did not load. Refresh to try again."));
      });
  }, [period.params]);
  const { openLead, drawer } = useLeadDrawer(load);
  useEffect(() => { load(); }, [load]);

  return (
    <div data-testid="body-change-register">
      <PageHeader
        title="Body Change Register"
        subtitle="Chassis billed to the customer on a different body than the company billed the dealer"
        actions={<ReportActions onRefresh={load} />}
      />
      <PeriodBar month={period.month} year={period.year} onChange={period.onChange} />
      {loadError ? (
        <div className="mb-4 text-sm text-rose-700" data-testid="body-change-load-error">{loadError}</div>
      ) : null}
      <div className="grid grid-cols-2 lg:grid-cols-3 gap-4 mb-6">
        <StatCard label="Chassis" value={rows.length} />
      </div>
      <Table
        rowKey="chassis"
        empty="No chassis were billed to the customer on a different body than the company bill"
        columns={[
          { key: "customerName", label: "Customer", render: (r) => (
            r.leadId
              ? <LeadLink leadId={r.leadId} onOpen={openLead} subtitle={r.customerName} />
              : <span className="font-semibold">{r.customerName || "—"}</span>
          ) },
          { key: "chassis", label: "Chassis", mono: true },
          { key: "invoiceNumber", label: "Invoice", mono: true },
          { key: "soldDate", label: "Billed", render: (r) => fmtDate(r.soldDate) },
          { key: "companyVariant", label: "Company bill", render: (r) => (
            <div>
              <div>{r.companyVariant || "—"}</div>
              <div className="text-xs text-ink-faint">{r.companyBodyType || "—"}</div>
            </div>
          ) },
          { key: "customerVariant", label: "Customer bill", render: (r) => (
            <div>
              <div className="font-semibold">{r.customerVariant || "—"}</div>
              <div className="text-xs text-ink-faint">{r.customerBodyType || "—"}</div>
            </div>
          ) },
          { key: "bodyChange", label: "Change", render: (r) => (
            <span className="font-semibold" data-testid={`body-change-${r.chassis}`}>{r.bodyChange || "—"}</span>
          ) },
          { key: "invoiceAmount", label: "Invoice amount", align: "right", mono: true,
            render: (r) => inr(r.invoiceAmount) },
          { key: "crmVariant", label: "CRM file", render: (r) => r.crmVariant || "—" },
        ]}
        rows={rows}
      />
      {drawer}
    </div>
  );
}
