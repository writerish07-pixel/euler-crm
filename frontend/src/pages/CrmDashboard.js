import React, { useCallback, useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { MessageCircle, IndianRupee } from "lucide-react";
import { toast } from "sonner";
import { get } from "../lib/api";
import { compactInr, fmtDate } from "../lib/format";
import { PageHeader, StatCard, Card, Table, Button, Badge } from "../components/ui";
import CrmLeadPanel from "./CrmLeadPanel";

export default function CrmDashboard() {
  const [d, setD] = useState(null);
  const [err, setErr] = useState("");
  const [leadId, setLeadId] = useState(null);

  const load = useCallback(() => {
    setErr("");
    return get("/crm/dashboard").then(setD).catch(() => {
      setErr("Could not load the CRM desk");
      toast.error("Could not load the CRM desk");
    });
  }, []);
  useEffect(() => { load(); }, [load]);

  const bookings = d?.bookings || [];
  const waiting = d?.waiting || [];

  return (
    <div data-testid="crm-dashboard">
      <PageHeader
        title="CRM desk"
        subtitle="Every WhatsApp reply, and the bookings this login converted"
        actions={<Link to="/whatsapp"><Button>Open WhatsApp</Button></Link>}
      />
      {err ? <p className="text-sm text-ink-soft mb-3">{err}</p> : null}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mb-5">
        <StatCard label="Needs reply" value={d?.needsReply ?? "—"} icon={MessageCircle} />
        <StatCard label="Unread" value={d?.unread ?? "—"} icon={MessageCircle} />
        <StatCard label="My bookings" value={d?.bookingCount ?? "—"} />
        <StatCard label="Excess on my bookings" value={d ? compactInr(d.excessReceived) : "—"} icon={IndianRupee} />
      </div>
      <Card className="p-4 mb-5">
        <div className="font-heading font-bold text-ink mb-3">Waiting on a reply</div>
        <Table
          rowKey="leadId"
          empty="No conversation is waiting on a reply"
          rows={waiting}
          onRowClick={(r) => setLeadId(r.leadId)}
          columns={[
            { key: "customerName", label: "Customer" },
            { key: "leadId", label: "Lead" },
            { key: "executive", label: "Executive" },
            { key: "lastMessageText", label: "Last message", render: (r) => r.lastMessageText || "—" },
          ]}
        />
      </Card>
      <Card className="p-4">
        <div className="font-heading font-bold text-ink mb-3">Bookings this login converted</div>
        <Table
          rowKey="leadId"
          empty="No booking converted by this CRM login yet"
          rows={bookings}
          onRowClick={(r) => setLeadId(r.leadId)}
          columns={[
            { key: "customerName", label: "Customer" },
            { key: "leadId", label: "Lead" },
            { key: "bookingDate", label: "Booked", render: (r) => fmtDate(r.bookingDate) },
            { key: "previousExecutive", label: "Was with", render: (r) => r.previousExecutive || "—" },
            { key: "customerOutstanding", label: "Outstanding", render: (r) => compactInr(r.customerOutstanding) },
            { key: "excessReceived", label: "Excess", render: (r) => (
              Number(r.excessReceived) > 0
                ? <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20">{compactInr(r.excessReceived)}</Badge>
                : "—"
            ) },
          ]}
        />
      </Card>
      {leadId && (
        <CrmLeadPanel leadId={leadId} onClose={() => setLeadId(null)} onChanged={load} />
      )}
    </div>
  );
}
