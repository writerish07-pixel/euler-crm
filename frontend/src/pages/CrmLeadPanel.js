import React, { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { get, put, post, apiErrorMessage } from "../lib/api";
import { inr, todayISO } from "../lib/format";
import { Drawer, Button, Field, Input, Select, Card } from "../components/ui";
import BookEnquiryDrawer from "./BookEnquiryDrawer";

const STATUSES = ["New", "Contacted", "Follow-up", "In Progress"];

export default function CrmLeadPanel({ leadId, onClose, onChanged }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [form, setForm] = useState(null);
  const [booking, setBooking] = useState(false);
  const [pay, setPay] = useState({ amount: "", paymentMode: "Cash", paymentReference: "", date: todayISO() });
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    setError("");
    return get(`/leads/${leadId}/360`, undefined, { timeout: 60000 })
      .then((d) => {
        setData(d);
        const lead = d.lead || {};
        setForm({
          customerName: lead.customerName || "",
          city: lead.city || "",
          village: lead.village || "",
          remarks: lead.remarks || "",
          interestedModel: lead.interestedModel || "",
          variant: lead.variant || "",
          budget: lead.budget || lead.cxDemand || "",
          customerType: lead.customerType || "Individual",
          gstin: lead.gstin || "",
          financeRequired: lead.financeRequired || "No",
          exchangeRequired: lead.exchangeRequired || "No",
          nextFollowupDate: String(lead.nextFollowupDate || lead.nextFollowup || "").slice(0, 10),
          currentStatus: lead.currentStatus || "New",
        });
      })
      .catch((e) => {
        const msg = apiErrorMessage(e, "Could not open this lead");
        setError(msg);
        toast.error(msg);
      });
  }, [leadId]);

  useEffect(() => { load(); }, [load]);

  const lead = data?.lead || {};
  const actions = data?.actions || {};
  const booked = Boolean(actions.isBooked);
  const owns = Boolean(actions.crmOwnsBooking);
  const canUpdate = !booked || owns;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const save = async () => {
    if (!form || !canUpdate) return;
    setBusy(true);
    try {
      await put(`/leads/${leadId}/crm-update`, {
        ...form,
        budget: form.budget === "" ? undefined : Number(form.budget),
      });
      toast.success("Lead updated from the conversation");
      await load();
      onChanged && onChanged();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not update this lead"));
    } finally {
      setBusy(false);
    }
  };

  const logNote = async () => {
    if (!note.trim()) return toast.error("Add what the conversation said");
    try {
      await post(`/leads/${leadId}/activities`, {
        activityType: "WhatsApp",
        discussion: note.trim(),
        date: todayISO(),
        executive: lead.executive || "",
      });
      toast.success("Note saved");
      setNote("");
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save the note"));
    }
  };

  const collect = async () => {
    const amount = Number(pay.amount);
    if (!(amount > 0)) return toast.error("Enter the amount received");
    try {
      await post(`/leads/${leadId}/payments`, {
        amount,
        paymentMode: pay.paymentMode,
        paymentReference: String(pay.paymentReference || "").trim(),
        date: pay.date,
      });
      toast.success("Payment recorded");
      setPay((p) => ({ ...p, amount: "", paymentReference: "" }));
      load();
      onChanged && onChanged();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not record the payment"));
    }
  };

  return (
    <Drawer open onClose={onClose} title={lead.customerName || "Lead"} subtitle={lead.leadId || leadId} width="max-w-2xl">
      {error && !data ? <p className="text-sm text-ink-soft">{error}</p> : null}
      {form && (
        <div className="space-y-4" data-testid="crm-lead-panel">
          <p className="text-sm text-ink-soft">
            Assigned to {lead.executive || "—"}.
            {lead.previousExecutive ? ` Previously ${lead.previousExecutive}.` : ""}
            {" "}A reply alone does not move the lead.
          </p>
          {!canUpdate && (
            <p className="text-sm text-ink-soft" data-testid="crm-other-booking">
              This booking stays with the executive who converted it. You can still reply on WhatsApp.
            </p>
          )}
          {canUpdate && (
            <Card className="p-4 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Customer"><Input data-testid="crm-name" value={form.customerName} onChange={set("customerName")} /></Field>
                {!booked && (
                  <Field label="Status">
                    <Select data-testid="crm-status" value={form.currentStatus} onChange={set("currentStatus")}>
                      {STATUSES.map((s) => <option key={s}>{s}</option>)}
                    </Select>
                  </Field>
                )}
                {!booked && <Field label="Model"><Input data-testid="crm-model" value={form.interestedModel} onChange={set("interestedModel")} /></Field>}
                {!booked && <Field label="Variant"><Input data-testid="crm-variant" value={form.variant} onChange={set("variant")} /></Field>}
                {!booked && <Field label="Cx demand"><Input data-testid="crm-budget" value={form.budget} onChange={set("budget")} /></Field>}
                {!booked && (
                  <Field label="Customer type">
                    <Select value={form.customerType} onChange={set("customerType")}>
                      <option>Individual</option>
                      <option>B2B</option>
                    </Select>
                  </Field>
                )}
                <Field label="Finance"><Select value={form.financeRequired} onChange={set("financeRequired")}><option>No</option><option>Yes</option></Select></Field>
                <Field label="Exchange"><Select value={form.exchangeRequired} onChange={set("exchangeRequired")}><option>No</option><option>Yes</option></Select></Field>
                <Field label="Next follow-up"><Input type="date" value={form.nextFollowupDate} onChange={set("nextFollowupDate")} /></Field>
                <Field label="City"><Input value={form.city} onChange={set("city")} /></Field>
              </div>
              <Field label="What the conversation said">
                <Input data-testid="crm-remarks" value={form.remarks} onChange={set("remarks")} />
              </Field>
              <div className="flex flex-wrap gap-2">
                <Button data-testid="crm-save-lead" onClick={save} disabled={busy}>Save update</Button>
                {!booked && actions.canBook && (
                  <Button variant="secondary" data-testid="crm-convert" onClick={() => setBooking(true)}>Convert to booking</Button>
                )}
              </div>
            </Card>
          )}
          {owns && (
            <Card className="p-4 space-y-2" data-testid="crm-booking-money">
              <div className="text-sm">Outstanding {inr(lead.customerOutstanding || 0)} · Excess {inr(lead.excessReceived || 0)}</div>
              {actions.canPayment && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 items-end">
                  <Field label="Amount"><Input data-testid="crm-pay-amount" value={pay.amount} onChange={(e) => setPay((p) => ({ ...p, amount: e.target.value }))} /></Field>
                  <Field label="Mode">
                    <Select value={pay.paymentMode} onChange={(e) => setPay((p) => ({ ...p, paymentMode: e.target.value }))}>
                      <option>Cash</option>
                      <option>UPI</option>
                      <option>Cheque</option>
                      <option>NEFT</option>
                    </Select>
                  </Field>
                  <Field label="Reference"><Input value={pay.paymentReference} onChange={(e) => setPay((p) => ({ ...p, paymentReference: e.target.value }))} /></Field>
                  <Field label="Date"><Input type="date" value={pay.date} onChange={(e) => setPay((p) => ({ ...p, date: e.target.value }))} /></Field>
                  <Button data-testid="crm-pay" onClick={collect}>Record payment</Button>
                </div>
              )}
            </Card>
          )}
          {canUpdate && (
            <Card className="p-4 space-y-2">
              <Field label="Activity note">
                <Input data-testid="crm-note" value={note} onChange={(e) => setNote(e.target.value)} />
              </Field>
              <Button variant="secondary" data-testid="crm-log-note" onClick={logNote}>Save note</Button>
            </Card>
          )}
        </div>
      )}
      {booking && (
        <BookEnquiryDrawer
          lead={lead}
          onClose={() => setBooking(false)}
          onDone={() => { setBooking(false); load(); onChanged && onChanged(); }}
        />
      )}
    </Drawer>
  );
}
