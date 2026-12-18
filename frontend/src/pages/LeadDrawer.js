import React, { useEffect, useState, useCallback } from "react";
import { toast } from "sonner";
import { ArrowRightLeft, Wallet, XCircle, Pencil, Trash2, Printer, FileText, Ban, RotateCcw, AlertTriangle, ExternalLink, Plus } from "lucide-react";
import { Link } from "react-router-dom";
import { get, post, put, patch, del, apiErrorMessage, apiErrorDetail, downloadFile } from "../lib/api";
import { inr, fmtDate, todayISO, amountLabel } from "../lib/format";
import { oemMatchOf, oemClaimsHref, claimsHref } from "../lib/claimMatch";
import { Drawer, Modal, Tabs, Badge, Button, Field, Input, Select, Card, MobileClashDialog } from "../components/ui";
import { useAuth } from "../context/AuthContext";
import LeadWhatsApp from "./LeadWhatsApp";
import { LeadDocsStrip, RefundChequePick, kycKinds, extraSupportReady, B2bGstinField, PrintDealSheetButton } from "../components/LeadDocuments";
import TallyPackCheck from "../components/TallyPackCheck";
import TallyUnitBooks, { TallyPackInvoiceSections } from "../components/TallyUnitBooks";
import CallLink from "../components/CallLink";
import CompleteFormatDrawer from "../components/CompleteFormatDrawer";
import NewLeadDrawer from "./NewLeadDrawer";
import BookEnquiryDrawer from "./BookEnquiryDrawer";
import { DealVerifyCard } from "./DealVerify";
import SchemeCircularPic from "../components/SchemeCircularPic";

const CHARGE_FIELDS = [
  ["exShowroom", "Ex-Showroom"], ["rto", "RTO"], ["insuranceAmount", "Insurance"],
  ["accessoriesAmount", "Accessories"], ["handlingCharges", "Handling"], ["trc", "TRC"],
  ["fastag", "Fastag"], ["extendedWarranty", "Ext. Warranty"], ["rsaAmc", "RSA / AMC"], ["otherCharges", "Other"],
];
const SCHEME_FIELDS = [
  ["consumerDiscount", "Consumer Discount"], ["exchangeBonus", "Exchange Bonus"],
  ["loyaltyBonus", "Loyalty Bonus"], ["referralBonus", "Referral Bonus"],
  ["dsaDiscount", "DSA Bonus"], ["additionalDiscount", "Additional (Dealer)"],
];

function packUnitList(lead) {
  const units = Array.isArray(lead?.units) ? lead.units : [];
  if (lead?.sameOrderMultiUnit || units.length > 1) {
    return units.length
      ? units
      : [{ sno: 1, model: lead.interestedModel, variant: lead.variant }];
  }
  return null;
}

function unitIsDelivered(u) {
  const st = String(u?.deliveryStatus || "").toLowerCase();
  if (st === "delivered") return true;
  return ["yes", "y", "true", "1", "done"].includes(String(u?.delivered || "").toLowerCase());
}

function parseJsonMap(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try { return JSON.parse(raw) || {}; } catch { return {}; }
}

/** Scheme rupees that actually reduce the price. A copied pool does not. */
function selectedSchemeOffers(src) {
  const keys = ["consumerDiscount", "exchangeBonus", "loyaltyBonus", "referralBonus", "dsaDiscount"];
  const used = parseJsonMap(src && src.schemeComponentsUsed);
  const breakup = parseJsonMap(src && src.benefitPassedBreakup);
  const chosen = !!(src && (src.schemeAllocationExplicit
    || Object.keys(used).length
    || Object.keys(breakup).length));
  const out = {};
  keys.forEach((k) => {
    if (!chosen) { out[k] = 0; return; }
    if (Object.prototype.hasOwnProperty.call(used, k) && !used[k]) { out[k] = 0; return; }
    if (Object.prototype.hasOwnProperty.call(breakup, k)) { out[k] = Number(breakup[k]) || 0; return; }
    out[k] = (src.benefitMode === "Full Benefit" && src.schemeAllocationV2) ? (Number(src[k]) || 0) : 0;
  });
  return out;
}

function unitBilledDate(u, lead) {
  const billed = String((u && u.soldDate) || "").slice(0, 10);
  if (billed.length === 10) return billed;
  const d = String((u && u.schemeAsOf) || (lead && (lead.schemeAsOf || lead.bookingDate)) || "").slice(0, 10);
  return d.length === 10 ? d : "";
}

export function unitSource(lead, unit, index) {
  const u = unit || {};
  const pack = !!(lead?.sameOrderMultiUnit || (Array.isArray(lead?.units) && lead.units.length > 1));
  const base = {
    ...lead,
    ...u,
    interestedModel: u.model || u.interestedModel || lead.interestedModel,
    variant: u.variant || lead.variant,
  };
  if (pack) {
    // Pack payable / Cx Demand / GVC live on the lead. Unit 1 must keep its own price.
    if (!Object.prototype.hasOwnProperty.call(u, "customerPayable")) base.customerPayable = 0;
    else base.customerPayable = u.customerPayable;
    if (!Object.prototype.hasOwnProperty.call(u, "cxDemand")) {
      delete base.cxDemand;
      if (!Object.prototype.hasOwnProperty.call(u, "budget")) delete base.budget;
    } else {
      base.cxDemand = u.cxDemand;
    }
    if (!Object.prototype.hasOwnProperty.call(u, "grossVehicleCost")) delete base.grossVehicleCost;
    if (!Object.prototype.hasOwnProperty.call(u, "useDealPrice")) delete base.useDealPrice;
  }
  if (!index && !pack) return base;
  if (!index) return base;
  return {
    ...base,
    consumerDiscount: u.consumerDiscount || 0,
    exchangeBonus: u.exchangeBonus || 0,
    loyaltyBonus: u.loyaltyBonus || 0,
    referralBonus: u.referralBonus || 0,
    dsaDiscount: u.dsaDiscount || 0,
    additionalDiscount: u.additionalDiscount || 0,
    oemExtraSupportReceived: u.oemExtraSupportReceived || 0,
    oemExtraSupportPassed: u.oemExtraSupportPassed || 0,
    benefitPassedBreakup: u.benefitPassedBreakup,
    schemeComponentsUsed: u.schemeComponentsUsed,
    schemeAsOf: u.schemeAsOf || u.soldDate || lead.schemeAsOf,
    soldDate: u.soldDate || "",
    tcsApplicable: u.tcsApplicable || "No",
    finalExchangeValue: u.finalExchangeValue || 0,
    insuranceArrangedBy: u.insuranceArrangedBy === "self" ? "self" : "dealer",
    priceStructureSaved: !!u.priceStructureSaved,
  };
}

function PackUnitPicker({ lead, value, onChange, onOpenPrice, onOpenScheme }) {
  const units = packUnitList(lead);
  if (!units) return null;
  return (
    <div className="mb-4 rounded-xl ring-1 ring-inset ring-cobalt/20 bg-cobalt-tint/30 p-3" data-testid="pack-unit-picker">
      <div className="text-xs font-semibold text-ink mb-2">
        Select a unit — then open Price Structure or Scheme for that vehicle
      </div>
      <div className="flex flex-wrap gap-2">
        {units.map((u, i) => {
          const sno = u.sno || i + 1;
          const priced = !!(u.priceStructureSaved || (i === 0 && lead.priceStructureSaved));
          const schemed = !!(u.schemeAllocationExplicit || (u.benefitPassedBreakup && String(u.benefitPassedBreakup) !== "{}")
            || (i === 0 && (lead.schemeAllocationExplicit || lead.benefitPassedBreakup)));
          return (
            <button
              type="button"
              key={sno}
              data-testid={`pack-unit-${sno}`}
              onClick={() => onChange(sno)}
              className={`rounded-full px-3 py-1 text-xs font-medium ring-1 ring-inset ${
                value === sno
                  ? "bg-cobalt text-white ring-cobalt"
                  : "bg-white text-ink ring-line hover:bg-zinc-50"
              }`}
            >
              Unit {sno}{(u.model || lead.interestedModel) ? ` · ${u.model || lead.interestedModel}` : ""}{(u.variant || lead.variant) ? ` ${u.variant || lead.variant}` : ""}
              {unitBodyNote(u) ? ` · ${unitBodyNote(u)}` : ""}
              {u.customerPayable ? ` · ${inr(u.customerPayable)}` : ""}
              {u.soldDate ? ` · billed ${fmtDate(u.soldDate)}` : ""}
              {(u.deliveryDate || u.soldDate) ? ` · delivered ${fmtDate(u.deliveryDate || u.soldDate)}` : ""}
              {priced && schemed ? " ✓" : ""}
            </button>
          );
        })}
      </div>
      <div className="flex flex-wrap gap-2 mt-3">
        <Button variant="secondary" className="!py-1 !px-2.5 text-xs" data-testid="open-unit-price-btn"
          onClick={() => onOpenPrice && onOpenPrice(value)}>
          Price Structure · Unit {value}
        </Button>
        <Button variant="secondary" className="!py-1 !px-2.5 text-xs" data-testid="open-unit-scheme-btn"
          onClick={() => onOpenScheme && onOpenScheme(value)}>
          Scheme · Unit {value}
        </Button>
      </div>
      <p className="text-xs text-ink-soft mt-2">
        Every unit has its own Price, Scheme, Deal sheet, Insurance, RTO and payments. Only KYC is shared. Club a receipt across ticked units or post a separate one.
      </p>
    </div>
  );
}

function PackDeliveryDateGroup({ lead, units, canEdit, onSaved }) {
  if (!units || units.length < 2) return null;
  return (
    <div className="rounded-md border border-line bg-zinc-50/70 px-2 py-1.5 mb-2" data-testid="pack-delivery-date-group">
      <div className="text-[10px] uppercase tracking-wide text-ink-faint mb-1">Delivery date · each unit</div>
      {units.map((u, i) => {
        const sno = u.sno || i + 1;
        return (
          <div key={sno} className="flex flex-wrap items-center justify-between gap-2 py-1">
            <span className="text-sm text-ink-soft">
              Unit {sno}{(u.model || lead.interestedModel) ? ` · ${u.model || lead.interestedModel}` : ""}
            </span>
            <UnitDeliveryDateField
              leadId={lead.leadId}
              sno={sno}
              value={u.deliveryDate || ""}
              canEdit={!!canEdit}
              onSaved={onSaved}
            />
          </div>
        );
      })}
    </div>
  );
}

function PackAdditionalGroup({ lead, units, onSaved }) {
  if (!units || !units.length) return null;
  const packAddl = units.reduce((s, u) => s + Number(u.additionalDiscount || 0), 0);
  return (
    <div className="rounded-md border border-line bg-zinc-50/70 px-2 py-1.5 mb-1" data-testid="pack-additional-discount-group">
      <div className="text-[10px] uppercase tracking-wide text-ink-faint mb-1">Additional (Dealer) · each unit</div>
      {units.map((u, i) => {
        const sno = u.sno || i + 1;
        const amt = Number(u.additionalDiscount || 0);
        return (
          <OwnerKV
            key={`addl-${sno}`}
            label={`Unit ${sno} Additional`}
            field="additionalDiscount"
            unitSno={sno}
            value={amt}
            display={inr(amt)}
            numeric
            leadId={lead.leadId}
            onSaved={onSaved}
          />
        );
      })}
      <div className="flex items-center justify-between pt-1 text-sm">
        <span className="text-ink-soft">Pack Additional</span>
        <span className="font-mono font-semibold">{inr(packAddl)}</span>
      </div>
    </div>
  );
}

function UnitsTab({ lead, units, activeUnit, onOpenPrice, onOpenScheme, onSaved, canEditBilledDate, canEditUnitVehicle }) {
  return (
    <div className="space-y-3" data-testid="pack-units-tab">
      <p className="text-sm text-ink-soft">
        This order has {units.length} units. Open Price Structure and Scheme on each vehicle.
        Payable {inr(lead.customerPayable)} · Outstanding {inr(lead.customerOutstanding)}.
      </p>
      <div className="rounded-md border border-line bg-zinc-50/70 px-3 py-2" data-testid="pack-cx-demand-group">
        <div className="text-[10px] uppercase tracking-wide text-ink-faint mb-1">Cx Demand · each unit</div>
        {units.map((u, i) => {
          const sno = u.sno || i + 1;
          const amt = Number(u.cxDemand || u.customerPayable || 0);
          return (
            <OwnerKV
              key={sno}
              label={`Unit ${sno} Cx Demand`}
              field="cxDemand"
              unitSno={sno}
              value={amt}
              display={inr(amt)}
              numeric
              leadId={lead.leadId}
              onSaved={onSaved}
            />
          );
        })}
        <div className="flex items-center justify-between pt-1 text-sm">
          <span className="text-ink-soft">Pack Cx Demand</span>
          <span className="font-mono font-semibold">{inr(lead.cxDemand || lead.budget || lead.customerPayable)}</span>
        </div>
      </div>
      <PackAdditionalGroup lead={lead} units={units} onSaved={onSaved} />
      <PackDeliveryDateGroup
        lead={lead}
        units={units}
        canEdit={!!canEditBilledDate}
        onSaved={onSaved}
      />
      {units.map((u, i) => {
        const sno = u.sno || i + 1;
        return (
          <Card key={sno} className={`p-4 ${activeUnit === sno ? "ring-1 ring-cobalt" : ""}`} data-testid={`units-tab-row-${sno}`}>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="text-sm font-semibold text-ink flex flex-wrap items-center gap-1">
                  <span>Unit {sno}</span>
                  <UnitVehicleEdit
                    leadId={lead.leadId}
                    sno={sno}
                    model={u.model || lead.interestedModel || ""}
                    variant={u.variant || (sno === 1 ? lead.variant : "") || ""}
                    canEdit={typeof canEditUnitVehicle === "function" ? canEditUnitVehicle(u, sno) : !!canEditUnitVehicle}
                    onSaved={onSaved}
                  />
                </div>
                {Number(u.exShowroom) > 0 && (
                  <div className="text-xs text-ink-soft mt-1" data-testid={`units-tab-ex-${sno}`}>
                    Ex-Showroom {inr(u.exShowroom)}
                  </div>
                )}
                <div className="font-mono font-bold text-cobalt mt-0.5" data-testid={`units-tab-payable-${sno}`}>
                  Cx / Payable {inr(u.cxDemand || u.customerPayable)}
                </div>
                <div className="mt-1 flex flex-wrap gap-2">
                  <UnitBilledDateField
                    leadId={lead.leadId}
                    sno={sno}
                    value={u.soldDate || ""}
                    canEdit={!!canEditBilledDate}
                    onSaved={onSaved}
                  />
                </div>
                {unitBodyNote(u) ? (
                  <div className="text-[11px] text-ink-faint mt-1" data-testid={`units-tab-body-${sno}`}>
                    {unitBodyNote(u)}
                  </div>
                ) : null}
                {u.chassisNumber ? <div className="text-xs text-ink-soft mt-1">Chassis {u.chassisNumber}</div> : null}
                {u.numberPlate ? <div className="text-xs text-ink-soft">Plate {u.numberPlate}</div> : null}
              </div>
              <div className="flex gap-2">
                <Button data-testid={`units-tab-price-${sno}`} onClick={() => onOpenPrice(sno)}>Price Structure</Button>
                <Button variant="secondary" data-testid={`units-tab-scheme-${sno}`} onClick={() => onOpenScheme(sno)}>Scheme</Button>
              </div>
            </div>
          </Card>
        );
      })}
    </div>
  );
}

export default function LeadDrawer({ leadId, masters, onClose, onChanged }) {
  const { isOwner, isField, isExecutive, isAccounts, isMoneyDesk, canEditCommercials, isTl, isTeamLead, isSalesGm, isShowroomAdmin } = useAuth();
  const [data, setData] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [tab, setTab] = useState("overview");
  const [editing, setEditing] = useState(false);
  const [proceedRow, setProceedRow] = useState(null);
  const [addUnit, setAddUnit] = useState(false);
  const [addPackUnit, setAddPackUnit] = useState(false);
  const [focusUnit, setFocusUnit] = useState(1);

  const load = useCallback(() => {
    setLoadError(null);
    get(`/leads/${leadId}/360`, undefined, { timeout: 60000 })
      .then(setData)
      .catch((e) => {
        const msg = apiErrorMessage(e, "Failed to load lead");
        setLoadError(msg);
        toast.error("Could not open this lead");
      });
  }, [leadId]);
  useEffect(() => { load(); }, [load]);

  const refresh = useCallback(() => { load(); onChanged && onChanged(); }, [load, onChanged]);
  const advance = useCallback((nextTab) => {
    refresh();
    if (nextTab) setTab(nextTab);
  }, [refresh]);

  if (loadError && !data) {
    return (
      <Drawer open onClose={onClose} title="Lead">
        <div className="space-y-3 text-sm">
          <p className="text-ink-soft">{loadError}</p>
          <div className="flex gap-2">
            <Button onClick={load}>Retry</Button>
            <Button variant="ghost" onClick={onClose}>Close</Button>
          </div>
        </div>
      </Drawer>
    );
  }
  if (!data) return <Drawer open onClose={onClose} title="Loading…"><div className="text-ink-faint text-sm">Fetching lead…</div></Drawer>;

  const lead = data.lead;
  const c = data.commercials;
  const actions = data.actions || {};
  const packUnits = packUnitList(lead);
  const activeUnit = packUnits ? Math.min(Math.max(1, focusUnit), packUnits.length) : 1;
  const fieldView = isField || !!data.fieldView || !!actions.fieldView;
  const execHandover = isExecutive || !!actions.execPipelineOnly;
  const leadLocked = !!actions.isLocked || !actions.isActive;
  const canEditUnitVehicle = (unit) => {
    if (leadLocked || !(isOwner || isShowroomAdmin)) return false;
    if (isOwner) return true;
    return !unitIsDelivered(unit);
  };

  const tabs = fieldView
    ? [
        { key: "overview", label: "Overview" },
        { key: "delivery", label: "Delivery" },
        { key: "activity", label: `Activity (${(data.activities || []).length})` },
      ]
    : execHandover
      ? [
          { key: "overview", label: "Overview" },
          { key: "whatsapp", label: `WhatsApp${data.whatsapp?.count ? ` (${data.whatsapp.count})` : ""}` },
          { key: "payments", label: `Payments (${(data.payments || []).length})` },
          { key: "activity", label: `Activity (${(data.activities || []).length})` },
        ]
      : [
          { key: "overview", label: "Overview" },
          { key: "whatsapp", label: `WhatsApp${data.whatsapp?.count ? ` (${data.whatsapp.count})` : ""}` },
          ...(packUnits ? [{ key: "units", label: `Units (${packUnits.length})` }] : []),
          { key: "price", label: "Price Structure" },
          { key: "scheme", label: "Scheme" },
          { key: "payments", label: `Payments (${data.payments.length})` },
          { key: "delivery", label: "Delivery" },
          ...(isOwner ? [{ key: "insurance", label: "Insurance" }] : []),
          { key: "activity", label: `Activity (${data.activities.length})` },
        ];

  return (
    <Drawer open onClose={onClose} width="max-w-3xl" scroll={false}
      title={lead.customerName}
      subtitle={(
        <span className="flex flex-wrap items-center gap-2">
          <span>{`${lead.leadId} · ${Number(lead.vehicleCount || (lead.units || []).length) > 1 ? `${lead.vehicleCount || lead.units.length} units` : `${lead.interestedModel || ""} ${lead.variant || ""}`}`.trim()}</span>
          <CallLink mobile={lead.mobile} />
        </span>
      )}
      footer={fieldView
        ? <div className="flex items-center gap-2 text-sm text-ink-soft">
            {(!actions.isActive || String(lead.accountStatus || "").toLowerCase() === "closed")
              ? <Badge data-testid="close-won-badge" tone="bg-emerald-50 text-emerald-700 ring-emerald-600/20">Close Won</Badge>
              : (
                <>
                  {actions.isBooked && <Badge data-testid="already-booked-badge">Booked ✓</Badge>}
                  {actions.isDelivered && <Badge data-testid="already-delivered-badge">Delivered ✓</Badge>}
                </>
              )}
            <span className="ml-auto text-xs">Field view · pipeline only</span>
          </div>
        : <DrawerActions lead={lead} actions={actions} refresh={refresh} onClose={onClose} onBooked={() => (execHandover ? refresh() : advance("price"))} />}
    >
      <div className="flex-1 min-h-0 flex flex-col">
      <div className="shrink-0">
      <div className="flex flex-wrap items-center gap-2 mb-4 min-w-0">
        <Badge>{lead.currentStatus}</Badge>
        <Badge>{lead.accountStatus}</Badge>
        {(isOwner || isShowroomAdmin) && !leadLocked && (
          <CustomerTypeControl lead={lead} onSaved={refresh} />
        )}
        {isExecutive && lead.assignmentPending && (
          <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20" data-testid="assignment-pending-badge">Awaiting approval</Badge>
        )}
        {leadLocked && <Badge tone="bg-amber-50 text-amber-800 ring-amber-600/20" data-testid="lead-locked-badge">Locked</Badge>}
        {!fieldView && !leadLocked && actions.canEditLead && (
          <Button variant="secondary" data-testid="edit-lead-btn" onClick={() => setEditing(true)} className="!py-1 !px-2.5 text-xs"><Pencil size={13} /> Edit</Button>
        )}
        {!fieldView && (isExecutive || isTl || isTeamLead || isOwner || isSalesGm) && (
          <Button variant="secondary" data-testid="add-another-vehicle-btn"
            onClick={() => setAddUnit(true)} className="!py-1 !px-2.5 text-xs">
            <Plus size={13} /> Add another vehicle
          </Button>
        )}
        {!fieldView && !leadLocked && canEditCommercials && !actions.isDelivered && (
          <Button variant="secondary" data-testid="add-pack-unit-btn"
            onClick={() => setAddPackUnit(true)} className="!py-1 !px-2.5 text-xs">
            <Plus size={13} /> Add unit to this order
          </Button>
        )}
        {!fieldView && isOwner && (
          <Button variant="secondary" data-testid="delete-lead-btn"
            onClick={async () => {
              if (!window.confirm(`Permanently DELETE lead ${lead.leadId} (${lead.customerName}) and all its bookings, payments, claims, insurance & delivery records? This cannot be undone.`)) return;
              try {
                await del(`/leads/${lead.leadId}`);
                toast.success(`Lead ${lead.leadId} deleted`);
                onClose();
                onChanged && onChanged();
              } catch (e) { toast.error(apiErrorMessage(e, "Delete failed")); }
            }}
            className="!py-1 !px-2.5 text-xs !text-red-600 hover:!bg-red-50"><Trash2 size={13} /> Delete</Button>
        )}
        {!fieldView && (
          <div className="w-full sm:w-auto sm:ml-auto text-left sm:text-right">
            <div className="text-xs text-ink-faint">Outstanding</div>
            <div className={`font-mono font-bold ${lead.customerOutstanding > 0 ? "text-red-600" : "text-emerald-600"}`}>{inr(lead.customerOutstanding)}</div>
          </div>
        )}
      </div>

      {isExecutive && lead.assignmentPending && (
        <div className="mb-4 rounded-lg bg-amber-50 ring-1 ring-inset ring-amber-600/20 p-3 flex flex-wrap items-center gap-2" data-testid="assignment-pending-banner">
          <p className="text-sm text-amber-900 flex-1 min-w-0">
            Tap Proceed to send deal format and KYC for approval.
          </p>
          <Button data-testid="drawer-proceed-btn" onClick={async () => {
            try {
              setProceedRow(await get(`/leads/${lead.leadId}/approval-request`));
            } catch (e) {
              toast.error(apiErrorMessage(e, "Could not start approval"));
            }
          }}>
            Proceed
          </Button>
        </div>
      )}
      {proceedRow && (
        <CompleteFormatDrawer
          row={proceedRow}
          onClose={() => setProceedRow(null)}
          onSaved={() => { setProceedRow(null); refresh(); }}
        />
      )}
      {addPackUnit && (
        <AddPackUnitModal
          lead={lead}
          masters={masters}
          onClose={() => setAddPackUnit(false)}
          onSaved={(saved) => {
            setAddPackUnit(false);
            const n = Number(saved?.vehicleCount || (saved?.units || []).length || 0);
            if (n) setFocusUnit(n);
            setTab("price");
            refresh();
          }}
        />
      )}
      {addUnit && (
        <NewLeadDrawer
          masters={masters}
          initial={{
            customerName: lead.customerName,
            mobile: lead.mobile,
            city: lead.city,
            customerType: lead.customerType,
            gstin: lead.gstin,
            executive: isExecutive ? undefined : lead.executive,
            anotherVehicle: true,
            siblingLeadId: lead.leadId,
          }}
          onClose={() => setAddUnit(false)}
          onCreated={(id) => {
            setAddUnit(false);
            if (id) {
              refresh();
            }
          }}
        />
      )}

      {editing && !leadLocked && !fieldView && (
        <EditLeadModal
          lead={lead}
          masters={masters}
          isOwner={isOwner}
          actions={actions}
          onClose={() => setEditing(false)}
          onSaved={(opts) => {
            setEditing(false);
            if (opts?.vehicleChanged) advance("price");
            else refresh();
          }}
        />
      )}

      {fieldView && (
        <StepLock text="ASM / RM field view — pipeline status only. Commercial amounts, payments and claims are hidden." />
      )}

      {execHandover && !fieldView && !actions.isBooked && (
        <StepLock text="You can convert this lead to a booking. After that you post customer payments. Price, Scheme and Delivery stay with the Team Leader." />
      )}
      {execHandover && !fieldView && actions.isBooked && (
        <StepLock text="Booked. Post customer payments here. Price, Scheme and Delivery stay with the Team Leader." />
      )}

      {!fieldView && leadLocked && (
        <StepLock text="This lead is Closed — commercial steps are locked. Active leads (including Delivered) can still be edited by the owner." />
      )}

      {!fieldView && !execHandover && packUnits && (
        <PackUnitPicker
          lead={lead}
          value={activeUnit}
          onChange={setFocusUnit}
          onOpenPrice={(sno) => { setFocusUnit(sno || activeUnit); setTab("price"); }}
          onOpenScheme={(sno) => { setFocusUnit(sno || activeUnit); setTab("scheme"); }}
        />
      )}

      <Tabs tabs={tabs} active={execHandover && !["overview", "whatsapp", "activity", "payments"].includes(tab) ? "overview" : tab} onChange={setTab} />
      </div>

      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain" data-testid="lead-tab-scroll">
      {tab === "units" && !fieldView && packUnits && (
        <UnitsTab
          lead={lead}
          units={packUnits}
          activeUnit={activeUnit}
          onOpenPrice={(sno) => { setFocusUnit(sno); setTab("price"); }}
          onOpenScheme={(sno) => { setFocusUnit(sno); setTab("scheme"); }}
          onSaved={refresh}
          canEditBilledDate={!leadLocked && canEditCommercials}
          canEditUnitVehicle={canEditUnitVehicle}
        />
      )}
      {tab === "overview" && (fieldView
        ? <FieldOverview lead={lead} booking={data.booking} delivery={data.delivery} />
        : <Overview lead={lead} c={c} actions={actions} onSaved={refresh} documents={data.documents} masters={masters}
            onOpenUnit={(sno, nextTab) => { setFocusUnit(sno); if (nextTab) setTab(nextTab); }}
            onAddPackUnit={() => setAddPackUnit(true)}
            onAddAnotherVehicle={() => setAddUnit(true)}
            canAddPackUnit={!leadLocked && canEditCommercials && !actions.isDelivered}
            canAddAnotherVehicle={isExecutive || isTl || isTeamLead || isOwner || isSalesGm}
            canEditBilledDate={!leadLocked && canEditCommercials}
            canEditUnitVehicle={canEditUnitVehicle} />)}
      {!fieldView && tab === "price" && <PriceStructure lead={lead} actions={actions} isOwner={isOwner} unitSno={activeUnit} onUnitSno={setFocusUnit} canEditUnitVehicle={canEditUnitVehicle} onSaved={() => advance("scheme")} onRefresh={refresh} />}
      {!fieldView && tab === "scheme" && <SchemeTab lead={lead} c={c} actions={actions} isOwner={isOwner} masters={masters} unitSno={activeUnit} onUnitSno={setFocusUnit} documents={data.documents} onSaved={() => advance("payments")} onRefresh={refresh} />}
      {!fieldView && tab === "payments" && <PaymentsTab lead={lead} actions={actions} payments={data.payments} masters={masters} isOwner={isOwner} isMoneyDesk={isMoneyDesk} financeFile={data.financeFile} unitSno={activeUnit} onSaved={refresh} />}
      {tab === "delivery" && (
        fieldView
          ? <FieldDeliveryReadOnly delivery={data.delivery} lead={lead} />
          : (
            <DeliveryTab
              lead={lead}
              actions={actions}
              isOwner={isOwner}
              canEditCommercials={canEditCommercials}
              isAccounts={isAccounts}
              delivery={data.delivery}
              billingSummary={data.billingSummary}
              oemSold={data.oemSold}
              documents={data.documents}
              unitSno={activeUnit}
              onSaved={refresh}
            />
          )
      )}
      {!fieldView && tab === "insurance" && isOwner && <InsuranceTab lead={lead} masters={masters} />}
      {!fieldView && tab === "whatsapp" && <LeadWhatsApp leadId={lead.leadId} />}
      {tab === "activity" && <ActivityTab lead={lead} activities={data.activities} masters={masters} onSaved={refresh} readOnly={fieldView} />}
      </div>
      </div>
    </Drawer>
  );
}

function FieldOverview({ lead, booking, delivery }) {
  const packUnits = packUnitList(lead);
  return (
    <div className="grid grid-cols-1 gap-5" data-testid="field-lead-overview">
      <Card className="p-4">
        <h4 className="font-heading font-bold text-ink text-sm mb-2">Pipeline</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6">
          <KV label="Executive" value={lead.executive || "—"} />
          <KV label="Priority" value={lead.priority || "—"} />
          <KV label="Lead Source" value={lead.leadSource || "—"} />
          <KV label="Status" value={lead.currentStatus || "—"} />
          <KV label="Created" value={fmtDate(lead.createdDate)} />
          <KV label="Next Follow-up" value={fmtDate(lead.nextFollowupDate || lead.nextFollowup)} />
          <KV label="Booking Date" value={fmtDate(lead.bookingDate || booking?.bookingDate)} />
          {packUnits ? packUnits.map((u, i) => {
            const sno = u.sno || i + 1;
            return (
              <KV key={sno} label={`Unit ${sno} delivery`}
                value={fmtDate(u.deliveryDate || u.soldDate) || "—"} />
            );
          }) : (
            <KV label="Delivery Date" value={fmtDate(lead.deliveryDate || delivery?.deliveryDate)} />
          )}
          <KV label="Finance Required" value={lead.financeRequired || "—"} />
          <KV label="Exchange" value={lead.exchangeRequired || "—"} />
        </div>
        {lead.remarks && <div className="mt-2 text-sm text-ink-soft bg-zinc-50 rounded-lg p-3">{lead.remarks}</div>}
      </Card>
    </div>
  );
}

function FieldDeliveryReadOnly({ delivery, lead }) {
  const packUnits = packUnitList(lead);
  return (
    <Card className="p-4" data-testid="field-delivery-readonly">
      <h4 className="font-heading font-bold text-ink text-sm mb-2">Delivery status</h4>
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-x-6">
        <KV label="Status" value={lead.deliveryStatus || lead.currentStatus || "—"} />
        {packUnits ? packUnits.map((u, i) => {
          const sno = u.sno || i + 1;
          return (
            <KV key={sno} label={`Unit ${sno} delivery`}
              value={fmtDate(u.deliveryDate || u.soldDate) || "—"} />
          );
        }) : (
          <KV label="Delivery Date" value={fmtDate(lead.deliveryDate || delivery?.deliveryDate)} />
        )}
        <KV label="Invoice" value={delivery?.invoiceNumber || lead.invoiceNumber || "—"} />
        <KV label="Chassis" value={delivery?.chassisNumber || "—"} />
        <KV label="Engine" value={delivery?.engineNumber || "—"} />
        <KV label="RC Status" value={delivery?.rcStatus || "—"} />
      </div>
    </Card>
  );
}

function StepLock({ text }) {
  return <div data-testid="step-lock-notice" className="mb-3 flex items-center gap-2 text-xs font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">{text}</div>;
}

function DrawerActions({ lead, actions, refresh, onClose, onBooked }) {
  const { isOwner } = useAuth();
  const [modal, setModal] = useState(null);
  const acct = String(lead.accountStatus || "").toLowerCase();
  const closed = !actions.isActive || acct === "closed";
  const cancelled = acct === "cancelled";
  const cancels = Number(lead.cancelCount || 0);
  return (
    <div className="flex flex-wrap items-center gap-2">
      {closed && !cancelled && <Badge data-testid="close-won-badge" tone="bg-emerald-50 text-emerald-700 ring-emerald-600/20">Close Won</Badge>}
      {cancelled && (
        <Badge data-testid="cancelled-badge" tone="bg-rose-50 text-rose-700 ring-rose-600/20">
          Cancelled — {lead.lastCancelReason || "no reason"}
        </Badge>
      )}
      {/* A lead that has walked away before is worth knowing about before the next call. */}
      {!cancelled && cancels > 0 && (
        <Badge data-testid="cancel-count-badge" tone="bg-amber-50 text-amber-800 ring-amber-600/20">
          Cancelled {cancels}×
        </Badge>
      )}
      {!closed && actions.canBook && <Button data-testid="convert-booking-btn" onClick={() => setModal("book")}><ArrowRightLeft size={15} /> Convert to Booking</Button>}
      {!closed && actions.isBooked && !actions.canBook && <Badge data-testid="already-booked-badge">Booked ✓</Badge>}
      {!closed && actions.isDelivered && <Badge data-testid="already-delivered-badge">Delivered ✓</Badge>}
      {actions.canClose && (
        <Button variant="secondary" data-testid="close-lead-btn" onClick={() => setModal("close")}><XCircle size={15} /> Close Lead</Button>
      )}
      {actions.canCancel && (
        <Button variant="secondary" data-testid="cancel-lead-btn" onClick={() => setModal("cancel")}><Ban size={15} /> Cancel Lead</Button>
      )}
      {/* Correcting a reason must never be done by cancelling again — that counts
          the loss twice against the executive and re-reports the same money. */}
      {isOwner && cancels > 0 && (
        <Button variant="secondary" data-testid="amend-cancel-btn" onClick={() => setModal("amend")}>
          <Pencil size={15} /> Amend Cancellation
        </Button>
      )}
      {cancelled && (
        <Button variant="secondary" data-testid="revive-lead-btn" onClick={async () => {
          try {
            await post(`/leads/${lead.leadId}/revive`);
            toast.success("Lead is back in the funnel");
            refresh();
          } catch (e) { toast.error(apiErrorMessage(e, "Could not revive")); }
        }}><RotateCcw size={15} /> Revive Lead</Button>
      )}
      <div className="w-full sm:w-auto sm:ml-auto text-sm text-ink-soft" data-testid="drawer-payable">
        {lead.sameOrderMultiUnit || (Array.isArray(lead.units) && lead.units.length > 1) ? "Pack payable" : "Payable"}{" "}
        <span className="font-mono font-semibold text-ink">{inr(lead.customerPayable)}</span>
      </div>
      {modal === "book" && <BookEnquiryDrawer lead={lead} onClose={() => setModal(null)} onDone={() => { setModal(null); (onBooked || refresh)(); }} />}
      {modal === "close" && <CloseModal lead={lead} onClose={() => setModal(null)} onDone={() => { setModal(null); refresh(); onClose(); }} />}
      {modal === "cancel" && <CancelModal lead={lead} actions={actions} onClose={() => setModal(null)} onDone={() => { setModal(null); refresh(); }} />}
      {modal === "amend" && <CancelModal lead={lead} actions={actions} amend onClose={() => setModal(null)} onDone={() => { setModal(null); refresh(); }} />}
    </div>
  );
}

/** Company-kept retained preview (matches commercial.compute_scheme_allocation). */
function companyKeptRetained(oemShare, customerBenefit) {
  const oem = Math.max(0, Number(oemShare) || 0);
  const cb = Math.max(0, Number(customerBenefit) || 0);
  return Math.max(0, oem - Math.min(oem, cb));
}

/* -------------------------------------------------- Overview */
function CustomerTypeControl({ lead, onSaved }) {
  const [value, setValue] = useState(lead.customerType || "Individual");
  const [gstin, setGstin] = useState(lead.gstin || "");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    setValue(lead.customerType || "Individual");
    setGstin(lead.gstin || "");
  }, [lead.customerType, lead.gstin]);
  const saveType = async (next) => {
    setValue(next);
    setBusy(true);
    try {
      await put(`/leads/${lead.leadId}/owner-field`, { field: "customerType", value: next });
      toast.success(next === "B2B" ? "Customer type set to B2B" : "Customer type set to Individual");
      onSaved && onSaved();
    } catch (e) {
      setValue(lead.customerType || "Individual");
      toast.error(apiErrorMessage(e, "Could not change customer type"));
    } finally { setBusy(false); }
  };
  const saveGstin = async () => {
    setBusy(true);
    try {
      await put(`/leads/${lead.leadId}/gstin`, { gstin });
      toast.success("GSTIN saved");
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save GSTIN"));
    } finally { setBusy(false); }
  };
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5" data-testid="customer-type-control">
      <select
        className="rounded-md ring-1 ring-inset ring-line text-xs py-1 px-1.5 bg-white"
        data-testid="customer-type-select"
        value={value}
        disabled={busy}
        onChange={(e) => saveType(e.target.value)}
      >
        <option value="Individual">Individual</option>
        <option value="B2B">B2B</option>
      </select>
      {value === "B2B" && (
        <>
          <input
            className="rounded-md ring-1 ring-inset ring-line text-xs py-1 px-1.5 w-36 font-mono uppercase"
            data-testid="customer-type-gstin"
            value={gstin}
            placeholder="GSTIN"
            onChange={(e) => setGstin(e.target.value.toUpperCase())}
          />
          <Button className="!py-0.5 !px-1.5 text-[11px]" data-testid="customer-type-gstin-save" onClick={saveGstin} disabled={busy}>Save GSTIN</Button>
        </>
      )}
    </span>
  );
}

function KV({ label, value, tone }) {
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-zinc-100 last:border-0 min-w-0">
      <span className="text-sm text-ink-soft shrink-0 pr-3">{label}</span>
      <span className={`font-mono tabular text-sm font-medium min-w-0 text-right ${tone || "text-ink"}`}>{value}</span>
    </div>
  );
}

function OwnerKV({ label, field, value, display, type = "text", options, leadId, onSaved, tone, numeric, unitSno, allowShowroom = false }) {
  const { isOwner, isShowroomAdmin } = useAuth();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ?? "");
  const [busy, setBusy] = useState(false);
  const fieldId = unitSno ? `${field}-unit-${unitSno}` : field;
  useEffect(() => { setDraft(value ?? ""); }, [value]);
  const canEdit = isOwner || (allowShowroom && isShowroomAdmin);
  if (!canEdit) return <KV label={label} value={display ?? value ?? "—"} tone={tone} />;
  const save = async () => {
    setBusy(true);
    try {
      await put(`/leads/${leadId}/owner-field`, {
        field,
        value: numeric ? Number(draft) || 0 : draft,
        ...(unitSno ? { unitSno } : {}),
      });
      toast.success(`${label} updated`);
      setEditing(false);
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save"));
    } finally { setBusy(false); }
  };
  return (
    <div className="flex items-start justify-between gap-3 py-1.5 border-b border-zinc-100 last:border-0 min-w-0" data-testid={`owner-field-${fieldId}`}>
      <span className="text-sm text-ink-soft shrink-0 pr-3">{label}</span>
      {editing ? (
        <div className="flex items-center gap-1 min-w-0">
          {options ? (
            <select className="rounded-md ring-1 ring-inset ring-line text-sm py-1 px-1.5 max-w-[10rem]"
              value={draft} onChange={(e) => setDraft(e.target.value)} data-testid={`owner-edit-${fieldId}`}>
              {options.map((o) => <option key={o.value ?? o} value={o.value ?? o}>{o.label ?? o}</option>)}
            </select>
          ) : (
            <input className="rounded-md ring-1 ring-inset ring-line text-sm py-1 px-1.5 w-28 font-mono"
              type={type} value={draft} onChange={(e) => setDraft(e.target.value)}
              data-testid={`owner-edit-${fieldId}`} />
          )}
          <Button className="!py-0.5 !px-1.5 text-[11px]" onClick={save} disabled={busy} data-testid={`owner-save-${fieldId}`}>Save</Button>
          <Button variant="ghost" className="!py-0.5 !px-1.5 text-[11px]" onClick={() => { setDraft(value ?? ""); setEditing(false); }}>Cancel</Button>
        </div>
      ) : (
        <button type="button" className="inline-flex items-center gap-1 font-mono tabular text-sm font-medium text-right shrink-0 text-cobalt"
          data-testid={`owner-edit-btn-${fieldId}`} onClick={() => setEditing(true)}>
          <span className={tone || "text-ink"}>{display ?? (value || value === 0 ? (numeric ? inr(value) : value) : "—")}</span>
          <Pencil size={11} className="text-ink-faint" />
        </button>
      )}
    </div>
  );
}

/** Model + Variant edited together. Variant comes from Price Master for the
 *  chosen model, so a file can never be "Storm + Maxx (FB)". Owner / Showroom
 *  Admin only; saving reprices from Price Master. */
export function VehicleKV({ lead, models, leadId, onSaved }) {
  const { isOwner, isShowroomAdmin } = useAuth();
  const [editing, setEditing] = useState(false);
  const [model, setModel] = useState(lead.interestedModel || "");
  const [variant, setVariant] = useState(lead.variant || "");
  const [variants, setVariants] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const canEdit = (isOwner || isShowroomAdmin) && !(lead.units || []).some((u, i) => i > 0);

  useEffect(() => {
    if (!editing) return;
    setModel(lead.interestedModel || "");
    setVariant(lead.variant || "");
  }, [editing, lead.interestedModel, lead.variant]);

  useEffect(() => {
    if (!editing || !model) { setVariants([]); return undefined; }
    let live = true;
    setLoading(true);
    get("/price-master/variants", { model })
      .then((rows) => {
        if (!live) return;
        const list = rows || [];
        setVariants(list);
        if (!list.some((v) => v.variant === variant)) setVariant("");
      })
      .catch(() => { if (live) setVariants([]); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [editing, model]);

  if (!canEdit || !editing) {
    const row = (label, value, testid) => (
      <div className="flex items-start justify-between gap-3 py-1.5 border-b border-zinc-100 min-w-0" data-testid={testid}>
        <span className="text-sm text-ink-soft shrink-0 pr-3">{label}</span>
        {canEdit ? (
          <button type="button" className="inline-flex items-center gap-1 font-mono tabular text-sm font-medium text-right shrink-0"
            data-testid={`${testid}-edit`} onClick={() => setEditing(true)}>
            <span className="text-ink">{value || "—"}</span>
            <Pencil size={11} className="text-ink-faint" />
          </button>
        ) : <span className="font-mono text-sm font-medium text-ink">{value || "—"}</span>}
      </div>
    );
    return (
      <>
        {row("Model", lead.interestedModel, "owner-field-interestedModel")}
        {row("Variant", lead.variant, "owner-field-variant")}
      </>
    );
  }

  const save = async () => {
    if (!model || !variant) return toast.error("Pick both a model and a variant");
    setBusy(true);
    try {
      await put(`/leads/${leadId}/vehicle`, { model, variant });
      toast.success(`Vehicle set to ${model} · ${variant} — price refreshed from Price Master`);
      setEditing(false);
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not change the vehicle"));
    } finally { setBusy(false); }
  };
  const sel = "rounded-md ring-1 ring-inset ring-line text-sm py-1 px-1.5 max-w-[14rem]";
  return (
    <div className="py-1.5 border-b border-zinc-100 space-y-1.5" data-testid="vehicle-edit">
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-ink-soft">Model</span>
        <select className={sel} value={model} onChange={(e) => setModel(e.target.value)} data-testid="vehicle-edit-model">
          <option value="">—</option>
          {models.map((m) => <option key={m} value={m}>{m}</option>)}
        </select>
      </div>
      <div className="flex items-center justify-between gap-3">
        <span className="text-sm text-ink-soft">Variant</span>
        <select className={sel} value={variant} onChange={(e) => setVariant(e.target.value)}
          disabled={!model || loading} data-testid="vehicle-edit-variant">
          <option value="">{loading ? "Loading…" : "—"}</option>
          {variants.map((v) => (
            <option key={v.priceId || v.variant} value={v.variant}>
              {v.variant}{v.inYard ? ` · ${v.inYard} in yard` : ""}
            </option>
          ))}
        </select>
      </div>
      <div className="flex items-center justify-end gap-1">
        <span className="text-[11px] text-ink-faint mr-auto">Saving reprices from Price Master</span>
        <Button className="!py-0.5 !px-1.5 text-[11px]" onClick={save} disabled={busy || !model || !variant}
          data-testid="vehicle-edit-save">Save</Button>
        <Button variant="ghost" className="!py-0.5 !px-1.5 text-[11px]" onClick={() => setEditing(false)}>Cancel</Button>
      </div>
    </div>
  );
}

/** Model + variant for one vehicle on a multi-unit file. */
export function UnitVehicleEdit({ leadId, sno, model: modelProp, variant: variantProp, canEdit, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [model, setModel] = useState(modelProp || "");
  const [variant, setVariant] = useState(variantProp || "");
  const [models, setModels] = useState([]);
  const [variants, setVariants] = useState([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const label = [modelProp, variantProp].filter(Boolean).join(" ") || "No model";

  useEffect(() => {
    if (!editing) return undefined;
    setModel(modelProp || "");
    setVariant(variantProp || "");
    let live = true;
    get("/price-master").then((rows) => {
      if (!live) return;
      setModels([...new Set((rows || []).map((r) => r.model).filter(Boolean))]);
    }).catch(() => { if (live) setModels([]); });
    return () => { live = false; };
  }, [editing, modelProp, variantProp]);

  useEffect(() => {
    if (!editing || !model) { setVariants([]); return undefined; }
    let live = true;
    setLoading(true);
    get("/price-master/variants", { model })
      .then((rows) => {
        if (!live) return;
        const list = rows || [];
        setVariants(list);
        if (!list.some((v) => v.variant === variant)) setVariant("");
      })
      .catch(() => { if (live) setVariants([]); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [editing, model]);

  if (!editing) {
    return (
      <span className="inline-flex items-center gap-1 min-w-0" data-testid={`unit-vehicle-${sno}`}>
        <span className="truncate">{label}</span>
        {canEdit && (
          <button type="button" className="inline-flex items-center text-cobalt shrink-0"
            data-testid={`unit-vehicle-edit-${sno}`} onClick={() => setEditing(true)}
            aria-label={`Edit unit ${sno} model and variant`}>
            <Pencil size={11} />
          </button>
        )}
      </span>
    );
  }
  const save = async () => {
    if (!model || !variant) return toast.error("Pick both a model and a variant");
    setBusy(true);
    try {
      await put(`/leads/${leadId}/units/${sno}/vehicle`, { model, variant });
      toast.success(`Unit ${sno} set to ${model} · ${variant}`);
      setEditing(false);
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not change this unit"));
    } finally { setBusy(false); }
  };
  const sel = "rounded-md ring-1 ring-inset ring-line text-xs py-1 px-1.5 max-w-[14rem]";
  return (
    <span className="inline-flex flex-wrap items-center gap-1" data-testid={`unit-vehicle-form-${sno}`}>
      <select className={sel} value={model} onChange={(e) => setModel(e.target.value)}
        data-testid={`unit-vehicle-model-${sno}`}>
        <option value="">Model</option>
        {models.map((m) => <option key={m} value={m}>{m}</option>)}
      </select>
      <select className={sel} value={variant} onChange={(e) => setVariant(e.target.value)}
        disabled={!model || loading} data-testid={`unit-vehicle-variant-${sno}`}>
        <option value="">{loading ? "Loading…" : "Variant"}</option>
        {variants.map((v) => (
          <option key={v.priceId || v.variant} value={v.variant}>
            {v.variant}{v.inYard ? ` · ${v.inYard} in yard` : ""}
          </option>
        ))}
      </select>
      <Button className="!py-0.5 !px-1.5 text-[11px]" onClick={save} disabled={busy || !model || !variant}
        data-testid={`unit-vehicle-save-${sno}`}>Save</Button>
      <Button variant="ghost" className="!py-0.5 !px-1.5 text-[11px]" onClick={() => setEditing(false)}>Cancel</Button>
    </span>
  );
}

function unitBodyNote(u) {
  const billed = String(u?.oemBilledBodyType || u?.bodyType || "").trim();
  const avail = String(u?.availableBodyType || "").trim();
  if (avail && billed && avail !== billed) return `billed ${billed} · available ${avail}`;
  if (avail && billed && avail === billed) return "";
  if (avail) return `available ${avail}`;
  return "";
}

function UnitBilledDateField({ leadId, sno, value, canEdit, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value || "");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(value || ""); }, [value]);
  const save = async () => {
    if (!draft) return toast.error("Pick a billed date");
    setBusy(true);
    try {
      await put(`/leads/${leadId}/units/${sno}/billed-date`, { soldDate: draft });
      toast.success(`Unit ${sno} billed date saved — Scheme Master uses that month`);
      setEditing(false);
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save billed date"));
    } finally { setBusy(false); }
  };
  if (!canEdit) {
    return (
      <span className="text-xs text-ink-soft" data-testid={`unit-billed-${sno}`}>
        {value ? `Billed ${fmtDate(value)}` : "No billed date"}
      </span>
    );
  }
  if (editing) {
    return (
      <span className="inline-flex items-center gap-1" data-testid={`unit-billed-edit-${sno}`}>
        <input className="rounded-md ring-1 ring-inset ring-line text-xs py-0.5 px-1.5 font-mono"
          type="date" value={draft} onChange={(e) => setDraft(e.target.value)}
          data-testid={`unit-billed-input-${sno}`} />
        <Button className="!py-0.5 !px-1.5 text-[11px]" onClick={save} disabled={busy}
          data-testid={`unit-billed-save-${sno}`}>Save</Button>
        <Button variant="ghost" className="!py-0.5 !px-1.5 text-[11px]"
          onClick={() => { setDraft(value || ""); setEditing(false); }}>Cancel</Button>
      </span>
    );
  }
  return (
    <button type="button" className="inline-flex items-center gap-1 text-xs text-cobalt"
      data-testid={`unit-billed-btn-${sno}`} onClick={() => setEditing(true)}>
      <span>{value ? `Billed ${fmtDate(value)}` : "Set billed date"}</span>
      <Pencil size={11} className="text-ink-faint" />
    </button>
  );
}

function UnitDeliveryDateField({ leadId, sno, value, canEdit, onSaved }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value || "");
  const [busy, setBusy] = useState(false);
  useEffect(() => { setDraft(value || ""); }, [value]);
  const save = async () => {
    if (!draft) return toast.error("Pick a delivery date");
    setBusy(true);
    try {
      await put(`/leads/${leadId}/units/${sno}/delivery-date`, { deliveryDate: draft });
      toast.success(`Unit ${sno} delivery date saved — monthly deliveries use that date`);
      setEditing(false);
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save delivery date"));
    } finally { setBusy(false); }
  };
  if (!canEdit) {
    return (
      <span className="text-xs text-ink-soft" data-testid={`unit-delivered-${sno}`}>
        {value ? `Delivered ${fmtDate(value)}` : "No delivery date"}
      </span>
    );
  }
  if (editing) {
    return (
      <span className="inline-flex items-center gap-1" data-testid={`unit-delivered-edit-${sno}`}>
        <input className="rounded-md ring-1 ring-inset ring-line text-xs py-0.5 px-1.5 font-mono"
          type="date" value={draft} onChange={(e) => setDraft(e.target.value)}
          data-testid={`unit-delivered-input-${sno}`} />
        <Button className="!py-0.5 !px-1.5 text-[11px]" onClick={save} disabled={busy}
          data-testid={`unit-delivered-save-${sno}`}>Save</Button>
        <Button variant="ghost" className="!py-0.5 !px-1.5 text-[11px]"
          onClick={() => { setDraft(value || ""); setEditing(false); }}>Cancel</Button>
      </span>
    );
  }
  return (
    <button type="button" className="inline-flex items-center gap-1 text-xs text-cobalt"
      data-testid={`unit-delivered-btn-${sno}`} onClick={() => setEditing(true)}>
      <span>{value ? `Delivered ${fmtDate(value)}` : "Set delivery date"}</span>
      <Pencil size={11} className="text-ink-faint" />
    </button>
  );
}

export function OverviewUnits({
  lead, onOpenUnit, onSaved, onAddPackUnit, onAddAnotherVehicle,
  canAddPackUnit, canAddAnotherVehicle, canEditBilledDate, hideExecScheme,
  canEditUnitVehicle,
}) {
  const units = (lead.units || []).length
    ? lead.units
    : [{
      sno: 1,
      model: lead.interestedModel,
      variant: lead.variant,
      customerPayable: lead.customerPayable,
      soldDate: lead.schemeAsOf || "",
    }];
  return (
    <div className="sm:col-span-2 lg:col-span-3 mt-2" data-testid="overview-units">
      <div className="flex flex-wrap items-center gap-2 mb-1">
        <div className="text-[10px] uppercase tracking-wide text-ink-faint">
          Units ({lead.vehicleCount || units.length})
        </div>
        {canAddPackUnit && onAddPackUnit && (
          <Button variant="secondary" className="!py-0.5 !px-2 text-[11px]"
            data-testid="overview-add-pack-unit-btn" onClick={onAddPackUnit}>
            <Plus size={11} /> Add unit to this order
          </Button>
        )}
        {canAddAnotherVehicle && onAddAnotherVehicle && (
          <Button variant="secondary" className="!py-0.5 !px-2 text-[11px]"
            data-testid="overview-add-another-vehicle-btn" onClick={onAddAnotherVehicle}>
            <Plus size={11} /> Add another vehicle
          </Button>
        )}
      </div>
      <p className="text-[11px] text-ink-faint mb-2">
        Each unit has its own billed date (scheme month). Delivery dates are grouped below — monthly delivery counts use that unit’s date.
      </p>
      <ul className="space-y-2">
        {units.map((u, i) => {
          const sno = u.sno || i + 1;
          const priced = !!(u.priceStructureSaved || (i === 0 && lead.priceStructureSaved));
          const schemed = !!(u.schemeAllocationExplicit || (u.benefitPassedBreakup && String(u.benefitPassedBreakup) !== "{}")
            || (i === 0 && (lead.schemeAllocationExplicit || lead.benefitPassedBreakup)));
          return (
            <li key={sno} className="flex flex-wrap items-center gap-2 text-xs text-ink" data-testid={`overview-unit-${sno}`}>
              <span className="min-w-0 inline-flex flex-wrap items-center gap-1">
                <span>Unit {sno}</span>
                <UnitVehicleEdit
                  leadId={lead.leadId}
                  sno={sno}
                  model={u.model || lead.interestedModel || ""}
                  variant={u.variant || (sno === 1 ? lead.variant : "") || ""}
                  canEdit={typeof canEditUnitVehicle === "function" ? canEditUnitVehicle(u, sno) : !!canEditUnitVehicle}
                  onSaved={onSaved}
                />
                <span>
                {Number(u.customerPayable) > 0 ? ` · ${inr(u.customerPayable)}` : " · no price yet"}
                {Number(u.customerOutstanding) > 0.01 ? ` · due ${inr(u.customerOutstanding)}` : (Number(u.totalReceived) > 0 ? " · paid" : "")}
                {unitIsDelivered(u) ? " · delivered" : ""}
                {unitBodyNote(u) ? ` · ${unitBodyNote(u)}` : ""}
                {priced && schemed ? " · filled" : (hideExecScheme ? "" : " · Price / Scheme open")}
                </span>
              </span>
              <UnitBilledDateField
                leadId={lead.leadId}
                sno={sno}
                value={u.soldDate || ""}
                canEdit={!!canEditBilledDate}
                onSaved={onSaved}
              />
              {onOpenUnit && !hideExecScheme && (
                <span className="flex gap-1">
                  <Button variant="secondary" className="!py-0.5 !px-2 text-[11px]"
                    data-testid={`overview-unit-price-${sno}`}
                    onClick={() => onOpenUnit(sno, "price")}>Price</Button>
                  <Button variant="secondary" className="!py-0.5 !px-2 text-[11px]"
                    data-testid={`overview-unit-scheme-${sno}`}
                    onClick={() => onOpenUnit(sno, "scheme")}>Scheme</Button>
                </span>
              )}
            </li>
          );
        })}
      </ul>
      <PackDeliveryDateGroup
        lead={lead}
        units={units}
        canEdit={!!canEditBilledDate}
        onSaved={onSaved}
      />
      {Number(lead.customerPayable || lead.cxDemand) > 0 && (
        <div className="text-xs font-semibold text-ink mt-1" data-testid="pack-total-payable">
          Pack payable {inr(lead.customerPayable || lead.cxDemand)}
          {(!hideExecScheme && Number(lead.packUnitsPending || 0) > 0) ? " · edit each unit’s Price and Scheme if the quote should change" : ""}
        </div>
      )}
    </div>
  );
}

function _foldEq(a, b) {
  return String(a || "").trim().toLowerCase() === String(b || "").trim().toLowerCase();
}

function _pickOemHint(names, preferred) {
  const want = String(preferred || "").trim();
  if (!want || !names?.length) return "";
  const exact = names.find((n) => _foldEq(n, want));
  if (exact) return exact;
  const folded = want.toLowerCase();
  const starts = names.find((n) => String(n).toLowerCase().startsWith(folded));
  if (starts) return starts;
  return names.find((n) => String(n).toLowerCase().includes(folded)) || "";
}

function VariantConfirmRow({ leadId, item, onSaved }) {
  const preferredModel = String(item.preferredModel || "").trim();
  const preferredVariant = String(item.preferredVariant || "").trim();
  const [model, setModel] = useState(preferredModel);
  const [variant, setVariant] = useState(preferredVariant);
  const [models, setModels] = useState([]);
  const [variants, setVariants] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get("/price-master").then((rows) => {
      const names = [...new Set((rows || []).map((r) => r.model).filter(Boolean))];
      // Coulson may have just added this OEM model — keep the raw label visible.
      if (preferredModel && !names.some((n) => _foldEq(n, preferredModel))) {
        names.unshift(preferredModel);
      }
      setModels(names);
      const picked = _pickOemHint(names, preferredModel);
      if (picked) setModel(picked);
    }).catch(() => {
      setModels(preferredModel ? [preferredModel] : []);
      if (preferredModel) setModel(preferredModel);
    });
  }, [preferredModel]);
  useEffect(() => {
    if (!model) { setVariants([]); return; }
    get("/price-master/variants", { model }).then((rows) => {
      const list = rows || [];
      const names = list.map((r) => r.variant).filter(Boolean);
      let next = list;
      if (preferredVariant && !names.some((n) => _foldEq(n, preferredVariant))) {
        next = [{ variant: preferredVariant }, ...list];
      }
      setVariants(next);
      const picked = _pickOemHint(next.map((r) => r.variant), preferredVariant);
      if (picked) setVariant(picked);
    }).catch(() => {
      setVariants(preferredVariant ? [{ variant: preferredVariant }] : []);
      if (preferredVariant) setVariant(preferredVariant);
    });
  }, [model, preferredVariant]);
  const save = async () => {
    setBusy(true);
    try {
      await put(`/leads/${leadId}/confirm-variant`, {
        model, variant, unitSno: item.unitSno || undefined,
      });
      toast.success("Variant saved from your confirmation");
      onSaved && onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not confirm the variant"));
    } finally { setBusy(false); }
  };
  return (
    <div className="mt-2 flex flex-wrap items-end gap-2" data-testid={`variant-confirm-${item.unitSno || "file"}`}>
      <div className="text-sm text-amber-950 min-w-[12rem]">
        <div className="font-semibold">{item.label}</div>
        <div className="text-[11px]">{item.reason}</div>
        {item.raw ? <div className="text-[11px] font-mono">OEM text: {item.raw}</div> : null}
      </div>
      <Select data-testid={`variant-confirm-model-${item.unitSno || "file"}`} value={model} onChange={(e) => { setModel(e.target.value); setVariant(""); }}>
        <option value="">Model</option>
        {models.map((m) => <option key={m} value={m}>{m}</option>)}
      </Select>
      <Select data-testid={`variant-confirm-variant-${item.unitSno || "file"}`} value={variant} onChange={(e) => setVariant(e.target.value)}>
        <option value="">Variant</option>
        {variants.map((r) => <option key={r.variant} value={r.variant}>{r.variant}</option>)}
      </Select>
      <Button className="!py-1 !px-2 text-xs" disabled={busy || !model || !variant} onClick={save}>Confirm variant</Button>
    </div>
  );
}

function variantQuestionOpen(row) {
  if (!row || !row.oemSkuNeedsReview) return false;
  if (row.oemSkuConfirmed && String(row.variant || "").trim()) return false;
  return true;
}

function VariantConfirmCard({ lead, canConfirm, onSaved }) {
  const pending = [];
  const confirmedChassis = new Set(
    (lead?.units || [])
      .filter((u) => u && u.oemSkuConfirmed && String(u.variant || "").trim())
      .map((u) => String(u.chassisNumber || "").trim().toUpperCase())
      .filter(Boolean),
  );
  const headerChassis = String(lead?.chassisNumber || "").trim().toUpperCase();
  if (variantQuestionOpen(lead) && !(headerChassis && confirmedChassis.has(headerChassis))) {
    pending.push({
      unitSno: null,
      label: "This file",
      reason: lead.oemSkuReviewReason || "OEM did not name one variant.",
      preferredModel: lead.oemSkuRawModel || "",
      preferredVariant: lead.oemSkuRawVariant || "",
      raw: [lead.oemSkuRawModel, lead.oemSkuRawVariant, lead.oemSkuRawUpdatedLoadBody].filter(Boolean).join(" · "),
    });
  }
  (lead?.units || []).forEach((u, i) => {
    if (!variantQuestionOpen(u)) return;
    const chassis = String(u.chassisNumber || "").trim().toUpperCase();
    if (chassis && confirmedChassis.has(chassis)) return;
    const sno = u.sno || i + 1;
    pending.push({
      unitSno: sno,
      label: `Unit ${sno}${u.chassisNumber ? ` · ${u.chassisNumber}` : ""}`,
      reason: u.oemSkuReviewReason || "OEM did not name one variant.",
      preferredModel: u.oemSkuRawModel || "",
      preferredVariant: u.oemSkuRawVariant || "",
      raw: [u.oemSkuRawModel, u.oemSkuRawVariant, u.oemSkuRawUpdatedLoadBody].filter(Boolean).join(" · "),
    });
  });
  if (!pending.length) return null;
  return (
    <Card className="p-3 sm:col-span-2 border-amber-300 bg-amber-50" data-testid="variant-confirm-card">
      <p className="text-sm text-amber-950 font-semibold">Confirm the variant before it is priced</p>
      <p className="text-[12px] text-amber-900 mt-1">
        Confirm {pending.length === 1 ? "this chassis" : "these chassis"} before a variant is written.
        Another vehicle on the order was not used as a guess.
      </p>
      {canConfirm ? pending.map((item) => (
        <VariantConfirmRow key={item.unitSno || "file"} leadId={lead.leadId} item={item} onSaved={onSaved} />
      )) : (
        <p className="text-[12px] text-amber-900 mt-2">Ask the Owner to confirm the variant on the dashboard.</p>
      )}
    </Card>
  );
}

export function Overview({ lead, c, actions = {}, onSaved, documents = [], masters = {}, onOpenUnit,
  onAddPackUnit, onAddAnotherVehicle, canAddPackUnit, canAddAnotherVehicle, canEditBilledDate,
  canEditUnitVehicle }) {
  const { isOwner, isSalesGm, isAccounts, isExecutive, isTl, isTeamLead, isShowroomAdmin, canSeeOwnerCommercials, canManageShowroom } = useAuth();
  const booked = !!actions.isBooked;
  const kycDocKinds = kycKinds(lead.customerType);
  const canUploadKyc = isOwner || isSalesGm || isTl || isTeamLead || isExecutive;
  const canSeeKyc = canUploadKyc || isAccounts;
  const lid = lead.leadId;
  const packUnits = packUnitList(lead);
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
      <Card className="p-4">
        <h4 className="font-heading font-bold text-ink text-sm mb-2">Commercial Breakup</h4>
        <KV label="Gross Vehicle Cost" value={inr(c.grossVehicleCost)} />
        {Number(c.rtoInsuranceHeldInGross) > 0 && (
          <p className="text-[11px] text-ink-faint -mt-1 mb-1" data-testid="rto-held-in-gross">
            RTO and insurance are {inr(c.rtoInsuranceHeldInGross)} below list. That difference stays in the gross.
          </p>
        )}
        {packUnits ? (
          <div className="rounded-md border border-line bg-zinc-50/70 px-2 py-1.5 mb-1" data-testid="pack-cx-demand-group">
            <div className="text-[10px] uppercase tracking-wide text-ink-faint mb-1">Cx Demand · each unit</div>
            {packUnits.map((u, i) => {
              const sno = u.sno || i + 1;
              const amt = Number(u.cxDemand || u.customerPayable || 0);
              return (
                <OwnerKV
                  key={sno}
                  label={`Unit ${sno} Cx Demand`}
                  field="cxDemand"
                  unitSno={sno}
                  value={amt}
                  display={inr(amt)}
                  numeric
                  leadId={lid}
                  onSaved={onSaved}
                />
              );
            })}
            <KV label="Pack Cx Demand" value={inr(lead.cxDemand || lead.budget || 0)} />
          </div>
        ) : (
          <OwnerKV label="Cx Demand" field="cxDemand" value={lead.cxDemand || lead.budget || 0}
            display={inr(lead.cxDemand || lead.budget || 0)} numeric leadId={lid} onSaved={onSaved} />
        )}
        {packUnits ? (
          <PackAdditionalGroup lead={lead} units={packUnits} onSaved={onSaved} />
        ) : (
          <OwnerKV label="Additional (Dealer)" field="additionalDiscount"
            value={lead.additionalDiscount || 0}
            display={inr(lead.additionalDiscount || 0)} numeric leadId={lid} onSaved={onSaved} />
        )}
        <p className="text-[11px] text-ink-faint -mt-1 mb-1">
          Payable and outstanding are the deal (Cx Demand). Extra vs GVC goes to dealer margin — not a cheaper customer price.
        </p>
        <KV label="TCS" value={inr(c.tcs)} />
        {!isExecutive && <KV label="Total Discount" value={inr(c.totalDiscount)} tone="text-emerald-600" />}
        {!isExecutive && <KV label="Passed to Customer" value={inr(c.totalPassedToCustomer)} />}
        <OwnerKV label="RTO" field="rto" value={lead.rto || 0}
          display={inr(lead.rto || 0)} numeric allowShowroom leadId={lid} onSaved={onSaved} />
        <OwnerKV label="Insurance" field="insuranceAmount" value={lead.insuranceAmount || 0}
          display={inr(lead.insuranceAmount || 0)} numeric allowShowroom leadId={lid} onSaved={onSaved} />
        <OwnerKV label="Final Exchange Value" field="finalExchangeValue" value={lead.finalExchangeValue || 0}
          display={inr(lead.finalExchangeValue || 0)} numeric leadId={lid} onSaved={onSaved} />
        {canSeeOwnerCommercials && Number(lead.extraIncomeFromCustomer) > 0 && (
          <KV label="Extra income from customer" value={inr(lead.extraIncomeFromCustomer)} tone="text-emerald-600" />
        )}
        <div className="mt-2 pt-2 border-t border-line flex items-center justify-between">
          <span className="text-sm font-semibold text-ink">Customer Payable</span>
          <span className="font-mono font-bold text-cobalt">{inr(lead.customerPayable ?? c.customerPayable)}</span>
        </div>
        {(booked || Number(lead.bookingAmount) > 0) && (
          <div className="flex items-center justify-between mt-1" data-testid="overview-booking-amount">
            <span className="text-sm text-ink-soft">Booking amount</span>
            <span className="font-mono font-semibold text-ink">{inr(lead.bookingAmount || 0)}</span>
          </div>
        )}
      </Card>
      <Card className="p-4">
        <h4 className="font-heading font-bold text-ink text-sm mb-2">Collections & Claims</h4>
        {(booked || Number(lead.bookingAmount) > 0) && (
          <KV label="Booking advance" value={inr(lead.bookingAmount || 0)} />
        )}
        <KV label="Total Received" value={inr(lead.totalReceived)} tone="text-emerald-600" />
        {(isOwner || isShowroomAdmin) && Number(lead.excessReceived) > 0 && (
          <KV label="Excess received" value={inr(lead.excessReceived)} tone="text-amber-700" />
        )}
        <KV label="Customer Outstanding" value={inr(lead.customerOutstanding)} tone={lead.customerOutstanding > 0 ? "text-red-600" : "text-emerald-600"} />
        {canSeeOwnerCommercials && (
          <KV label="OEM Claimable (Company Share)" value={inr(c.oemClaimCompanyShare ?? c.claim?.claimEligible)} tone="text-amber-600" />
        )}
        <OwnerKV label="OEM Extra Support Received" field="oemExtraSupportReceived"
          value={lead.oemExtraSupportReceived || 0}
          display={inr(lead.oemExtraSupportReceived || c.oemExtraSupport?.oemExtraSupportReceived || 0)}
          numeric leadId={lid} onSaved={onSaved} tone="text-amber-600" />
        {canSeeOwnerCommercials && (
          <>
            <KV label="OEM Extra Support Retained" value={inr(lead.oemExtraSupportRetained || c.oemExtraSupport?.oemExtraSupportRetained || 0)} tone="text-emerald-600" />
            <KV label="Dealer Scheme Retained" value={inr(c.dealerSchemeRetained ?? c.dealerRetained)} />
            <KV label="Dealer-Funded Benefit" value={inr(c.dealerFundedBenefit ?? lead.dealerFundedBenefit ?? 0)} tone="text-rose-600" />
            <KV label="Dealer Margin (Net)" value={inr(
              lead.dealerMarginNetExGst != null
                ? lead.dealerMarginNetExGst
                : Number(c.margin?.marginNetExGst || 0) + Number(lead.extraIncomeFromCustomer || 0)
            )} />
          </>
        )}
        <OwnerKV label="Lead Source" field="leadSource" value={lead.leadSource || ""}
          options={(masters.leadSources || []).map((s) => s)} leadId={lid} onSaved={onSaved} />
      </Card>
      {(lead.oemInvoiced || lead.oemAutoDelivered) && !actions.isDelivered && (
        <Card className="p-3 sm:col-span-2 border-sky-200 bg-sky-50/70" data-testid="oem-auto-deliver-banner">
          <p className="text-sm text-sky-950">
            OEM billed this file{lead.invoiceNumber ? ` (${lead.invoiceNumber})` : ""}. Chassis and invoice are filled.
            Showroom Admin completes Insurance, RTO, copies and Mark Delivered — the file is not locked until then.
          </p>
        </Card>
      )}
      {lead.oemInvoiceMissing && (
        <Card className="p-3 sm:col-span-2 border-rose-200 bg-rose-50/70" data-testid="oem-invoice-missing-banner">
          <p className="text-sm text-rose-900">
            This chassis is no longer on Coulson Sold. The OEM invoice was cancelled.
            Chassis was kept because this file was already delivered here.
          </p>
        </Card>
      )}
      <VariantConfirmCard lead={lead} canConfirm={isOwner || isShowroomAdmin} onSaved={onSaved} />
      {(lead.oemBodyMismatch || (lead.oemBodyChanges || []).length > 0) && (
        <Card className="p-3 sm:col-span-2 border-amber-200 bg-amber-50/70" data-testid="oem-body-banner">
          {lead.oemBodyMismatch
            ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm text-amber-900">
                  Coulson billed this chassis as {lead.oemBilledModel || lead.interestedModel} {lead.oemBilledVariant}
                  {lead.variant ? ` — this file is still ${lead.interestedModel || ""} ${lead.variant}` : ""}.
                  Price was not changed after close.
                </p>
                {isOwner && (
                  <Button variant="secondary" data-testid="adopt-oem-body-btn" className="!py-1 !px-2.5 text-xs"
                    onClick={async () => {
                      try {
                        await post(`/leads/${lid}/adopt-oem-body`, {});
                        onSaved();
                      } catch (e) {
                        toast.error(apiErrorMessage(e, "Could not adopt the billed body"));
                      }
                    }}>
                    Use billed body + price
                  </Button>
                )}
              </div>
            )
            : (
              <div className="space-y-0.5">
                {(lead.oemBodyChanges || []).map((n) => (
                  <p key={`${n.kind || "coulson"}-${n.chassis}`} className="text-sm text-amber-900" data-testid={n.kind === "dealer" ? `oem-body-dealer-${n.chassis}` : `oem-body-change-${n.chassis}`}>
                    {(lead.oemBodyChanges || []).length > 1 ? `Unit ${n.unitSno}: ` : ""}
                    {n.kind === "dealer"
                      ? `OEM billed ${n.oemBody}, billed to customer as ${n.customerBody}`
                      : `Built ${n.builtBody} → billed ${n.billedBody} (body changed on Coulson)`}
                  </p>
                ))}
              </div>
            )}
        </Card>
      )}
      {canManageShowroom && (
        <DealVerifyCard lead={lead} booked={booked} canManage onSaved={onSaved} />
      )}
      <Card className="p-4 sm:col-span-2">
        <h4 className="font-heading font-bold text-ink text-sm mb-2">Details</h4>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-6">
          <OwnerKV label="Customer" field="customerName" value={lead.customerName || ""} leadId={lid} onSaved={onSaved} />
          <OwnerKV label="Executive" field="executive" value={lead.executive || ""}
            options={["", ...(masters.executives || [])]} leadId={lid} onSaved={onSaved} />
          <OwnerKV label="Mobile" field="mobile" value={lead.mobile || ""} leadId={lid} onSaved={onSaved} />
          <OwnerKV label="Priority" field="priority" value={lead.priority || "Normal"}
            options={masters.priorities || ["Low", "Normal", "High", "Urgent"]} leadId={lid} onSaved={onSaved} />
          <KV label="Created" value={fmtDate(lead.createdDate)} />
          <OwnerKV label="Booking Date" field="bookingDate" value={lead.bookingDate || ""} type="date"
            display={fmtDate(lead.bookingDate)} leadId={lid} onSaved={onSaved} />
          <OwnerKV label="Booking amount" field="bookingAmount" value={lead.bookingAmount || 0}
            display={inr(lead.bookingAmount || 0)} numeric leadId={lid} onSaved={onSaved} />
          <OwnerKV label="Finance" field="financeRequired" value={lead.financeRequired || "No"}
            options={["No", "Yes"]} leadId={lid} onSaved={onSaved} />
          <OwnerKV label="Exchange" field="exchangeRequired" value={lead.exchangeRequired || "No"}
            options={["No", "Yes"]} leadId={lid} onSaved={onSaved} />
          <OwnerKV label="Customer type" field="customerType" value={lead.customerType || "Individual"}
            options={["Individual", "B2B"]} allowShowroom leadId={lid} onSaved={onSaved} />
          <OwnerKV label="GSTIN" field="gstin" value={lead.gstin || ""} allowShowroom leadId={lid} onSaved={onSaved} />
          <OwnerKV label="City" field="city" value={lead.city || ""} leadId={lid} onSaved={onSaved} />
          <VehicleKV lead={lead} models={masters.models || []} leadId={lid} onSaved={onSaved} />
          <OverviewUnits
            lead={lead}
            onOpenUnit={onOpenUnit}
            onSaved={onSaved}
            onAddPackUnit={onAddPackUnit}
            onAddAnotherVehicle={onAddAnotherVehicle}
            canAddPackUnit={canAddPackUnit}
            canAddAnotherVehicle={canAddAnotherVehicle}
            canEditBilledDate={canEditBilledDate}
            canEditUnitVehicle={canEditUnitVehicle}
            hideExecScheme={isExecutive}
          />
          {!packUnits && (
            <OwnerKV label="Cx Demand" field="budget" value={lead.budget || lead.cxDemand || 0}
              display={inr(lead.budget || lead.cxDemand || 0)} numeric leadId={lid} onSaved={onSaved} />
          )}
          <OwnerKV label="Remarks" field="remarks" value={lead.remarks || ""} leadId={lid} onSaved={onSaved} />
        </div>
      </Card>
      {canSeeKyc && (
        <div className="sm:col-span-2">
          <LeadDocsStrip
            leadId={lead.leadId}
            kinds={kycDocKinds}
            canUploadKinds={canUploadKyc ? kycDocKinds : []}
            title="KYC"
            documents={documents}
            onChanged={onSaved}
          />
          {(lead.customerType || "Individual") === "B2B" && (
            <div className="mt-2">
              <B2bGstinField leadId={lead.leadId} gstin={lead.gstin || ""} canEdit={canUploadKyc} onSaved={onSaved} />
            </div>
          )}
          {(packUnits || [lead]).some((u) => Number((u && u.oemExtraSupportReceived) || lead.oemExtraSupportReceived) > 0) && (
            (packUnits || [{ sno: 1, oemExtraSupportReceived: lead.oemExtraSupportReceived }])
              .filter((u) => Number(u.oemExtraSupportReceived || (u.sno === 1 ? lead.oemExtraSupportReceived : 0)) > 0)
              .map((u, i) => (
                <LeadDocsStrip
                  key={`oem-extra-${u.sno || i + 1}`}
                  leadId={lead.leadId}
                  kinds={["oem_extra_support"]}
                  canUploadKinds={canUploadKyc ? ["oem_extra_support"] : []}
                  title={packUnits
                    ? `OEM Extra Support proof · Unit ${u.sno || i + 1} (before Mark Delivered)`
                    : "OEM Extra Support proof (before Mark Delivered)"}
                  documents={documents}
                  unitSno={packUnits ? (u.sno || i + 1) : undefined}
                  onChanged={onSaved}
                />
              ))
          )}
          <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
            <h4 className="font-heading font-bold text-ink text-sm">Deal sheet</h4>
            <PrintDealSheetButton
              onPrint={async () => {
                try {
                  await downloadFile(
                    `/leads/${lead.leadId}/deal-sheet.pdf`,
                    `deal-sheet-${lead.leadId}.pdf`,
                  );
                } catch (e) {
                  toast.error(apiErrorMessage(e, "Could not print the deal sheet"));
                }
              }}
            />
          </div>
          <p className="text-[11px] text-ink-faint mt-1">Print, get the customer to sign, then upload the signed sheet{packUnits ? " for each unit" : ""}.</p>
          {(packUnits || [{ sno: 1 }]).map((u, i) => {
            const sno = u.sno || i + 1;
            return (
              <LeadDocsStrip
                key={`deal-${sno}`}
                leadId={lead.leadId}
                kinds={["deal_sheet"]}
                canUploadKinds={canUploadKyc ? ["deal_sheet"] : []}
                title={packUnits ? `Deal sheet · Unit ${sno}` : undefined}
                documents={documents}
                unitSno={packUnits ? sno : undefined}
                onChanged={onSaved}
              />
            );
          })}
        </div>
      )}
      {booked && (
        <div className="sm:col-span-2">
          <BookingConfirmSend leadId={lead.leadId} already={!!lead.whatsappBookingSentAt} onSent={onSaved} />
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------- Price Structure */
function PriceStructure({ lead, actions = {}, isOwner = false, onSaved, onRefresh, unitSno: unitSnoProp, onUnitSno, canEditUnitVehicle }) {
  const { isShowroomAdmin } = useAuth();
  const units = packUnitList(lead);
  const [unitSnoLocal, setUnitSnoLocal] = useState(unitSnoProp || 1);
  const unitSno = unitSnoProp || unitSnoLocal;
  const setUnitSno = onUnitSno || setUnitSnoLocal;
  const unitIdx = Math.max(0, unitSno - 1);
  const src = unitSource(lead, units ? units[unitIdx] : null, unitIdx);
  const unitPriced = !!(src.priceStructureSaved || (!unitIdx && actions.priceCompleted));
  const inactive = !actions.canPrice;
  const canReeditPrice = isOwner || isShowroomAdmin;
  const staffLocked = !canReeditPrice && unitPriced;
  const locked = inactive || staffLocked;
  const [priceDate, setPriceDate] = useState(unitBilledDate(src, lead) || lead.createdDate || todayISO());
  const [masterMsg, setMasterMsg] = useState("");
  const [form, setForm] = useState(() => {
    const f = {
      tcsApplicable: src.tcsApplicable || "No",
      finalExchangeValue: src.finalExchangeValue || 0,
      insuranceArrangedBy: src.insuranceArrangedBy === "self" ? "self" : "dealer",
    };
    CHARGE_FIELDS.forEach(([k]) => (f[k] = src[k] || 0));
    return f;
  });
  const [preview, setPreview] = useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  useEffect(() => {
    const next = unitSource(lead, units ? units[unitIdx] : null, unitIdx);
    const f = {
      tcsApplicable: next.tcsApplicable || "No",
      finalExchangeValue: next.finalExchangeValue || 0,
      insuranceArrangedBy: next.insuranceArrangedBy === "self" ? "self" : "dealer",
    };
    CHARGE_FIELDS.forEach(([k]) => (f[k] = next[k] || 0));
    setForm(f);
    setPriceDate(unitBilledDate(next, lead) || lead.createdDate || todayISO());
    // Reset when the selected pack unit changes, or when the owner moves this
    // file to another model / variant — otherwise the old vehicle's RTO and
    // insurance stayed in the form and were saved back.
  }, [lead.leadId, unitSno, src.interestedModel, src.variant]);

  // Ex-Showroom is locked to the OEM billed-day list. A saved figure that
  // already matches that list stays; any other amount yields to Price Master.
  // Do not read Unit 1's ex from the lead onto a later unit.
  useEffect(() => {
    let alive = true;
    const q = units ? { unit: unitSno } : undefined;
    get(`/leads/${lead.leadId}/price-preview`, q)
      .then((d) => {
        if (!alive) return;
        if (d?.found && d.priceStructure) {
          setForm((f) => ({ ...f, exShowroom: Number(d.priceStructure.exShowroom) || 0 }));
          const billed = d.asOf ? ` (OEM billed ${d.asOf})` : "";
          setMasterMsg(d.keptSavedEx
            ? `Unit ${unitSno} · ${d.model || ""} ${d.variant || ""}${billed} — Ex-Showroom is the price already on this file and cannot be edited.`
            : `Unit ${unitSno} · ${d.model || ""} ${d.variant || ""}${billed} — Ex-Showroom is the OEM billed-day list from Price Master and cannot be edited.`);
        } else {
          setMasterMsg(d?.message || "Price Master entry not found — select a valid model/variant.");
        }
      })
      .catch(() => { if (alive) setMasterMsg("Could not load Price Master for this vehicle."); });
    return () => { alive = false; };
  }, [lead.leadId, unitSno, src.interestedModel, src.variant]);

  const computePreview = useCallback(() => {
    const locked = Number(src.cxDemand || 0) || (Number(src.customerPayable || 0) > 0 ? Number(src.customerPayable) : 0);
    const offers = selectedSchemeOffers(src);
    const schemeSelected = Object.values(offers).some((n) => Number(n) > 0);
    post("/commercial/compute", {
      exShowroom: +form.exShowroom,
      model: src.interestedModel || lead.interestedModel || "",
      variant: src.variant || lead.variant || "",
      accessories: +form.accessoriesAmount, insurance: +form.insuranceAmount,
      insuranceArrangedBy: form.insuranceArrangedBy,
      registrationRto: +form.rto, fastag: +form.fastag, handlingCharges: +form.handlingCharges, trc: +form.trc,
      extendedWarranty: +form.extendedWarranty, otherCharges: +form.otherCharges,
      rsaAmc: +form.rsaAmc,
      tcsApplicable: form.tcsApplicable, finalExchangeValue: +form.finalExchangeValue,
      ...offers,
      additionalDiscount: src.additionalDiscount,
      benefitMode: schemeSelected ? "Full Benefit" : "No Benefit",
      cxDemand: locked,
      holdGross: !!src.useDealPrice && !lead.dealCancelled,
      dealCancelled: !!lead.dealCancelled,
      ...(Number(lead.dealFormat?.rto) > 0 || Number(lead.dealFormat?.insurance) > 0
        ? { listRto: Number(lead.dealFormat.rto) || 0, listInsurance: Number(lead.dealFormat.insurance) || 0 }
        : {}),
    }).then(setPreview);
  }, [form, src]);
  useEffect(() => { computePreview(); }, [computePreview]);

  const save = async () => {
    if (!priceDate) return toast.error("Price date is required");
    if (!(+form.exShowroom > 0)) return toast.error("Ex-Showroom from Price Master is required");
    try {
      await put(`/leads/${lead.leadId}/price-structure`, {
        exShowroom: +form.exShowroom, rto: +form.rto, insuranceAmount: +form.insuranceAmount,
        insuranceArrangedBy: form.insuranceArrangedBy === "self" ? "self" : "dealer",
        accessoriesAmount: +form.accessoriesAmount, handlingCharges: +form.handlingCharges, trc: +form.trc,
        fastag: +form.fastag, extendedWarranty: +form.extendedWarranty, otherCharges: +form.otherCharges,
        rsaAmc: +form.rsaAmc,
        tcsApplicable: form.tcsApplicable, finalExchangeValue: +form.finalExchangeValue,
        ...(units ? { unitSno } : {}),
      });
      toast.success(units
        ? `Unit ${unitSno} price saved — fill its Scheme next`
        : "Price structure saved — continue with Scheme");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Price save failed"));
    }
  };

  return (
    <div>
      {units && (
        <div className="text-sm font-semibold text-ink mb-3 flex flex-wrap items-center gap-2" data-testid="price-unit-heading">
          <span>Price Structure · Unit {unitSno}</span>
          <UnitVehicleEdit
            leadId={lead.leadId}
            sno={unitSno}
            model={src.interestedModel || ""}
            variant={src.variant || ""}
            canEdit={typeof canEditUnitVehicle === "function"
              ? canEditUnitVehicle(units[unitIdx] || {}, unitSno)
              : !!canEditUnitVehicle}
            onSaved={onRefresh || onSaved}
          />
          {Number(src.customerPayable) > 0 ? <span>· {inr(src.customerPayable)}</span> : null}
        </div>
      )}
      {inactive && <StepLock text="This lead is not Active — price structure is read-only." />}
      {!inactive && staffLocked && <StepLock text="Price structure is saved. Only the owner or Showroom Admin can edit a completed step." />}
      {masterMsg && <p className="text-xs text-ink-soft mb-3" data-testid="exshowroom-lock-note">{masterMsg}</p>}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
        <Field label="Price Date"><Input data-testid="price-date" type="date" value={priceDate} onChange={(e) => setPriceDate(e.target.value)} disabled={locked} /></Field>
        {CHARGE_FIELDS.map(([k, label]) => (
          <Field key={k} label={label}>
            <Input
              data-testid={`price-${k}`}
              type="number"
              value={form[k]}
              onChange={set(k)}
              disabled={locked || k === "exShowroom"}
              readOnly={k === "exShowroom"}
            />
          </Field>
        ))}
        <Field label="Insurance arranged by">
          <Select
            data-testid="price-insuranceArrangedBy"
            value={form.insuranceArrangedBy}
            onChange={set("insuranceArrangedBy")}
            disabled={locked}
          >
            <option value="dealer">Dealer</option>
            <option value="self">Self (customer)</option>
          </Select>
        </Field>
        <Field label="Final Exchange Value"><Input type="number" value={form.finalExchangeValue} onChange={set("finalExchangeValue")} disabled={locked} /></Field>
        <Field label="TCS (auto)">
          <Input
            data-testid="price-tcs-auto"
            value={preview && preview.tcs > 0
              ? `Yes · ${inr(preview.tcs)} (1% of after-discount price)`
              : "No — charged at 1% only when after-discount price exceeds ₹10,00,000"}
            disabled
            readOnly
          />
        </Field>
      </div>
      {form.insuranceArrangedBy === "self" && (
        <p className="text-xs text-ink-soft mt-2" data-testid="insurance-self-note">
          Self insurance: premium is not added to customer outstanding, and there is no dealer insurance payout earning.
        </p>
      )}
      {preview && (
        <Card className="p-4 mt-4 bg-cobalt-tint/40 border-cobalt/20">
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-center">
            <Prev label="Gross Vehicle Cost" v={preview.grossVehicleCost} />
            {Number(preview.rtoInsuranceHeldInGross) > 0 && (
              <p className="col-span-2 sm:col-span-4 text-[11px] text-ink-faint" data-testid="price-rto-held-in-gross">
                RTO and insurance are {inr(preview.rtoInsuranceHeldInGross)} below list. Gross is not reduced.
              </p>
            )}
            <Prev label="TCS" v={preview.tcs} />
            <Prev label="Additional (Dealer)" v={preview.additionalDiscount} />
            <Prev label="Customer Payable" v={preview.customerPayable} highlight />
          </div>
          {Number(preview.extraIncomeFromCustomer) > 0 && (
            <p className="text-xs text-ink-soft mt-3 text-center" data-testid="price-extra-from-customer">
              Extra from customer {inr(preview.extraIncomeFromCustomer)} stays dealer income. Payable does not fall, and this is not excess received.
            </p>
          )}
        </Card>
      )}
      <div className="flex justify-end mt-4">
        <Button data-testid="save-price-btn" onClick={save} disabled={locked}>Save Price Structure</Button>
      </div>
    </div>
  );
}

function Prev({ label, v, highlight }) {
  return (
    <div>
      <div className="text-[11px] text-ink-faint uppercase tracking-wide">{label}</div>
      <div className={`font-mono font-bold ${highlight ? "text-cobalt text-lg" : "text-ink"}`}>{inr(v)}</div>
    </div>
  );
}

/* -------------------------------------------------- Scheme */
export function SchemeTab({ lead, c, actions = {}, isOwner = false, masters, onSaved, onRefresh, unitSno: unitSnoProp, onUnitSno, documents = [] }) {
  const units = packUnitList(lead);
  const [unitSnoLocal, setUnitSnoLocal] = useState(unitSnoProp || 1);
  const unitSno = unitSnoProp || unitSnoLocal;
  const setUnitSno = onUnitSno || setUnitSnoLocal;
  const unitIdx = Math.max(0, unitSno - 1);
  const src = unitSource(lead, units ? units[unitIdx] : null, unitIdx);
  const unitSchemed = !!(src.schemeAllocationExplicit
    || (src.benefitPassedBreakup && String(src.benefitPassedBreakup) !== "{}")
    || (!unitIdx && actions.schemeCompleted));
  const inactive = !actions.canScheme;
  const staffLocked = !isOwner && unitSchemed;
  const locked = inactive || staffLocked;
  const [rules, setRules] = useState(null);
  const [schemeDate, setSchemeDate] = useState(unitBilledDate(src, lead) || todayISO());
  const [extraUnits, setExtraUnits] = useState(() => (units ? [unitSno] : []));
  const [form, setForm] = useState(() => ({
    oemExtraSupportReceived: src.oemExtraSupportReceived || 0,
    oemExtraSupportPassed: src.oemExtraSupportPassed || 0,
    additionalDiscount: src.additionalDiscount || 0,
  }));
  const parseBreakup = (raw) => {
    try { return raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : {}; }
    catch { return {}; }
  };
  const [breakup, setBreakup] = useState(() => parseBreakup(src.benefitPassedBreakup));
  const [usedMap, setUsedMap] = useState(() => {
    try {
      if (src.schemeComponentsUsed) {
        return typeof src.schemeComponentsUsed === "string"
          ? JSON.parse(src.schemeComponentsUsed) : src.schemeComponentsUsed;
      }
    } catch { /* ignore */ }
    const inferred = {};
    Object.entries(parseBreakup(src.benefitPassedBreakup)).forEach(([k, v]) => {
      inferred[k] = Number(v) > 0;
    });
    return inferred;
  });

  const unitSoldDate = String((units && units[unitIdx] && units[unitIdx].soldDate) || src.soldDate || "").slice(0, 10);
  useEffect(() => {
    const next = unitSource(lead, units ? units[unitIdx] : null, unitIdx);
    setSchemeDate(unitBilledDate(next, lead) || todayISO());
    const already = (units || [])
      .map((u, i) => (Number(u?.oemExtraSupportReceived) > 0 ? i + 1 : 0))
      .filter(Boolean);
    setExtraUnits(units ? Array.from(new Set([unitSno, ...already])) : []);
    setForm({
      oemExtraSupportReceived: next.oemExtraSupportReceived || 0,
      oemExtraSupportPassed: next.oemExtraSupportPassed || 0,
      additionalDiscount: next.additionalDiscount || 0,
    });
    setBreakup(parseBreakup(next.benefitPassedBreakup));
    try {
      if (next.schemeComponentsUsed) {
        setUsedMap(typeof next.schemeComponentsUsed === "string"
          ? JSON.parse(next.schemeComponentsUsed) : next.schemeComponentsUsed);
        return;
      }
    } catch { /* ignore */ }
    const inferred = {};
    Object.entries(parseBreakup(next.benefitPassedBreakup)).forEach(([k, v]) => {
      inferred[k] = Number(v) > 0;
    });
    setUsedMap(inferred);
    // Billed date drives scheme month per pack unit; a model / variant change
    // brings different scheme pools. Additional follows a price save: a lower
    // RTO / insurance shrinks it, and this form must not save the old figure.
  }, [lead.leadId, unitSno, lead.schemeAsOf, lead.bookingDate, unitSoldDate, src.interestedModel, src.variant, src.additionalDiscount]);
  useEffect(() => {
    if (!lead.leadId || !schemeDate) return;
    get(`/leads/${lead.leadId}/scheme-rules`, { on: schemeDate, ...(units ? { unit: unitSno } : {}) })
      .then(setRules)
      .catch(() => setRules({ rules: {} }));
  }, [lead.leadId, schemeDate, unitSno, unitSoldDate, src.interestedModel, src.variant]);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const r = rules?.rules || {};
  const entitlements = rules?.entitlements || [];

  // Eligible components from Scheme Master only — same card for every component.
  // Eligibility ≠ assignment: default Use Scheme = No, Customer Benefit = 0.
  const components = [];
  SCHEME_FIELDS.forEach(([k, label]) => {
    if (k === "additionalDiscount") return;
    const rule = r[k];
    if (!rule || !rule.allowed) return;
    const avail = rule.schemeAvailable || rule.maxAmount || 0;
    if (!(avail > 0)) return;
    components.push({
      key: k, label,
      available: avail,
      oemShare: rule.oemShare ?? rule.companyShare ?? 0,
      dealerShare: rule.dealerFundedShare ?? rule.dealerShare ?? 0,
    });
  });
  entitlements.forEach((e) => {
    components.push({
      key: e.key, label: e.label,
      available: e.schemeAvailable ?? e.totalBenefit ?? 0,
      oemShare: e.oemShare ?? e.companyShare ?? 0,
      dealerShare: e.dealerFundedShare ?? e.dealerShare ?? 0,
    });
  });

  const hiddenFields = SCHEME_FIELDS.filter(([k]) => k !== "additionalDiscount" && r[k] && !r[k].allowed);

  const setUsed = (key, yes) => {
    setUsedMap((u) => ({ ...u, [key]: yes }));
    if (!yes) {
      setBreakup((b) => ({ ...b, [key]: 0 }));
    } else {
      // Do NOT auto-fill full available — dealer must enter Customer Benefit.
      setBreakup((b) => ({ ...b, [key]: b[key] !== undefined && b[key] !== "" ? b[key] : 0 }));
    }
  };

  const setCb = (key, avail) => (e) => {
    const raw = e.target.value;
    setUsedMap((u) => ({ ...u, [key]: true }));
    if (raw === "") {
      setBreakup((b) => ({ ...b, [key]: "" }));
      return;
    }
    const n = Math.max(0, Math.min(+raw || 0, avail));
    setBreakup((b) => ({ ...b, [key]: n }));
  };

  const save = async () => {
    const clean = {};
    const usedClean = {};
    components.forEach((comp) => {
      const isUsed = !!usedMap[comp.key];
      usedClean[comp.key] = isUsed;
      if (!isUsed) clean[comp.key] = 0;
      else clean[comp.key] = Math.max(0, Math.min(+(breakup[comp.key] ?? 0) || 0, comp.available));
    });
    const payload = {
      // Benefit Mode removed from UI — backend stores Partial for compatibility.
      benefitMode: "Partial Benefit",
      schemeDate,
      oemExtraSupportReceived: +form.oemExtraSupportReceived || 0,
      oemExtraSupportPassed: 0,
      additionalDiscount: +form.additionalDiscount || 0,
      // Offer pools are filled by the backend from Scheme Master on explicit save.
      consumerDiscount: 0, exchangeBonus: 0, loyaltyBonus: 0, referralBonus: 0, dsaDiscount: 0,
      benefitPassedBreakup: JSON.stringify(clean),
      schemeComponentsUsed: JSON.stringify(usedClean),
      customerBenefitPassed: Object.values(clean).reduce((s, v) => s + (+v || 0), 0),
    };
    if (!schemeDate) return toast.error("Scheme date is required");
    const extraErr = extraSupportReady(form.oemExtraSupportReceived, {}, documents);
    if (extraErr) return toast.error(extraErr);
    if (units && Number(form.oemExtraSupportReceived) > 0 && !extraUnits.length) {
      return toast.error("Select which pack units this Extra Support claim applies to");
    }
    try {
      // Only rewrite bookingDate after a real booking — never invent a booking via date alone.
      // Pack units keep their own billed / scheme date; do not collapse the order onto one date.
      const alreadyBooked = Boolean(lead.bookingId || lead.bookingDate
        || ["booked", "finance process", "delivered"].includes(String(lead.currentStatus || "").toLowerCase()));
      if (!units && alreadyBooked && schemeDate !== (lead.bookingDate || "")) {
        await put(`/leads/${lead.leadId}`, { bookingDate: schemeDate });
      }
      await put(`/leads/${lead.leadId}/scheme`, units
        ? { ...payload, unitSno, extraApplyUnitSnos: extraUnits }
        : payload);
      toast.success(units
        ? `Unit ${unitSno} scheme saved`
        : "Scheme updated — continue with Payments");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Scheme validation failed"));
    }
  };

  // Live preview totals from local decisions (backend remains SSOT on save).
  // Use=No ⇒ full opt-out (no CB / retained / OEM claim). Use=Yes ⇒ company-kept retained.
  const previewCb = components.reduce((s, comp) => {
    if (!usedMap[comp.key]) return s;
    return s + Math.max(0, Math.min(+(breakup[comp.key] ?? 0) || 0, comp.available));
  }, 0);
  const previewAvail = components.reduce((s, comp) => s + comp.available, 0);
  const previewRetained = components.reduce((s, comp) => {
    if (!usedMap[comp.key]) return s;
    const cb = Math.max(0, Math.min(+(breakup[comp.key] ?? 0) || 0, comp.available));
    return s + companyKeptRetained(comp.oemShare, cb);
  }, 0);
  const previewOem = components.reduce((s, comp) => (usedMap[comp.key] ? s + comp.oemShare : s), 0);
  const previewFunded = components.reduce((s, comp) => {
    if (!usedMap[comp.key]) return s;
    const cb = Math.max(0, Math.min(+(breakup[comp.key] ?? 0) || 0, comp.available));
    return s + Math.max(0, Math.min(comp.dealerShare, Math.max(0, cb - comp.oemShare)));
  }, 0);

  // OEM Extra Support: Received = full OEM claim. Customer discount lives only
  // in Additional (Dealer). Retained = full Received → earnings.
  const oemRecv = Math.max(0, +form.oemExtraSupportReceived || 0);
  const dealLocked = Number(src.cxDemand || src.budget) > 0 && !!src.useDealPrice;
  const unitPayable = Number(src.customerPayable) || 0;
  const oemRetained = oemRecv;
  const previewOemTotal = previewOem + oemRecv;

  return (
    <div>
      {units && (
        <p className="text-sm font-semibold text-ink mb-3" data-testid="scheme-unit-heading">
          Scheme · Unit {unitSno}
          {src.interestedModel ? ` · ${src.interestedModel}` : ""}
          {src.variant ? ` ${src.variant}` : ""}
          {unitPayable > 0 ? ` · ${inr(unitPayable)}` : ""}
        </p>
      )}
      <OemClaimStrip leadId={lead.leadId} unitSno={units ? unitSno : undefined} />
      {inactive && <StepLock text="This lead is not Active — scheme is read-only." />}
      {!inactive && staffLocked && <StepLock text="Scheme is saved. Only the owner can edit a completed step." />}
      {rules && (
        <div className="text-xs text-ink-soft mb-3" data-testid="scheme-month-note">
          Scheme Master · <span className="font-semibold text-ink">{rules.model} {rules.variant}</span> · {rules.schemeMonth}
          <span className="text-ink-faint"> — eligible components only; dealer assigns each scheme</span>
          {components.length === 0 && <span className="text-amber-700"> — no scheme components for this model/variant this month</span>}
        </div>
      )}
      <SchemeCircularPic circular={rules?.circular} />

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-2">
        <Field label={unitSoldDate ? "Billed date" : "Scheme Date"}>
          <Input data-testid="scheme-date" type="date" value={schemeDate} onChange={(e) => setSchemeDate(e.target.value)} disabled={locked || !!unitSoldDate} />
          <p className="text-[11px] text-ink-faint mt-1">
            {unitSoldDate
              ? "This unit’s OEM billed date picks the Scheme Master month. Oct Turbo has no circular — Loyalty does not apply."
              : "Defaults to this unit’s billed date so Sept and Oct units load different Scheme Master months."}
          </p>
        </Field>
        <Field label="OEM Extra Support Received">
          <Input data-testid="oem-extra-received" type="number" value={form.oemExtraSupportReceived}
            onChange={set("oemExtraSupportReceived")} disabled={locked} />
        </Field>
        <Field label="Additional (Dealer)">
          <Input data-testid="scheme-additionalDiscount" type="number" value={form.additionalDiscount}
            onChange={set("additionalDiscount")}
            disabled={locked || (!isOwner && dealLocked)}
            readOnly={!isOwner && dealLocked} />
        </Field>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 mb-4 text-sm" data-testid="oem-extra-support-preview">
        <div>
          <div className="text-[11px] text-ink-faint uppercase">OEM Extra Claim (full Received)</div>
          <div className="font-mono text-amber-700" data-testid="oem-extra-claim">{inr(oemRecv)}</div>
        </div>
        {isOwner && (
          <div>
            <div className="text-[11px] text-ink-faint uppercase">OEM Extra Retained (earnings)</div>
            <div className="font-mono text-emerald-700" data-testid="oem-extra-retained">{inr(oemRetained)}</div>
          </div>
        )}
        <div className="text-[11px] text-ink-faint self-end">
          {dealLocked && !isOwner
            ? "Additional is set so payable matches Cx Demand. Scheme dealer share is unchanged. Extra Received is a claim only."
            : dealLocked && isOwner
            ? "Owner can set Additional (Dealer). Cx Demand / payable recuts so the discount sticks. Extra Received is a claim only."
            : "Additional (Dealer) is the customer discount. OEM Extra Received is a claim only — it is not passed to the customer."}
        </div>
      </div>
      {units && Number(form.oemExtraSupportReceived) > 0 && (
        <div className="mb-4 p-3 rounded-md border border-amber-200 bg-amber-50/60" data-testid="scheme-extra-units">
          <div className="text-xs font-semibold text-ink mb-1">Apply this Extra Support claim to units</div>
          <p className="text-[11px] text-ink-faint mb-2">
            The OEM debit note is a total against a number of vehicles. Tick only those units — it will not attach to the whole pack.
          </p>
          <div className="flex flex-wrap gap-3">
            {units.map((u, i) => {
              const sno = i + 1;
              const checked = extraUnits.includes(sno);
              const ch = String(u?.chassisNumber || "").trim();
              return (
                <label key={sno} className="flex items-center gap-1.5 text-sm">
                  <input type="checkbox" data-testid={`scheme-extra-unit-${sno}`}
                    checked={checked} disabled={locked}
                    onChange={() => setExtraUnits((cur) => (
                      checked ? cur.filter((n) => n !== sno) : [...cur, sno].sort((a, b) => a - b)
                    ))} />
                  Unit {sno}{u?.model ? ` · ${u.model}` : ""}{ch ? ` · ${ch}` : ""}
                </label>
              );
            })}
          </div>
        </div>
      )}
      {hiddenFields.length > 0 && (
        <div className="text-[11px] text-ink-faint mb-3" data-testid="scheme-unavailable-note">
          Not available for this model/variant: {hiddenFields.map(([, l]) => l).join(", ")}
        </div>
      )}

      <div className="text-xs font-semibold text-ink mb-2">
        Scheme allocation — Scheme Master sets eligibility; dealer decides Use Scheme and Customer Benefit
      </div>
      <div className="space-y-3" data-testid="scheme-components">
        {components.map((comp) => {
          const isUsed = !!usedMap[comp.key];
          const cb = !isUsed ? 0 : Math.max(0, Math.min(+(breakup[comp.key] ?? 0) || 0, comp.available));
          // Live local math while editing so Use=No never shows a stale OEM claim.
          const retained = isUsed ? companyKeptRetained(comp.oemShare, cb) : 0;
          const oemClaim = isUsed ? comp.oemShare : 0;
          return (
            <Card key={comp.key} className="p-4 bg-zinc-50/80 border-line" data-testid={`scheme-component-${comp.key}`}>
              <div className="text-sm font-semibold text-ink mb-3">{comp.label}</div>
              <div className={`grid gap-3 text-sm mb-3 ${isOwner ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1"}`}>
                <div>
                  <div className="text-[11px] text-ink-faint uppercase">Available</div>
                  <div className="font-mono" data-testid={`avail-${comp.key}`}>{inr(comp.available)}</div>
                </div>
                {isOwner && (
                  <>
                    <div>
                      <div className="text-[11px] text-ink-faint uppercase">OEM Share</div>
                      <div className="font-mono">{inr(comp.oemShare)}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-ink-faint uppercase">Dealer Share</div>
                      <div className="font-mono">{inr(comp.dealerShare)}</div>
                    </div>
                  </>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-3 mb-3" data-testid={`use-scheme-${comp.key}`}>
                <div className="text-[11px] text-ink-faint uppercase min-w-[6.5rem]">Use this scheme?</div>
                <label className="flex items-center gap-1.5 text-sm">
                  <input type="radio" name={`use-${comp.key}`} data-testid={`use-no-${comp.key}`}
                    checked={!isUsed} disabled={locked}
                    onChange={() => setUsed(comp.key, false)} />
                  No
                </label>
                <label className="flex items-center gap-1.5 text-sm">
                  <input type="radio" name={`use-${comp.key}`} data-testid={`use-yes-${comp.key}`}
                    checked={isUsed} disabled={locked}
                    onChange={() => setUsed(comp.key, true)} />
                  Yes
                </label>
              </div>
              <div className={`grid gap-3 text-sm ${isOwner ? "grid-cols-1 sm:grid-cols-3" : "grid-cols-1"}`}>
                {isUsed ? (
                  <Field label="Customer Benefit">
                    <Input data-testid={`breakup-${comp.key}`} type="number" min={0} max={comp.available}
                      value={breakup[comp.key] ?? 0}
                      onChange={setCb(comp.key, comp.available)}
                      disabled={locked} />
                  </Field>
                ) : (
                  <div>
                    <div className="text-[11px] text-ink-faint uppercase">Customer Benefit</div>
                    <div className="font-mono" data-testid={`breakup-${comp.key}`}>{inr(0)}</div>
                  </div>
                )}
                {isOwner && (
                  <>
                    <div>
                      <div className="text-[11px] text-ink-faint uppercase">Dealer Retained</div>
                      <div className="font-mono font-semibold text-emerald-700" data-testid={`retained-${comp.key}`}>{inr(retained)}</div>
                    </div>
                    <div>
                      <div className="text-[11px] text-ink-faint uppercase">OEM Claim</div>
                      <div className="font-mono text-amber-700" data-testid={`oem-claim-${comp.key}`}>{inr(oemClaim)}</div>
                    </div>
                  </>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      <Card className="p-4 mt-4 bg-amber-50/50 border-amber-200" data-testid="scheme-allocation-summary">
        <div className={`grid gap-3 text-center ${isOwner ? "grid-cols-2 sm:grid-cols-3 lg:grid-cols-5" : "grid-cols-2"}`}>
          <Prev label="Customer Benefit" v={previewCb} />
          {isOwner && <Prev label="Dealer Scheme Retained" v={previewRetained} />}
          {isOwner && <Prev label="OEM Claimable" v={previewOemTotal} />}
          {isOwner && <Prev label="Dealer-Funded Benefit" v={previewFunded} />}
          <Prev label="Scheme Available" v={previewAvail} />
        </div>
        <div className="text-[11px] text-ink-faint text-center mt-2">
          Summary follows Use Scheme = Yes only. Save to persist on the lead.
        </div>
      </Card>
      {Number(form.oemExtraSupportReceived) > 0 && (
        <div className="mt-4">
          <LeadDocsStrip
            leadId={lead.leadId}
            kinds={["oem_extra_support"]}
            canUploadKinds={["oem_extra_support"]}
            title={units
              ? `OEM Extra Support proof · Unit ${unitSno} (required before Mark Delivered)`
              : "OEM Extra Support proof (required before Mark Delivered)"}
            documents={documents}
            unitSno={units ? unitSno : undefined}
            onChanged={onRefresh || onSaved}
          />
        </div>
      )}
      {isOwner && unitIdx === 0 && <ExtraIncomeCard lead={lead} locked={locked} onSaved={onRefresh || onSaved} />}
      <div className="flex justify-end mt-4"><Button data-testid="save-scheme-btn" onClick={save} disabled={locked}>Update Scheme</Button></div>
    </div>
  );
}

const EXTRA_INCOME_FIELDS = [
  ["documentationIncome", "Documentation"], ["warrantyIncome", "Warranty"],
  ["rsaIncome", "RSA"], ["referralIncome", "Referral"],
  ["otherIncome", "Other Income"],
  ["customerInsuranceBenefitPassed", "Cust. Ins. Benefit Passed (from scheme alloc; not earnings)"],
  ["financeIncentive", "Finance Incentive"], ["accessoriesMargin", "Accessories Margin"],
  ["exchangeMargin", "Exchange Margin"], ["campaignIncentive", "Campaign Incentive"],
];
function ExtraIncomeCard({ lead, locked, onSaved }) {
  const [form, setForm] = useState(() => {
    const f = {};
    EXTRA_INCOME_FIELDS.forEach(([k]) => (f[k] = lead[k] || 0));
    return f;
  });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  // customerInsuranceBenefitPassed is customer discount memo — exclude from earnings total.
  const total = EXTRA_INCOME_FIELDS.reduce(
    (s, [k]) => s + (k === "customerInsuranceBenefitPassed" ? 0 : (Number(form[k]) || 0)), 0);
  const save = async () => {
    try {
      const payload = {};
      EXTRA_INCOME_FIELDS.forEach(([k]) => (payload[k] = +form[k] || 0));
      await put(`/leads/${lead.leadId}/extra-income`, payload);
      toast.success("Dealer extra income saved");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Save failed"));
    }
  };
  return (
    <Card className="p-4 mt-4 bg-emerald-50/40 border-emerald-200" data-testid="extra-income-card">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-2">
        <div className="text-xs font-semibold text-ink">Dealer Extra Income (folds into Dealer Earnings)</div>
        <div className="text-xs text-ink-soft">Total <span className="font-mono font-semibold text-emerald-700">{inr(total)}</span></div>
      </div>
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        {EXTRA_INCOME_FIELDS.map(([k, label]) => (
          <Field key={k} label={label}>
            <Input data-testid={`extra-${k}`} type="number" value={form[k]} onChange={set(k)} disabled={locked} />
          </Field>
        ))}
      </div>
      <div className="flex justify-end mt-3">
        <Button variant="secondary" data-testid="save-extra-income-btn" onClick={save} disabled={locked} className="!py-1 !px-3 text-xs">Save Extra Income</Button>
      </div>
    </Card>
  );
}

/* -------------------------------------------------- Payments */
export function receiptPaymentModes(masters) {
  const raw = Array.isArray(masters?.paymentModes) && masters.paymentModes.length
    ? masters.paymentModes
    : ["Cash", "UPI", "Cheque", "NEFT", "Finance"];
  if (raw.some((m) => String(m).toLowerCase() === "finance")) return raw;
  return [...raw, "Finance"];
}

function unitPaymentLine(u, i = 0) {
  const sno = u?.sno || i + 1;
  const payable = Number(u?.customerPayable || 0);
  const received = Number(u?.totalReceived || 0);
  const outstanding = u?.customerOutstanding != null
    ? Number(u.customerOutstanding)
    : Math.max(0, payable - received);
  return { sno, payable, received, outstanding, model: u?.model || "", variant: u?.variant || "" };
}

export function PaymentsTab({ lead, actions = {}, payments, masters, isOwner = false, isMoneyDesk = false, financeFile = null, unitSno, onSaved }) {
  const { isExecutive } = useAuth();
  const units = packUnitList(lead);
  const [form, setForm] = useState({ amount: "", paymentMode: "Cash", paymentReference: "", narration: "", financerName: "", financeFileNumber: "", date: todayISO() });
  const [paySnos, setPaySnos] = useState(() => (unitSno ? [unitSno] : (units ? units.map((u, i) => u.sno || i + 1) : [])));
  const [allocation, setAllocation] = useState("club");
  const [shortfallOpen, setShortfallOpen] = useState(false);
  const [shortfallBusy, setShortfallBusy] = useState(false);
  const [shortfallAmount, setShortfallAmount] = useState("");
  const [shortfallReason, setShortfallReason] = useState("");
  const [shortfallMode, setShortfallMode] = useState("customer");
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const isFinance = form.paymentMode === "Finance";
  const locked = isFinance ? !actions.canFinanceReceipt : !actions.canPayment;
  const paymentModes = receiptPaymentModes(masters);
  const packPayable = +(lead.customerPayable || 0);
  const packReceived = +(lead.totalReceived || 0);
  const packRoom = Math.max(0, packPayable - packReceived);
  const unitLines = (units || []).map((u, i) => unitPaymentLine(u, i));
  const selectedLines = unitLines.filter((u) => paySnos.includes(u.sno));
  const selectedRoom = selectedLines.reduce((s, u) => s + Math.max(0, u.outstanding), 0);
  const excess = +(lead.excessReceived || 0);
  const refunded = +(lead.refundedAmount || 0);
  const dealCancelled = !!lead.dealCancelled;
  const [refundPos, setRefundPos] = useState(null);
  useEffect(() => {
    if (!dealCancelled || excess <= 0) {
      setRefundPos(null);
      return undefined;
    }
    let live = true;
    get(`/leads/${lead.leadId}/refund-position`).then((p) => { if (live) setRefundPos(p); }).catch(() => {});
    return () => { live = false; };
  }, [dealCancelled, excess, lead.leadId, refunded]);
  const doHeld = Number(refundPos?.doHeld || 0);
  const customerHeld = refundPos ? Number(refundPos.customerHeld || 0) : excess;
  const cashRemaining = Number(financeFile?.fileOutstanding) || 0;
  const taCovered = Number(financeFile?.taCoveredAmount) || 0;
  const fileRemaining = Number.isFinite(Number(financeFile?.effectiveOutstanding))
    ? Number(financeFile.effectiveOutstanding)
    : Math.max(0, cashRemaining - taCovered);
  const canMoveShortfall = isMoneyDesk && financeFile?.fileNumber && fileRemaining > 0.01 && financeFile.status !== "Received";
  const add = async (allowExcess = false) => {
    if (!form.amount || +form.amount <= 0) return toast.error("Enter a valid amount");
    if (!form.date) return toast.error("Payment date is required");
    // The backend requires a financer on Finance receipts (it is what resolves/creates the
    // finance file). Ask for it here so staff get a clear prompt instead of a raw 422.
    if (isFinance && !form.financerName) return toast.error("Select a Financer for a Finance receipt");
    if (paymentRefRequired(form.paymentMode, form.amount) && !String(form.paymentReference || "").trim()) {
      return toast.error(`Enter the ${paymentRefLabel(form.paymentMode).toLowerCase()}`);
    }
    try {
      const body = { ...form, amount: +form.amount, allowExcess };
      if (units) {
        const snos = paySnos.length ? paySnos : [units[0]?.sno || 1];
        if (allocation === "separate" && snos.length !== 1) {
          toast.error("Separate payment must tick one unit.");
          return undefined;
        }
        body.unitSnos = snos;
        body.unitSno = snos[0];
        body.allocation = allocation === "separate" || snos.length === 1 ? "separate" : "club";
      }
      const saved = await post(`/leads/${lead.leadId}/payments`, body);
      const file = saved?.financeFileNumber ? ` · Finance File ${saved.financeFileNumber}` : "";
      toast.success(`Receipt added · ${inr(+form.amount)}${file}`);
      setForm({ amount: "", paymentMode: "Cash", paymentReference: "", narration: "", financerName: "", financeFileNumber: "", date: todayISO() });
      onSaved();
    } catch (e) {
      const detail = apiErrorMessage(e, "Could not add receipt");
      // Over-payment is allowed, but only once staff confirm it is deliberate.
      if (!allowExcess && /excess payment/i.test(detail)) {
        if (window.confirm(`${detail}\n\nRecord ₹${+form.amount} anyway and hold the surplus as excess?`)) {
          return add(true);
        }
        return undefined;
      }
      toast.error(detail);
    }
    return undefined;
  };
  const remove = async (p) => {
    const label = p.entryType === "Refund" ? "refund"
      : p.entryType === "DoReverse" ? "DO reverse"
      : p.entryType === "FinanceShortfall" ? "finance shortfall"
      : "receipt";
    if (!window.confirm(`Permanently delete ${label} ${p.receiptNumber} (${inr(p.amount)})? This cannot be undone. Lead totals will be recalculated.`)) return;
    try {
      await del(`/payments/${p.receiptNumber}`);
      toast.success(`${p.receiptNumber} deleted`);
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Delete failed"));
    }
  };
  const openShortfall = () => {
    setShortfallAmount(String(fileRemaining || ""));
    setShortfallReason("");
    setShortfallMode("customer");
    setShortfallOpen(true);
  };
  const submitShortfall = async () => {
    if (shortfallBusy || !financeFile?.fileNumber) return;
    if (!shortfallAmount || +shortfallAmount <= 0) return toast.error("Enter a valid amount");
    if (+shortfallAmount > fileRemaining + 0.01) return toast.error(`At most ${inr(fileRemaining)} is still open on the finance file`);
    if (shortfallMode === "finance" && !(shortfallReason || "").trim()) {
      return toast.error("Reason is required when settling in finance");
    }
    setShortfallBusy(true);
    try {
      const r = await post(`/finance/${encodeURIComponent(financeFile.fileNumber)}/settle`, {
        amount: +shortfallAmount, reason: shortfallReason, mode: shortfallMode,
        date: todayISO(),
      });
      if (shortfallMode === "finance") {
        toast.success(`Settled ${inr(+shortfallAmount)} in finance without charging customer`);
      } else {
        toast.success(`Moved ${inr(+shortfallAmount)} to customer collectable`
          + (r?.customerOutstanding != null ? ` · OS ${inr(r.customerOutstanding)}` : ""));
      }
      setShortfallOpen(false);
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not settle remaining"));
    } finally {
      setShortfallBusy(false);
    }
  };
  return (
    <div>
      {locked && (
        <StepLock text={
          isFinance
            ? "This lead is archived — no receipts allowed."
            : isExecutive && !actions.isBooked
              ? "Convert this lead to a booking before posting customer payments."
              : "This lead is not Active — only Finance receipts are allowed."
        } />
      )}
      {canMoveShortfall && (
        <Card className="p-4 mb-4 border-indigo-200 bg-indigo-50/50" data-testid="finance-shortfall-panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-ink">
                Finance file open: <span className="font-mono text-red-600">{inr(fileRemaining)}</span>
              </div>
              <div className="text-xs text-ink-soft mt-0.5">
                {financeFile.fileNumber} · {financeFile.financer || "—"}
                {taCovered > 0.01 ? ` · TA covered ${inr(taCovered)}` : ""}
                {" — "}settle leftover: recover from customer or close in finance.
              </div>
            </div>
            <Button variant="secondary" data-testid="payments-to-customer-btn" onClick={openShortfall}>
              Settle remaining
            </Button>
          </div>
          {shortfallOpen && (
            <div className="mt-4 pt-4 border-t border-indigo-200 space-y-3">
              <div className="flex flex-wrap gap-3 text-sm">
                <label className="flex items-center gap-2">
                  <input type="radio" name="ld-settle-mode" checked={shortfallMode === "customer"}
                    onChange={() => setShortfallMode("customer")} disabled={shortfallBusy} />
                  Recover from customer
                </label>
                <label className="flex items-center gap-2">
                  <input type="radio" name="ld-settle-mode" checked={shortfallMode === "finance"}
                    data-testid="payments-settle-mode-finance"
                    onChange={() => setShortfallMode("finance")} disabled={shortfallBusy} />
                  Settle in finance
                </label>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 items-end">
                <Field label="Amount (₹)">
                  <Input data-testid="payments-shortfall-amount" type="number" value={shortfallAmount}
                    onChange={(e) => setShortfallAmount(e.target.value)} disabled={shortfallBusy} />
                </Field>
                <Field label={shortfallMode === "finance" ? "Reason (required)" : "Reason"}>
                  <Input data-testid="payments-shortfall-reason" value={shortfallReason}
                    onChange={(e) => setShortfallReason(e.target.value)} disabled={shortfallBusy} />
                </Field>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={() => setShortfallOpen(false)} disabled={shortfallBusy}>Cancel</Button>
                  <Button data-testid="payments-shortfall-save" onClick={submitShortfall} disabled={shortfallBusy}>
                    {shortfallBusy ? "Saving…" : (shortfallMode === "finance" ? "Settle in finance" : "Move to customer")}
                  </Button>
                </div>
              </div>
            </div>
          )}
        </Card>
      )}
      {(excess > 0 || refunded > 0) && (
        <Card className="p-4 mb-4 border-amber-200 bg-amber-50/60" data-testid="excess-panel">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="text-sm font-semibold text-ink">
                {dealCancelled ? "Refundable to customer: " : "Excess held: "}
                <span className="font-mono text-amber-700">{inr(excess)}</span>
              </div>
              <div className="text-xs text-ink-soft mt-0.5">
                {refunded > 0 ? `${inr(refunded)} already refunded · ` : ""}
                {dealCancelled
                  ? (doHeld > 0.01
                    ? `Customer money ${inr(customerHeld)} can be refunded by cash or bank. Finance DO ${inr(doHeld)} is reversed on the finance file, not paid out as cash.`
                    : "This lead was cancelled, so there is no vehicle to set this against — the whole balance belongs to the customer.")
                  : "Money collected above Customer Payable. Refundable even after delivery or closure."}
              </div>
            </div>
          </div>
          {excess > 0 && <RefundForm lead={lead} excess={excess} dealCancelled={dealCancelled} financeDos={refundPos?.financeDos || []} onSaved={onSaved} />}
        </Card>
      )}
      <Card className="p-4 mb-4">
        {packPayable > 0 && (
          <p className="text-xs text-ink-soft mb-3" data-testid="payments-pack-room">
            {units
              ? `Pack payable ${inr(packPayable)}`
              : `Customer payable ${inr(packPayable)}`}
            {` · received ${inr(packReceived)} · still collect ${inr(packRoom)}`}
            {Number(lead.bookingAmount) > 0 ? ` · booking amount ${inr(lead.bookingAmount)}` : ""}
          </p>
        )}
        {units && (
          <div className="mb-3" data-testid="payment-unit-picker">
            <div className="text-[10px] uppercase tracking-wide text-ink-faint mb-1">Apply this receipt to</div>
            <div className="flex flex-wrap gap-2 mb-2">
              {unitLines.map((u) => {
                const checked = paySnos.includes(u.sno);
                return (
                  <label key={u.sno} className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] ring-1 ring-inset ${checked ? "bg-cobalt-tint text-ink ring-cobalt/30" : "bg-white text-ink-soft ring-line"}`}>
                    <input type="checkbox" data-testid={`pay-unit-${u.sno}`} checked={checked}
                      onChange={() => setPaySnos((cur) => (cur.includes(u.sno) ? cur.filter((n) => n !== u.sno) : [...cur, u.sno].sort((a, b) => a - b)))} />
                    Unit {u.sno}{u.model ? ` · ${u.model}` : ""} · due {inr(u.outstanding)}
                  </label>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-4 text-xs" data-testid="payment-allocation">
              <label className="inline-flex items-center gap-1.5">
                <input type="radio" name="pay-alloc" value="club" checked={allocation === "club"}
                  onChange={() => setAllocation("club")} />
                Club across selected units
              </label>
              <label className="inline-flex items-center gap-1.5">
                <input type="radio" name="pay-alloc" value="separate" checked={allocation === "separate"}
                  onChange={() => setAllocation("separate")} />
                Separate — one unit
              </label>
            </div>
            <p className="text-[11px] text-ink-faint mt-1">
              {allocation === "separate"
                ? "The receipt posts only to the ticked unit."
                : `Club fills outstanding in unit order. Selected still collect ${inr(selectedRoom)}.`}
            </p>
          </div>
        )}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-6 gap-3 items-end">
          <Field label={amountLabel("Amount (₹)", form.amount)}><Input data-testid="payment-amount" type="number" value={form.amount} onChange={set("amount")} /></Field>
          <Field label="Date"><Input data-testid="payment-date" type="date" value={form.date} onChange={set("date")} /></Field>
          <Field label="Mode"><Select data-testid="payment-mode" value={form.paymentMode} onChange={set("paymentMode")}>{paymentModes.map((m) => <option key={m}>{m}</option>)}</Select></Field>
          <Field label={paymentRefLabel(form.paymentMode)}>
            <Input data-testid="payment-ref" value={form.paymentReference} onChange={set("paymentReference")}
              placeholder={form.paymentMode === "Cheque" ? "Cheque number" : "UTR / transaction number"} />
          </Field>
          <Field label="Narration"><Input value={form.narration} onChange={set("narration")} /></Field>
          <Button data-testid="add-payment-btn" onClick={() => add(false)} disabled={locked}><Wallet size={15} /> Add Receipt</Button>
        </div>
        {form.paymentMode === "Finance" && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
            <Field label="Financer"><Select value={form.financerName} onChange={set("financerName")}><option value="">—</option>{(masters?.financers || []).map((f) => <option key={f}>{f}</option>)}</Select></Field>
            <Field label="Finance File Number"><Input value={form.financeFileNumber} onChange={set("financeFileNumber")} placeholder="Auto-generated on save" /></Field>
          </div>
        )}
      </Card>
      <div className="space-y-2">
        {payments.length === 0 && <div className="text-sm text-ink-faint text-center py-6">No payments recorded yet</div>}
        {payments.map((p) => {
          const isRefund = p.entryType === "Refund";
          const isDoReverse = p.entryType === "DoReverse";
          const isShortfall = p.entryType === "FinanceShortfall";
          return (
            <div key={p.receiptNumber} className={`flex flex-wrap items-center justify-between gap-2 border rounded-lg px-3 sm:px-4 py-2.5 ${isRefund || isShortfall || isDoReverse ? "border-amber-200 bg-amber-50/50" : "border-line bg-white"}`}>
              <div>
                <div className={`text-sm font-semibold ${isRefund || isShortfall || isDoReverse ? "text-amber-700" : "text-ink"}`}>
                  {inr(p.amount)}
                  <Badge className="ml-1">{isRefund ? "Refund" : isDoReverse ? "DO reverse" : isShortfall ? "Finance → customer" : p.paymentMode}</Badge>
                  {isRefund && p.paymentMode ? <span className="text-xs text-ink-faint ml-1">via {p.paymentMode}</span> : null}
                  {isDoReverse && p.financerName ? <span className="text-xs text-ink-faint ml-1">{p.financerName}</span> : null}
                </div>
                <div className="text-xs text-ink-faint">
                  {p.receiptNumber}
                  {p.paymentReference ? ` · ${p.paymentReference}` : ""}
                  {" · "}{fmtDate(p.date)}
                  {" · "}{p.narration || "—"}
                  {p.financeFileNumber ? ` · ${p.financeFileNumber}` : ""}
                  {Array.isArray(p.unitSnos) && p.unitSnos.length
                    ? ` · ${p.allocation === "club" ? "Club" : "Unit"} ${p.unitSnos.map((n) => `U${n}`).join(", ")}`
                    : ""}
                </div>
              </div>
              <div className="text-right text-xs text-ink-soft">
                <div>Running: <span className="font-mono">{inr(p.runningTotal)}</span></div>
                <div>Balance: <span className="font-mono">{inr(p.outstandingBalance)}</span></div>
                {isOwner && (
                  <button
                    type="button"
                    data-testid={`delete-payment-${p.receiptNumber}`}
                    onClick={() => remove(p)}
                    className="mt-1 text-ink-faint hover:text-red-600 inline-flex items-center gap-1"
                  >
                    <Trash2 size={13} /> Delete
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** Refund of surplus money. Not gated on delivery/closure — the excess is the
 *  customer's money, so it must be returnable at any point. */
function RefundForm({ lead, excess, dealCancelled = false, financeDos = [], onSaved }) {
  const [form, setForm] = useState({ amount: "", paymentMode: "Cash", date: todayISO(), reference: "", narration: "", financeFileNumber: "" });
  const [busy, setBusy] = useState(false);
  const [chequeId, setChequeId] = useState("");
  const dos = dealCancelled ? (financeDos || []).filter((d) => Number(d.reversible) > 0.01) : [];
  const modes = dos.length ? ["Cash", "UPI", "Cheque", "NEFT", "DO reverse"] : ["Cash", "UPI", "Cheque", "NEFT"];
  const doMode = form.paymentMode === "DO reverse";
  const selectedDo = dos.find((d) => d.financeFileNumber === form.financeFileNumber) || (dos.length === 1 ? dos[0] : null);
  const cap = doMode ? Math.min(excess, Number(selectedDo?.reversible || 0)) : excess;
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const onMode = (e) => {
    const paymentMode = e.target.value;
    setForm((f) => ({
      ...f,
      paymentMode,
      financeFileNumber: paymentMode === "DO reverse" && dos.length === 1 ? dos[0].financeFileNumber : f.financeFileNumber,
      amount: paymentMode === "DO reverse" && dos.length === 1 ? String(dos[0].reversible) : f.amount,
    }));
  };
  const submit = async () => {
    if (!form.amount || +form.amount <= 0) return toast.error(doMode ? "Enter a DO reverse amount" : "Enter a valid refund amount");
    if (+form.amount > cap + 0.01) return toast.error(doMode ? `Only ${inr(cap)} of the DO can be reversed` : `Only ${inr(excess)} is available to refund`);
    if (!form.date) return toast.error("Refund date is required");
    if (form.paymentMode === "Cheque" && !chequeId) return toast.error("Photograph the refund cheque first");
    if (doMode && dos.length > 1 && !form.financeFileNumber) return toast.error("Choose the finance file whose DO is being reversed");
    setBusy(true);
    try {
      await post(`/leads/${lead.leadId}/refund`, {
        ...form,
        amount: +form.amount,
        documentId: chequeId,
        financeFileNumber: doMode ? (form.financeFileNumber || selectedDo?.financeFileNumber || "") : "",
      });
      toast.success(doMode ? `DO reverse recorded · ${inr(+form.amount)}` : `Refund recorded · ${inr(+form.amount)}`);
      setForm({ amount: "", paymentMode: "Cash", date: todayISO(), reference: "", narration: "", financeFileNumber: "" });
      setChequeId("");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, doMode ? "DO reverse failed" : "Refund failed"));
    } finally { setBusy(false); }
  };
  return (
    <div className="mt-4 pt-4 border-t border-amber-200">
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
        <Field label={amountLabel(doMode ? "DO reverse (₹)" : "Refund (₹)", form.amount)}>
          <Input data-testid="refund-amount" type="number" value={form.amount} onChange={set("amount")} placeholder={String(cap || excess)} />
        </Field>
        <Field label="Date"><Input data-testid="refund-date" type="date" value={form.date} onChange={set("date")} /></Field>
        <Field label="Mode">
          <Select data-testid="refund-mode" value={form.paymentMode} onChange={onMode}>
            {modes.map((m) => <option key={m}>{m}</option>)}
          </Select>
        </Field>
        <Field label={doMode ? "DO reverse reference" : "Reference / UTR"}><Input data-testid="refund-reference" value={form.reference} onChange={set("reference")} /></Field>
        <Button data-testid="refund-btn" onClick={submit} disabled={busy}>
          <ArrowRightLeft size={15} />
          {busy ? (doMode ? "Reversing…" : "Refunding…") : doMode ? "Record DO reverse" : dealCancelled ? "Refund Customer" : "Refund Excess"}
        </Button>
      </div>
      {doMode && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mt-3">
          <Field label="Finance file">
            <Select data-testid="refund-do-file" value={form.financeFileNumber || selectedDo?.financeFileNumber || ""} onChange={set("financeFileNumber")}>
              {dos.length !== 1 && <option value="">Choose finance file</option>}
              {dos.map((d) => (
                <option key={d.financeFileNumber} value={d.financeFileNumber}>
                  {d.financeFileNumber} · {d.financer || "Financer"} · {inr(d.reversible)}
                </option>
              ))}
            </Select>
          </Field>
          <div className="text-xs text-ink-soft self-end pb-2" data-testid="refund-do-note">
            {selectedDo
              ? `${selectedDo.financer || "Financer"} · ${selectedDo.financeFileNumber}. This records the DO reverse. It does not pay the customer.`
              : "Choose the finance file the DO was recorded on."}
          </div>
        </div>
      )}
      {form.paymentMode === "Cheque" && (
        <div className="mt-3">
          <RefundChequePick leadId={lead.leadId} documentId={chequeId} onUploaded={setChequeId} />
        </div>
      )}
    </div>
  );
}

/* -------------------------------------------------- Delivery */
function BookingConfirmSend({ leadId, already, onSent }) {
  const [busy, setBusy] = useState(false);
  const send = async (force) => {
    setBusy(true);
    try {
      const r = await post(`/leads/${leadId}/whatsapp/booking-confirm`, { force: !!force });
      if (r.skipped) toast.success("Booking WhatsApp was already sent");
      else toast.success("Booking confirmation WhatsApp sent");
      if (onSent) onSent();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not send booking WhatsApp"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4" data-testid="booking-whatsapp-card">
      <div className="font-heading font-bold text-ink text-sm">Booking WhatsApp</div>
      <p className="text-xs text-ink-soft mt-1 mb-3">
        Send the booking confirmation template to this customer’s WhatsApp.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button data-testid="send-booking-whatsapp-btn" onClick={() => send(false)} disabled={busy}>
          {busy ? "Sending…" : already ? "Already sent" : "Send booking WhatsApp"}
        </Button>
        {already && <Button variant="secondary" onClick={() => send(true)} disabled={busy}>Send again</Button>}
      </div>
    </Card>
  );
}

function GoogleReviewSend({ leadId, already, onSent }) {
  const [busy, setBusy] = useState(false);
  const send = async (force) => {
    setBusy(true);
    try {
      const r = await post(`/leads/${leadId}/whatsapp/google-review`, { force: !!force });
      if (r.skipped) toast.success("Google review WhatsApp was already sent");
      else toast.success("Google review WhatsApp sent");
      if (onSent) onSent();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not send Google review WhatsApp"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card className="p-4 mt-4 mb-2" data-testid="delivery-google-review">
      <div className="font-heading font-bold text-ink text-sm">Google review WhatsApp</div>
      <p className="text-xs text-ink-soft mt-1 mb-3">
        Send the delivered + Google review template to this customer’s WhatsApp.
      </p>
      <div className="flex flex-wrap gap-2">
        <Button data-testid="delivery-send-review-btn" onClick={() => send(false)} disabled={busy}>
          {busy ? "Sending…" : already ? "Already sent" : "Send Google review"}
        </Button>
        {already && <Button variant="secondary" onClick={() => send(true)} disabled={busy}>Send again</Button>}
      </div>
    </Card>
  );
}

const DELIV_STEPS = [["insurance", "Insurance"], ["registration", "Registration"], ["invoice", "Invoice"], ["rc", "RC"], ["pdi", "PDI"]];

// What Euler's own claim desk is doing with this vehicle, next to the scheme
// register rows this drawer created. Silent when both sides are empty.
function OemClaimStrip({ leadId, unitSno }) {
  const [pack, setPack] = useState(null);
  useEffect(() => {
    let cancelled = false;
    get(`/leads/${leadId}/oem-claims`)
      .then((r) => {
        if (cancelled) return;
        if (Array.isArray(r)) setPack({ claims: r, schemeRegister: [], chassisNumber: "", invoiceNumber: "" });
        else setPack(r || { claims: [], schemeRegister: [] });
      })
      .catch(() => { if (!cancelled) setPack({ claims: [], schemeRegister: [] }); });
    return () => { cancelled = true; };
  }, [leadId]);
  const claims = pack?.claims || [];
  const register = (pack?.schemeRegister || []).filter((row) => {
    if (!unitSno || row.componentKey !== "oemExtraSupport") return true;
    const sno = Number(row.unitSno || 0);
    return sno === Number(unitSno);
  });
  if (!pack || (!claims.length && !register.length)) return null;
  return (
    <div className="mb-3 rounded-lg ring-1 ring-line bg-zinc-50 px-3 py-2" data-testid="lead-oem-claims">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1.5">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-ink-faint">
          Scheme claims · Euler
        </div>
        <div className="flex items-center gap-2">
          {(pack.chassisNumber || pack.invoiceNumber) && (
            <span className="font-mono text-[10px] text-ink-faint">
              {[pack.chassisNumber, pack.invoiceNumber].filter(Boolean).join(" · ")}
            </span>
          )}
          <Link to={oemClaimsHref({ leadId })}
            className="text-[11px] text-cobalt hover:underline inline-flex items-center gap-0.5">
            OEM settlements <ExternalLink size={10} />
          </Link>
          <Link to={claimsHref({ leadId })}
            className="text-[11px] text-cobalt hover:underline inline-flex items-center gap-0.5">
            Scheme register <ExternalLink size={10} />
          </Link>
        </div>
      </div>
      {register.length > 0 && (
        <div className="space-y-1 mb-2" data-testid="lead-scheme-register">
          {register.map((row) => {
            const m = oemMatchOf(row);
            return (
              <div key={row.claimId || `${row.componentKey}-${row.unitSno || 0}`} className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-ink">{row.component}{row.unitSno ? ` · Unit ${row.unitSno}` : ""}</span>
                <span className="font-mono text-ink-soft">{inr(row.eligibleClaim)}</span>
                {m.label ? <Badge tone={m.tone}>{m.label}</Badge> : null}
                {(row.oemMatch?.trail && row.oemMatch.trail.length
                  ? row.oemMatch.trail
                  : (row.oemMatch?.claimNumbers || []).map((n) => ({ claimNumber: n }))
                ).map((step) => (
                  <Link key={step.claimNumber} to={oemClaimsHref({ q: step.claimNumber })}
                    className="font-mono text-[10px] text-cobalt hover:underline">
                    {step.claimNumber}{step.oemStatus ? ` · ${step.oemStatus}` : ""}
                  </Link>
                ))}
              </div>
            );
          })}
        </div>
      )}
      {claims.length > 0 && (
        <div className="space-y-1.5">
          {claims.map((c) => (
            <div key={c.claimNumber} className="flex flex-wrap items-center gap-2 text-xs">
              <Link to={oemClaimsHref({ q: c.claimNumber })}
                className="font-mono font-semibold text-cobalt hover:underline">{c.claimNumber}</Link>
              <Badge tone={c.status === "Rejected"
                ? "bg-rose-50 text-rose-700 ring-rose-600/20"
                : c.status === "Settled"
                  ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20"
                  : "bg-amber-50 text-amber-800 ring-amber-600/20"}>{c.status}</Badge>
              <span className="text-ink-soft">{inr(c.leadClaimedAmount)}</span>
              {c.resubmittedBy
                ? <Badge tone="bg-sky-50 text-sky-700 ring-sky-600/20">Refiled as {c.resubmittedBy}</Badge>
                : c.needsResubmission
                  ? <Badge tone="bg-rose-100 text-rose-800 ring-rose-600/30">Needs refile</Badge>
                  : null}
              {!c.terminal && c.stageLabel && (
                <span className="text-ink-faint">{c.stageDays}d at {c.stageLabel}</span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function DeliveryTab({ lead, actions = {}, isOwner = false, canEditCommercials = false, isAccounts = false, delivery, billingSummary, oemSold = null, documents = [], unitSno, onSaved }) {
  const { isShowroomAdmin } = useAuth() || {};
  const packList = packUnitList(lead);
  const focusSno = packList ? (unitSno || packList[0]?.sno || 1) : 1;
  const focusUnit = (packList || []).find((u) => (u.sno || 0) === focusSno) || (lead.units || [])[focusSno - 1] || {};
  const unitDelivered = packList ? unitIsDelivered(focusUnit) : !!actions.isDelivered;
  const alreadyDelivered = actions.isDelivered;
  const closedOrInactive = !actions.isActive;
  // Staff freeze after this vehicle is delivered; siblings stay open. Owner until closed.
  const locked = closedOrInactive || (unitDelivered && !isOwner);
  const account = String(lead.accountStatus || "Active");
  const plateEditable = (isOwner || isShowroomAdmin) && !lead.dealCancelled && account !== "Archived";
  const plateLocked = locked && !plateEditable;
  const canMarkDelivered = actions.canDeliver || (packList && actions.isBooked && actions.isActive && !alreadyDelivered);
  const [form, setForm] = useState(() => {
    const f = { delivered: delivery.delivered || "", invoiceNumber: delivery.invoiceNumber || lead.invoiceNumber || "", chassisNumber: delivery.chassisNumber || "", numberPlate: delivery.numberPlate || "", insurerName: delivery.insurerName || "", insuranceAgentId: lead.insuranceAgentId || "", deliveryDate: delivery.deliveryDate || lead.deliveryDate || lead.soldDate || todayISO() };
    DELIV_STEPS.forEach(([k]) => (f[k] = delivery[k] || ""));
    return f;
  });
  const [summary, setSummary] = useState(billingSummary || null);
  const [summaryLoading, setSummaryLoading] = useState(false);
  // Insurance agent is chosen here; it decides the payout slab on the entry
  // that Mark Delivered opens.
  const [agents, setAgents] = useState([]);
  const [sold, setSold] = useState(oemSold && oemSold.matched ? oemSold : null);
  const [packUnits, setPackUnits] = useState(() => (
    (lead.units && lead.units.length > 1) || lead.sameOrderMultiUnit
      ? (lead.units || []).map((u, i) => ({
        sno: u.sno || i + 1,
        model: u.model || lead.interestedModel || "",
        variant: u.variant || lead.variant || "",
        chassisNumber: u.chassisNumber || "",
        invoiceNumber: u.invoiceNumber || "",
        numberPlate: u.numberPlate || "",
        soldDate: u.soldDate || "",
        deliveryDate: u.deliveryDate || u.soldDate || "",
        availableBodyType: u.availableBodyType || "",
        oemBilledBodyType: u.oemBilledBodyType || u.bodyType || "",
        delivered: u.delivered || "",
        deliveryStatus: u.deliveryStatus || "",
        insurance: u.insurance || "",
        registration: u.registration || "",
        insurerName: u.insurerName || "",
        insuranceAgentId: u.insuranceAgentId || "",
        customerPayable: u.customerPayable,
        totalReceived: u.totalReceived,
        customerOutstanding: u.customerOutstanding,
      }))
      : []
  ));
  // Customer-arranged insurance earns no payout, so no agent is required there.
  const selfArranged = String(lead.insuranceArrangedBy || "dealer").toLowerCase() === "self";

  useEffect(() => { setSummary(billingSummary || null); }, [billingSummary]);
  useEffect(() => {
    if (!packList) return undefined;
    const u = (lead.units || []).find((x) => (x.sno || 0) === focusSno) || {};
    setForm((f) => {
      const next = { ...f };
      DELIV_STEPS.forEach(([k]) => {
        if (u[k]) next[k] = u[k];
      });
      if (u.insurerName) next.insurerName = u.insurerName;
      if (u.insuranceAgentId) next.insuranceAgentId = u.insuranceAgentId;
      next.delivered = unitIsDelivered(u) ? "Yes" : "";
      if (u.deliveryDate) next.deliveryDate = u.deliveryDate;
      else if (u.soldDate && !next.deliveryDate) next.deliveryDate = u.soldDate;
      return next;
    });
    return undefined;
  }, [focusSno, lead.leadId]);

  useEffect(() => { get("/insurance-agents").then(setAgents).catch(() => setAgents([])); }, []);
  useEffect(() => {
    let cancelled = false;
    get(`/leads/${lead.leadId}/oem-sold`, { refresh: true })
      .then((row) => {
        if (cancelled) return;
        setSold(row && row.matched ? row : null);
      })
      .catch(() => { if (!cancelled) setSold(oemSold && oemSold.matched ? oemSold : null); });
    return () => { cancelled = true; };
  }, [lead.leadId, oemSold]);
  useEffect(() => {
    if (!sold?.chassis || locked) return;
    setForm((f) => {
      const next = { ...f };
      let changed = false;
      if (!String(next.chassisNumber || "").trim()) {
        next.chassisNumber = sold.chassis;
        changed = true;
      }
      if (!String(next.invoiceNumber || "").trim() && sold.invoiceNumber) {
        next.invoiceNumber = sold.invoiceNumber;
        changed = true;
      }
      if (!String(next.numberPlate || "").trim() && sold.numberPlate) {
        next.numberPlate = sold.numberPlate;
        changed = true;
      }
      return changed ? next : f;
    });
    const family = sold.units || [];
    if (family.length > 1 || (lead.units || []).length > 1 || lead.sameOrderMultiUnit) {
      setPackUnits((cur) => {
        const base = (cur.length ? cur : (lead.units || [])).map((u, i) => ({
          sno: u.sno || i + 1,
          model: u.model || lead.interestedModel || "",
          variant: u.variant || lead.variant || "",
          chassisNumber: u.chassisNumber || "",
          invoiceNumber: u.invoiceNumber || "",
          numberPlate: u.numberPlate || "",
          soldDate: u.soldDate || "",
          deliveryDate: u.deliveryDate || "",
          availableBodyType: u.availableBodyType || "",
          oemBilledBodyType: u.oemBilledBodyType || u.bodyType || "",
        }));
        const rows = base.length ? base : family.map((u, i) => ({
          sno: u.sno || i + 1,
          model: u.model || lead.interestedModel || "",
          variant: u.variant || lead.variant || "",
          chassisNumber: u.chassis || u.chassisNumber || "",
          invoiceNumber: u.invoiceNumber || "",
          numberPlate: u.numberPlate || "",
        }));
        const taken = new Set();
        const carryFrom = [...(cur || []), ...(lead.units || [])];
        return rows.map((row, idx) => {
          let next = { ...row, sno: idx + 1 };
          if (!String(next.chassisNumber || "").trim()) {
            const hit = family.find((u, i) => {
              if (taken.has(i)) return false;
              const ch = u.chassis || u.chassisNumber;
              if (!ch) return false;
              taken.add(i);
              return true;
            });
            if (hit) {
              next = {
                ...next,
                chassisNumber: hit.chassis || hit.chassisNumber || "",
                invoiceNumber: next.invoiceNumber || hit.invoiceNumber || "",
                numberPlate: next.numberPlate || hit.numberPlate || "",
                model: next.model || hit.model || "",
                variant: next.variant || hit.variant || "",
              };
            }
          }
          const ch = String(next.chassisNumber || "").replace(/\s+/g, "").toUpperCase();
          const src = carryFrom.find((u) => {
            const c = String(u.chassisNumber || "").replace(/\s+/g, "").toUpperCase();
            return ch && c === ch;
          }) || carryFrom.find((u) => (u.sno || 0) === next.sno) || {};
          ["delivered", "deliveryStatus", "insurance", "registration", "invoice", "pdi",
            "insurerName", "insuranceAgentId", "customerPayable", "totalReceived",
            "customerOutstanding", "excessReceived", "insuranceAmount"].forEach((k) => {
            if ((next[k] == null || next[k] === "") && src[k] != null && src[k] !== "") {
              next[k] = src[k];
            }
          });
          return next;
        });
      });
    }
  }, [sold, locked, lead.units, lead.sameOrderMultiUnit]);
  useEffect(() => {
    if (!alreadyDelivered) return;
    if (billingSummary && billingSummary.leadId) return;
    let cancelled = false;
    setSummaryLoading(true);
    get(`/leads/${lead.leadId}/billing-summary`)
      .then((s) => { if (!cancelled) setSummary(s); })
      .catch(() => { if (!cancelled) setSummary(null); })
      .finally(() => { if (!cancelled) setSummaryLoading(false); });
    return () => { cancelled = true; };
  }, [alreadyDelivered, lead.leadId, billingSummary]);

  const soldChassis = sold?.chassis || "";
  const unitOutstanding = packList
    ? Number(focusUnit.customerOutstanding != null ? focusUnit.customerOutstanding : Math.max(0, Number(focusUnit.customerPayable || 0) - Number(focusUnit.totalReceived || 0)))
    : Number(lead.customerOutstanding || 0);
  const outstandingCleared = unitOutstanding <= 0.01;
  const oemIdsLocked = locked || !isOwner;
  const toggle = (k) => { if (!locked) setForm((f) => ({ ...f, [k]: f[k] === "Done" ? "" : "Done" })); };
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const save = async () => {
    const focusDate = packUnits.length > 1
      ? (packUnits.find((u) => (u.sno || 0) === focusSno)?.deliveryDate || form.deliveryDate)
      : form.deliveryDate;
    if (form.delivered === "Yes" && packUnits.length > 1 && !String(focusDate || "").trim()) {
      return toast.error(`Enter a delivery date for unit ${focusSno}`);
    }
    if (form.delivered === "Yes" && !focusDate) return toast.error("Delivery date is required");
    // The agent decides the payout slab; the server rejects a blank one too.
    if (form.delivered === "Yes" && !form.insuranceAgentId && !selfArranged) {
      return toast.error("Select the insurance agent before marking delivered");
    }
    if (form.delivered === "Yes" && packList && unitOutstanding > 0.01) {
      return toast.error(
        `Unit ${focusSno} still has ${inr(unitOutstanding)} outstanding. Clear it before marking delivered.`,
      );
    }
    if (form.delivered === "Yes") {
      const packExtra = (lead.units || []).reduce(
        (s, u) => s + (Number(u?.oemExtraSupportReceived) || 0), 0);
      const oemExtra = packExtra > 0 ? packExtra : (Number(lead.oemExtraSupportReceived) || 0);
      const extraErr = extraSupportReady(oemExtra, {}, documents, { required: true });
      if (extraErr) return toast.error(extraErr);
    }
    try {
      await put(`/leads/${lead.leadId}/delivery`, {
        ...form,
        deliveryDate: focusDate || form.deliveryDate,
        ...(packUnits.length > 1 ? { units: packUnits, unitSno: focusSno } : {}),
      });
      toast.success(form.delivered === "Yes"
        ? (packList ? `Unit ${focusSno} delivered` : "Delivered — billing summary ready for Tally cross-check")
        : "Delivery status updated");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not mark delivered. Refresh the lead and try again."));
    }
  };
  const savePlates = async () => {
    try {
      const body = packUnits.length > 1
        ? { units: packUnits.map((u, i) => ({ sno: u.sno || i + 1, numberPlate: u.numberPlate || "" })) }
        : { numberPlate: form.numberPlate || "" };
      await patch(`/leads/${lead.leadId}/number-plate`, body);
      toast.success("Number plate saved");
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not save the number plate"));
    }
  };
  return (
    <div>
      {unitDelivered && !isOwner && <StepLock text={packList ? `Unit ${focusSno} is delivered — this vehicle is locked. Other units stay editable.` : "Vehicle delivered — this lead is locked. No further delivery or commercial edits."} />}
      {unitDelivered && isOwner && !closedOrInactive && <StepLock text="Delivered — owner may still edit until the lead is closed." />}
      {!unitDelivered && closedOrInactive && <StepLock text="This lead is Closed — delivery cannot be changed." />}
      {locked && plateEditable && (
        <p className="text-xs text-ink-soft mb-3" data-testid="delivery-plate-closed-hint">
          Showroom Admin / Owner may still correct the number plate on this closed or delivered file.
        </p>
      )}
      {!unitDelivered && !closedOrInactive && !canMarkDelivered && <StepLock text="Convert this lead to a Booking before it can be delivered." />}
      {packList && (
        <p className="text-xs text-ink-soft mb-3" data-testid="delivery-unit-focus">
          Completing Insurance, RTO and Mark Delivered for <b>Unit {focusSno}</b>
          {focusUnit.model ? ` · ${focusUnit.model}` : ""}. Outstanding {inr(unitOutstanding)}.
          Use the unit picker above to switch vehicles.
        </p>
      )}
      <div className="flex flex-wrap gap-2 mb-4">
        {DELIV_STEPS.map(([k, label]) => (
          <button key={k} data-testid={`deliv-${k}`} onClick={() => toggle(k)} disabled={locked}
            className={`px-3 py-1.5 rounded-full text-xs font-semibold ring-1 ring-inset transition-colors ${form[k] === "Done" ? "bg-emerald-50 text-emerald-700 ring-emerald-600/20" : "bg-zinc-50 text-ink-soft ring-line"} ${locked ? "opacity-60 cursor-not-allowed" : ""}`}>
            {label} {form[k] === "Done" ? "✓" : ""}
          </button>
        ))}
      </div>
      {(canEditCommercials || isOwner) && (
        <LeadDocsStrip
          leadId={lead.leadId}
          kinds={["delivery_insurance", "delivery_rto"]}
          canUploadKinds={(!locked || isOwner) ? ["delivery_insurance", "delivery_rto"] : []}
          title={packList ? `Insurance & RTO copies · Unit ${focusSno}` : "Insurance & RTO copies"}
          documents={documents}
          unitSno={packList ? focusSno : undefined}
          onChanged={onSaved}
        />
      )}
      {!alreadyDelivered && (isOwner || isAccounts || canEditCommercials) && (
        packList
          ? (
            <TallyUnitBooks
              leadId={lead.leadId}
              units={packUnits}
              canUpload={isOwner || isAccounts}
              documents={documents}
              onChanged={onSaved}
            />
          )
          : (
            <TallyPackCheck
              leadId={lead.leadId}
              canUpload={isOwner || isAccounts}
              canCheck={isOwner || isAccounts || canEditCommercials}
              documents={documents}
              onChanged={onSaved}
            />
          )
      )}
      <p className="text-xs text-ink-soft mb-3" data-testid="delivery-oem-ids-hint">
        Chassis and invoice come from the OEM Sold list, matched on this customer’s unique mobile.
        TL / GM / Owner mark delivered here — Euler fills those numbers when Coulson bills this mobile.
      </p>
      {soldChassis && (
        <p className="text-xs text-emerald-800 bg-emerald-50 ring-1 ring-emerald-600/15 rounded-lg px-3 py-2 mb-3" data-testid="delivery-sold-match">
          OEM Sold matched this mobile to chassis <b>{soldChassis}</b>
          {sold.invoiceNumber ? ` · invoice ${sold.invoiceNumber}` : ""}.
          {" "}Filled automatically — no need to type them.
          {!outstandingCleared ? " Outstanding still has to be cleared before Mark Delivered." : ""}
          {sold.bodyDiffers && sold.variant
            ? ` Coulson billed body ${sold.model || ""} ${sold.variant}${sold.willAdoptBody ? " — this file will switch to that body and price." : "."}`
            : ""}
        </p>
      )}
      {!soldChassis && !alreadyDelivered && (
        <p className="text-xs text-ink-soft bg-zinc-50 ring-1 ring-line rounded-lg px-3 py-2 mb-3" data-testid="delivery-oem-waiting">
          Not billed in OEM Sold yet. You can still mark delivered; chassis and invoice will update from the OEM app when this mobile is billed.
        </p>
      )}
      <OemClaimStrip leadId={lead.leadId} unitSno={packList ? focusSno : undefined} />
      {packUnits.length > 1 && (
        <div className="mb-3 overflow-x-auto" data-testid="delivery-units-table">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-ink-faint uppercase tracking-wide">
                <th className="py-1 pr-2">S.No.</th>
                <th className="py-1 pr-2">Model</th>
                <th className="py-1 pr-2">Variant</th>
                <th className="py-1 pr-2">Body</th>
                <th className="py-1 pr-2">Chassis</th>
                <th className="py-1 pr-2">Invoice</th>
                <th className="py-1 pr-2">Number Plate</th>
              </tr>
            </thead>
            <tbody>
              {packUnits.map((u, i) => (
                <tr key={u.sno || i} data-testid={`delivery-unit-row-${i + 1}`}>
                  <td className="py-1 pr-2 font-mono">{u.sno || i + 1}</td>
                  <td className="py-1 pr-2">{u.model || "—"}</td>
                  <td className="py-1 pr-2">{u.variant || "—"}</td>
                  <td className="py-1 pr-2 text-ink-soft">{unitBodyNote(u) || "—"}</td>
                  <td className="py-1 pr-2">
                    <Input data-testid={`delivery-unit-chassis-${i + 1}`}
                      value={u.chassisNumber || ""} disabled={oemIdsLocked} placeholder="From OEM Sold"
                      onChange={(e) => {
                        const v = e.target.value;
                        setPackUnits((rows) => rows.map((row, idx) => (idx === i ? { ...row, chassisNumber: v } : row)));
                        if (i === 0) setForm((f) => ({ ...f, chassisNumber: v }));
                      }} />
                  </td>
                  <td className="py-1 pr-2">
                    <Input data-testid={`delivery-unit-invoice-${i + 1}`}
                      value={u.invoiceNumber || ""} disabled={oemIdsLocked} placeholder="From OEM Sold"
                      onChange={(e) => {
                        const v = e.target.value;
                        setPackUnits((rows) => rows.map((row, idx) => (idx === i ? { ...row, invoiceNumber: v } : row)));
                        if (i === 0) setForm((f) => ({ ...f, invoiceNumber: v }));
                      }} />
                  </td>
                  <td className="py-1 pr-2">
                    <Input data-testid={`delivery-unit-plate-${i + 1}`}
                      value={u.numberPlate || ""} disabled={plateLocked} placeholder="This unit’s plate"
                      onChange={(e) => {
                        const v = e.target.value;
                        setPackUnits((rows) => rows.map((row, idx) => (idx === i ? { ...row, numberPlate: v } : row)));
                        if (i === 0) setForm((f) => ({ ...f, numberPlate: v }));
                      }} />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {packUnits.length > 1 && (
        <div className="rounded-md border border-line bg-zinc-50/70 px-3 py-2 mb-3" data-testid="pack-delivery-date-group">
          <div className="text-[10px] uppercase tracking-wide text-ink-faint mb-1">Delivery date · each unit</div>
          <p className="text-[11px] text-ink-faint mb-2">
            Monthly delivery counts use each unit’s date — not one date for the whole pack.
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {packUnits.map((u, i) => (
              <Field key={u.sno || i} label={`Unit ${u.sno || i + 1}${u.model ? ` · ${u.model}` : ""}`}>
                <Input
                  data-testid={`delivery-unit-date-${i + 1}`}
                  type="date"
                  value={u.deliveryDate || ""}
                  disabled={locked}
                  onChange={(e) => {
                    const v = e.target.value;
                    setPackUnits((rows) => rows.map((row, idx) => (idx === i ? { ...row, deliveryDate: v } : row)));
                  }}
                />
              </Field>
            ))}
          </div>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        {packUnits.length <= 1 && (
          <>
        <Field label="Invoice Number (OEM)">
          <Input data-testid="delivery-invoice" value={form.invoiceNumber} onChange={set("invoiceNumber")}
            disabled={oemIdsLocked} placeholder="From OEM Sold" />
        </Field>
        <Field label="Chassis (OEM)">
          <Input data-testid="delivery-chassis" value={form.chassisNumber} onChange={set("chassisNumber")}
            disabled={oemIdsLocked} placeholder="From OEM Sold" />
        </Field>
          </>
        )}
        {packUnits.length <= 1 && (
        <Field label="Number Plate"><Input data-testid="delivery-plate" value={form.numberPlate} onChange={set("numberPlate")} disabled={plateLocked} /></Field>
        )}
        <Field label="Insurer Name"><Input value={form.insurerName} onChange={set("insurerName")} disabled={locked} /></Field>
        <Field label="Insurance Agent *">
          <Select data-testid="delivery-insurance-agent" value={form.insuranceAgentId}
            onChange={set("insuranceAgentId")} disabled={locked}>
            <option value="">— Select agent —</option>
            {agents.filter((a) => (a.status || "Active").toLowerCase() === "active" || a.agentId === form.insuranceAgentId)
              .map((a) => <option key={a.agentId} value={a.agentId}>{a.agentName}</option>)}
          </Select>
        </Field>
        {packUnits.length <= 1 && (
        <Field label="Delivery Date">
          <Input type="date" value={form.deliveryDate || ""} onChange={set("deliveryDate")} disabled={locked} />
        </Field>
        )}
        <Field label="Mark Delivered?">
          <Select data-testid="delivered-select" value={form.delivered} onChange={set("delivered")} disabled={locked || unitDelivered || !canMarkDelivered}>
            <option value="">Not yet</option><option value="Yes">Yes — Delivered</option>
          </Select>
        </Field>
      </div>
      <div className="flex justify-end gap-2 mt-4">
        {locked && plateEditable && (
          <Button data-testid="save-plates-btn" variant="secondary" onClick={savePlates}>Save plates</Button>
        )}
        <Button data-testid="save-delivery-btn" onClick={save} disabled={locked || (!unitDelivered && !canMarkDelivered && !alreadyDelivered)}>Save Delivery</Button>
      </div>

      {alreadyDelivered && (
        <GoogleReviewSend leadId={lead.leadId} already={!!lead.whatsappDeliverySentAt} onSent={onSaved} />
      )}

      {alreadyDelivered && (
        <div className="mt-6" data-testid="billing-summary-section">
          {summaryLoading && <div className="text-sm text-ink-faint">Loading billing summary…</div>}
          {!summaryLoading && summary && <BillingSummaryPanel summary={summary} leadId={lead.leadId} documents={documents} canUploadTally={isOwner || isAccounts} onDocsChanged={onSaved} isOwner={isOwner} />}
          {!summaryLoading && !summary && (
            <div className="text-sm text-ink-soft border border-line rounded-lg px-3 py-3">
              Billing summary not found. Open again after refresh, or call billing-summary API.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function BillingSummaryPanel({ summary, leadId, documents, canUploadTally = false, onDocsChanged, isOwner = false }) {
  const printSummary = () => {
    const el = document.getElementById("billing-summary-print");
    if (!el) return;
    const w = window.open("", "_blank", "noopener,noreferrer,width=900,height=1000");
    if (!w) {
      toast.error("Pop-up blocked — allow pop-ups to print");
      return;
    }
    w.document.write(`<!DOCTYPE html><html><head><title>${summary.title || "Billing Summary"} — ${summary.leadId}</title>
      <style>
        body{font-family:ui-sans-serif,system-ui,sans-serif;color:#111;padding:24px;max-width:800px;margin:0 auto}
        h1{font-size:18px;margin:0 0 4px} .disc{font-size:12px;color:#444;margin-bottom:16px;padding:8px 10px;border:1px solid #ccc;background:#faf8f5}
        table{width:100%;border-collapse:collapse;font-size:13px;margin:10px 0}
        th,td{padding:6px 4px;border-bottom:1px solid #e5e5e5;text-align:left}
        td.num,th.num{text-align:right;font-variant-numeric:tabular-nums}
        .muted{color:#666;font-size:11px} .grand td{font-weight:700;border-top:2px solid #111;padding-top:10px}
        h2{font-size:13px;text-transform:uppercase;letter-spacing:.06em;margin:18px 0 6px;color:#333}
        @media print{body{padding:0}}
      </style></head><body>${el.innerHTML}
      <script>window.onload=function(){window.print();}</script></body></html>`);
    w.document.close();
  };

  const t = summary.totals || {};
  const cust = summary.customer || {};
  const veh = summary.vehicle || {};
  const gst = summary.gstReference || {};

  return (
    <Card className="p-4 border-line" data-testid="billing-summary-panel">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 mb-3">
        <div>
          <div className="flex items-center gap-2">
            <FileText size={16} className="text-ink-soft" />
            <h3 className="font-heading text-base font-bold text-ink">Delivery Billing Summary</h3>
          </div>
          <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5 mt-2 max-w-xl">
            {summary.disclaimer || "For Tally cross-check only — not a GST tax invoice."}
          </p>
        </div>
        <Button variant="secondary" data-testid="print-billing-summary-btn" onClick={printSummary} className="!py-1.5 !px-2.5 text-xs shrink-0">
          <Printer size={14} /> Print for accounts
        </Button>
      </div>

      <div id="billing-summary-print">
        <h1 style={{ fontSize: "18px", fontWeight: 700, marginBottom: 4 }}>Delivery Billing Summary</h1>
        <div className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5 mb-3">
          {summary.disclaimer || "For Tally cross-check only — not a GST tax invoice."}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm mb-3">
          <div>
            <div className="text-[10px] uppercase tracking-wide text-ink-faint">Customer</div>
            <div className="font-semibold text-ink">{cust.name}</div>
            <div className="text-xs text-ink-soft">{cust.mobile || "—"} · {cust.city || cust.village || "—"}</div>
            <div className="text-xs text-ink-faint">Exec: {cust.executive || "—"} · Source: {cust.leadSource || "—"}</div>
          </div>
          <div className="text-right">
            <div className="text-[10px] uppercase tracking-wide text-ink-faint">Invoice / Delivery</div>
            <div className="font-mono font-semibold">{summary.invoiceNumber || "—"}</div>
            <div className="text-xs text-ink-soft">{fmtDate(summary.deliveryDate) || "—"}</div>
            <div className="text-xs text-ink-faint">{summary.leadId} · {veh.model} {veh.variant}{(summary.units || []).length > 1 ? ` · ${(summary.units || []).length} units` : ""}</div>
            {(summary.units || []).length <= 1 && (
            <div className="text-xs text-ink-faint">Chassis: {veh.chassisNumber || "—"}</div>
            )}
          </div>
        </div>

        {(summary.units || []).length > 1 && (
          <div className="mb-3 overflow-x-auto" data-testid="billing-summary-units">
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft mt-2 mb-1">Units on this order</h2>
            <table className="w-full text-xs">
              <thead>
                <tr className="text-left text-ink-faint uppercase tracking-wide">
                  <th className="py-1 pr-2">S.No.</th>
                  <th className="py-1 pr-2">Chassis</th>
                  <th className="py-1 pr-2">Invoice</th>
                  <th className="py-1 pr-2">Plate</th>
                  <th className="py-1 pr-2 text-right">Deal</th>
                  <th className="py-1 pr-2 text-right">Dealer funded</th>
                  <th className="py-1 text-right">Payable</th>
                </tr>
              </thead>
              <tbody>
                {summary.units.map((u) => (
                  <tr key={u.sno} data-testid={`billing-summary-unit-${u.sno}`}>
                    <td className="py-1 pr-2 font-mono">{u.sno}{u.model ? ` · ${u.model}` : ""}</td>
                    <td className="py-1 pr-2 font-mono">{u.chassisNumber || "—"}</td>
                    <td className="py-1 pr-2 font-mono">{u.invoiceNumber || "—"}</td>
                    <td className="py-1 pr-2 font-mono">{u.numberPlate || "—"}</td>
                    <td className="py-1 pr-2 text-right font-mono">{inr(u.grossVehicleCost)}</td>
                    <td className="py-1 pr-2 text-right font-mono">{inr(u.additionalDiscount)}</td>
                    <td className="py-1 text-right font-mono">{inr(u.customerPayable)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td className="py-1 pr-2" colSpan={4}>Pack total</td>
                  <td className="py-1 pr-2 text-right font-mono">{inr(t.grossVehicleCost)}</td>
                  <td className="py-1 pr-2 text-right font-mono">{inr(t.additionalDiscount)}</td>
                  <td className="py-1 text-right font-mono">{inr(t.customerCollectTotal ?? t.customerPayable)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        )}

        <TallyPackInvoiceSections summary={summary} />
        <p className="text-[11px] text-ink-faint mt-1">{gst.note}</p>

        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft mt-4 mb-1">B. Other heads — not on Tally (no GST)</h2>
        <table className="w-full text-sm">
          <tbody>
            {(summary.offTallyLines || []).length === 0 && (
              <tr><td colSpan={2} className="text-ink-faint text-xs">No RTO / insurance / other off-invoice charges</td></tr>
            )}
            {(summary.offTallyLines || []).map((ln) => (
              <tr key={ln.code}>
                <td>{ln.label}</td>
                <td className="text-right font-mono">{inr(ln.amount)}</td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td>Off-Tally total</td>
              <td className="text-right font-mono">{inr(t.offTallyTotal)}</td>
            </tr>
          </tbody>
        </table>

        <h2 className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft mt-4 mb-1">C. Customer payable (Tally + other heads)</h2>
        <table className="w-full text-sm">
          <tbody>
            <tr><td>Customer collect (Tally + RTO/insurance)</td><td className="text-right font-mono font-bold">{inr(t.customerCollectTotal ?? t.customerPayable)}</td></tr>
            <tr><td>Customer payable (CRM)</td><td className="text-right font-mono">{inr(t.customerPayable)}</td></tr>
            <tr><td>Amount received</td><td className="text-right font-mono">{inr(t.totalReceived)}</td></tr>
            <tr><td>Customer outstanding</td><td className="text-right font-mono">{inr(t.customerOutstanding)}</td></tr>
            {(Number(t.excessReceived) > 0) && (
              <tr><td>Excess received</td><td className="text-right font-mono text-amber-700">{inr(t.excessReceived)}</td></tr>
            )}
            <tr><td>Booking advance</td><td className="text-right font-mono">{inr(t.bookingAmount)}</td></tr>
          </tbody>
        </table>

        {(summary.doNotPostInTally || []).length > 0 && isOwner && (
          <>
            <h2 className="text-[11px] font-semibold uppercase tracking-wide text-red-700/80 mt-4 mb-1">D. Do not post on customer bill in Tally</h2>
            <table className="w-full text-sm">
              <tbody>
                {(summary.doNotPostInTally || []).map((ln, i) => (
                  <tr key={i}>
                    <td className="text-ink-soft">{ln.label}</td>
                    <td className="text-right font-mono text-ink-soft">{inr(ln.amount)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
      {leadId && (
        <TallyUnitBooks
          leadId={leadId}
          units={summary.units || []}
          canUpload={canUploadTally}
          documents={documents}
          onChanged={onDocsChanged}
        />
      )}
    </Card>
  );
}

/* -------------------------------------------------- Edit lead details */
function EditLeadModal({ lead, masters, isOwner = false, actions = {}, onClose, onSaved }) {
  const { isShowroomAdmin } = useAuth();
  const pack = packUnitList(lead);
  const unit1 = (pack && pack[0]) || {};
  const vehicleLocked = !isOwner && !isShowroomAdmin && (!!actions.priceCompleted || !!actions.schemeCompleted);
  const [form, setForm] = useState({
    customerName: lead.customerName || "", mobile: lead.mobile || "", altMobile: lead.altMobile || "",
    village: lead.village || "", city: lead.city || "", leadSource: lead.leadSource || "Walk-in",
    interestedModel: (pack ? (unit1.model || lead.interestedModel) : lead.interestedModel) || "",
    variant: (pack ? (unit1.variant || lead.variant) : lead.variant) || "",
    executive: lead.executive || "",
    currentStatus: lead.currentStatus || "New", priority: lead.priority || "Normal", budget: lead.budget || lead.cxDemand || 0,
    remarks: lead.remarks || "", financeRequired: lead.financeRequired || "No",
    exchangeRequired: lead.exchangeRequired || "No", nextFollowupDate: lead.nextFollowupDate || "",
    bookingAmount: lead.bookingAmount ?? 0,
    customerType: lead.customerType || "Individual",
    gstin: lead.gstin || "",
  });
  const [extraVehicles, setExtraVehicles] = useState(() => (pack || []).slice(1).map((u, i) => ({
    sno: u.sno || i + 2,
    model: u.model || "",
    variant: u.variant || "",
    delivered: unitIsDelivered(u),
  })));
  const [extraVariantLists, setExtraVariantLists] = useState([]);
  const [variants, setVariants] = useState([]);
  const [clash, setClash] = useState(null);
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const extraModelKey = extraVehicles.map((u) => u.model).join("|");
  useEffect(() => { if (form.interestedModel) get("/price-master/variants", { model: form.interestedModel }).then(setVariants); }, [form.interestedModel]);
  useEffect(() => {
    let live = true;
    const models = extraModelKey ? extraModelKey.split("|") : [];
    Promise.all(models.map((model) => (
      model ? get("/price-master/variants", { model }).catch(() => []) : Promise.resolve([])
    ))).then((lists) => { if (live) setExtraVariantLists(lists); });
    return () => { live = false; };
  }, [extraModelKey]);
  const isBookedLead = Boolean(lead.bookingDate)
    || ["booked", "finance process", "delivered", "close won"].includes(String(lead.currentStatus || "").toLowerCase());

  const save = async (extra = {}) => {
    if (!form.customerName) return toast.error("Customer name is required");
    const u1Model = pack ? (unit1.model || lead.interestedModel || "") : (lead.interestedModel || "");
    const u1Variant = pack ? (unit1.variant || lead.variant || "") : (lead.variant || "");
    const unit1Changed = form.interestedModel !== u1Model || form.variant !== u1Variant;
    const extraChanged = pack ? extraVehicles.some((u, i) => {
      const orig = (pack || []).slice(1)[i] || {};
      return u.model !== (orig.model || "") || u.variant !== (orig.variant || "");
    }) : false;
    const vehicleChanged = unit1Changed || extraChanged;
    if (vehicleChanged && (!form.interestedModel || !form.variant)) {
      return toast.error("Pick both a model and a variant");
    }
    if (extraChanged && extraVehicles.some((u) => !u.model || !u.variant)) {
      return toast.error("Pick both a model and a variant on every unit");
    }
    try {
      const body = { ...form, budget: Number(form.budget), ...extra };
      if (isBookedLead) body.bookingAmount = Number(form.bookingAmount) || 0;
      else delete body.bookingAmount;
      if (pack) {
        delete body.interestedModel;
        delete body.variant;
      }
      await put(`/leads/${lead.leadId}`, body);
      if (pack && unit1Changed) {
        await put(`/leads/${lead.leadId}/units/${unit1.sno || 1}/vehicle`, {
          model: form.interestedModel, variant: form.variant,
        });
      }
      if (pack && extraChanged) {
        for (let i = 0; i < extraVehicles.length; i += 1) {
          const u = extraVehicles[i];
          const orig = (pack || []).slice(1)[i] || {};
          if (u.model === (orig.model || "") && u.variant === (orig.variant || "")) continue;
          await put(`/leads/${lead.leadId}/units/${u.sno}/vehicle`, {
            model: u.model, variant: u.variant,
          });
        }
      }
      setClash(null);
      toast.success(vehicleChanged
        ? "Lead updated — each changed unit was repriced from Price Master"
        : "Lead updated");
      onSaved({ vehicleChanged });
    } catch (e) {
      const detail = apiErrorDetail(e);
      if (e?.response?.status === 409 && detail && String(detail.code || "").startsWith("mobile_")) {
        setClash(detail);
        return;
      }
      toast.error(apiErrorMessage(e, "Update failed"));
    }
  };
  const m = masters || {};
  return (
    <>
    <Modal onClose={onClose} width="max-w-2xl" testid="edit-lead-modal">
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain p-6">
        <h3 className="font-heading text-lg font-bold text-ink mb-1">Edit Lead — {lead.leadId}</h3>
        <p className="text-xs text-ink-soft mb-4">
          Correct any details captured against this lead.
          {vehicleLocked
            ? " Model/variant is locked after pricing — ask the owner to change the vehicle."
            : pack
              ? " Each unit has its own model and variant. Changing one reprices that unit from Price Master."
              : " Changing model/variant refreshes Ex-Showroom from Price Master and realigns scheme."}
        </p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <div className="sm:col-span-2"><Field label="Customer Name *"><Input data-testid="edit-name" value={form.customerName} onChange={set("customerName")} /></Field></div>
          <Field label="Status"><Select data-testid="edit-status" value={form.currentStatus} onChange={set("currentStatus")}>{(m.statuses || ["New","Contacted","Follow-up","In Progress","Booked","Finance Process","Delivered","Close Won","Lost"]).map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Mobile"><Input data-testid="edit-mobile" value={form.mobile} onChange={set("mobile")} /></Field>
          <Field label="Alt Mobile"><Input value={form.altMobile} onChange={set("altMobile")} type="tel" inputMode="numeric" placeholder="10-digit mobile" /></Field>
          <Field label="City"><Input value={form.city} onChange={set("city")} /></Field>
          <Field label="Village"><Input value={form.village} onChange={set("village")} /></Field>
          <Field label="Lead Source"><Select value={form.leadSource} onChange={set("leadSource")}>{(m.leadSources || []).map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label="Executive"><Select value={form.executive} onChange={set("executive")}><option value="">—</option>{(m.executives || []).map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label={pack ? "Unit 1 model" : "Model"}><Select data-testid="edit-model" value={form.interestedModel} onChange={set("interestedModel")} disabled={vehicleLocked || (pack && unitIsDelivered(unit1) && !isOwner)}><option value="">—</option>{(m.models || []).map((s) => <option key={s}>{s}</option>)}</Select></Field>
          <Field label={pack ? "Unit 1 variant" : "Variant"}><Select data-testid="edit-variant" value={form.variant} onChange={set("variant")} disabled={vehicleLocked || (pack && unitIsDelivered(unit1) && !isOwner)}><option value="">—</option>{variants.map((v) => <option key={v.priceId} value={v.variant}>{v.variant}{v.inYard ? ` · ${v.inYard} in yard` : ""}</option>)}</Select></Field>
          {pack && extraVehicles.map((u, i) => (
            <React.Fragment key={u.sno}>
              <Field label={`Unit ${u.sno} model`}>
                <Select data-testid={`edit-unit-model-${u.sno}`} value={u.model}
                  disabled={vehicleLocked || (u.delivered && !isOwner)}
                  onChange={(e) => {
                    const model = e.target.value;
                    setExtraVehicles((rows) => rows.map((row, idx) => (idx === i ? { ...row, model, variant: "" } : row)));
                  }}>
                  <option value="">—</option>
                  {(m.models || []).map((s) => <option key={s}>{s}</option>)}
                </Select>
              </Field>
              <Field label={`Unit ${u.sno} variant`}>
                <Select data-testid={`edit-unit-variant-${u.sno}`} value={u.variant}
                  disabled={vehicleLocked || (u.delivered && !isOwner)}
                  onChange={(e) => {
                    const variant = e.target.value;
                    setExtraVehicles((rows) => rows.map((row, idx) => (idx === i ? { ...row, variant } : row)));
                  }}>
                  <option value="">—</option>
                  {(extraVariantLists[i] || []).map((v) => (
                    <option key={v.priceId || v.variant} value={v.variant}>{v.variant}</option>
                  ))}
                </Select>
              </Field>
            </React.Fragment>
          ))}
          <Field label="Priority"><Select value={form.priority} onChange={set("priority")}>{(m.priorities || ["Low","Normal","High","Urgent"]).map((s) => <option key={s}>{s}</option>)}</Select></Field>
          {packUnitList(lead) ? (
            <p className="sm:col-span-2 lg:col-span-3 text-xs text-ink-soft" data-testid="edit-pack-cx-hint">
              Cx Demand is per unit on this pack — edit each unit on Overview.
            </p>
          ) : (
            <Field label="Cx Demand (₹)"><Input type="number" value={form.budget} onChange={set("budget")} data-testid="edit-cx-demand" /></Field>
          )}
          <Field label="Customer type">
            <Select data-testid="edit-customer-type" value={form.customerType} onChange={set("customerType")}>
              <option value="Individual">Individual</option>
              <option value="B2B">B2B</option>
            </Select>
          </Field>
          {form.customerType === "B2B" && (
            <Field label="GSTIN">
              <Input data-testid="edit-gstin" value={form.gstin} onChange={set("gstin")} placeholder="22AAAAA0000A1Z5" />
            </Field>
          )}
          <Field label="Finance Required"><Select value={form.financeRequired} onChange={set("financeRequired")}><option>No</option><option>Yes</option></Select></Field>
          <Field label="Exchange Required"><Select value={form.exchangeRequired} onChange={set("exchangeRequired")}><option>No</option><option>Yes</option></Select></Field>
          {isBookedLead && (
            <Field label="Booking advance (₹)">
              <Input data-testid="edit-booking-amount" type="number" min="0" value={form.bookingAmount} onChange={set("bookingAmount")} />
            </Field>
          )}
          <Field label="Next Follow-up"><Input type="date" value={form.nextFollowupDate || ""} onChange={set("nextFollowupDate")} /></Field>
          {isBookedLead && (
            <p className="sm:col-span-2 lg:col-span-3 text-xs text-ink-soft -mt-1">Set booking advance to 0 if there was no token payment (corrects the old ₹5,000 default). Updates the booking advance receipt when present.</p>
          )}
          <div className="sm:col-span-2 lg:col-span-3"><Field label="Remarks"><Input value={form.remarks} onChange={set("remarks")} /></Field></div>
        </div>
      </div>
      <div className="flex justify-end gap-2 px-6 py-4 border-t border-line bg-zinc-50/60 shrink-0">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button data-testid="save-edit-lead-btn" onClick={() => save()}>Save Changes</Button>
      </div>
    </Modal>
    <MobileClashDialog
      clash={clash}
      onCancel={() => setClash(null)}
      onOpenExisting={() => setClash(null)}
      onAnotherVehicle={() => save({ anotherVehicle: true })}
    />
    </>
  );
}

/* -------------------------------------------------- Insurance (from lead) */
const suggestInsRate = (model) => {
  const s = String(model || "").toLowerCase();
  return (s.includes("storm") || s.includes("turbo")) ? 49 : 36.5;
};
function InsuranceTab({ lead, masters }) {
  const [entries, setEntries] = useState([]);
  const [rateTouched, setRateTouched] = useState(false);
  const [form, setForm] = useState({
    insuranceCompany: lead.insurerName || "", policyNumber: "",
    insuranceAmount: lead.insuranceAmount || 0, payoutRate: suggestInsRate(lead.interestedModel),
    receivedPayout: 0, insuranceExecutive: lead.executive || "", policyDate: todayISO(),
  });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setRate = (e) => { setRateTouched(true); setForm((f) => ({ ...f, payoutRate: e.target.value })); };
  const load = useCallback(() => get("/insurance", { lead_id: lead.leadId }).then(setEntries), [lead.leadId]);
  useEffect(() => { load(); }, [load]);

  const premium = Number(form.insuranceAmount) || 0;
  const rate = Number(form.payoutRate) || 0;
  const expected = Math.round(premium * (rate / 100));

  const save = async () => {
    if (!form.policyDate) return toast.error("Policy date is required");
    try {
      await post("/insurance", {
        leadId: lead.leadId, customerName: lead.customerName, mobile: lead.mobile,
        model: lead.interestedModel, variant: lead.variant,
        insuranceCompany: form.insuranceCompany, policyNumber: form.policyNumber,
        insuranceAmount: +form.insuranceAmount, payoutRate: +form.payoutRate,
        receivedPayout: +form.receivedPayout, insuranceExecutive: form.insuranceExecutive,
        policyDate: form.policyDate,
      });
      toast.success("Insurance entry added");
      setForm((f) => ({ ...f, policyNumber: "", policyDate: todayISO() }));
      load();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not add the insurance entry"));
    }
    return undefined;
  };

  return (
    <div>
      <Card className="p-4 mb-4">
        <p className="text-xs text-ink-soft mb-3">Premium is pre-filled from this lead's price structure. Enter the insurer & payout rate.</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <Field label="Insurer"><Input data-testid="lead-ins-company" value={form.insuranceCompany} onChange={set("insuranceCompany")} /></Field>
          <Field label="Policy Number"><Input value={form.policyNumber} onChange={set("policyNumber")} /></Field>
          <Field label="Policy Date"><Input data-testid="lead-ins-policy-date" type="date" value={form.policyDate} onChange={set("policyDate")} /></Field>
          <Field label="Executive"><Select value={form.insuranceExecutive} onChange={set("insuranceExecutive")}><option value="">—</option>{(masters?.executives || []).map((x) => <option key={x}>{x}</option>)}</Select></Field>
          <Field label="Premium (₹)"><Input data-testid="lead-ins-premium" type="number" value={form.insuranceAmount} onChange={set("insuranceAmount")} /></Field>
          <Field label="Payout Rate (%)"><Input data-testid="lead-ins-rate" type="number" value={form.payoutRate} onChange={setRate} /></Field>
          <Field label="Received (₹)"><Input type="number" value={form.receivedPayout} onChange={set("receivedPayout")} /></Field>
        </div>
        <div className="text-[11px] text-ink-faint mt-1" data-testid="lead-ins-rate-hint">
          Auto-filled {suggestInsRate(lead.interestedModel)}% for {lead.interestedModel || "this model"} ({/storm|turbo/i.test(lead.interestedModel || "") ? "Storm/Turbo" : "other models"}) — editable.
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 mt-3">
          <div className="text-sm text-ink-soft">Expected payout <span className="font-mono font-semibold text-cobalt">{inr(expected)}</span></div>
          <Button data-testid="lead-add-insurance-btn" onClick={save}>Add Insurance</Button>
        </div>
      </Card>
      <div className="space-y-2">
        {entries.length === 0 && <div className="text-sm text-ink-faint text-center py-4">No insurance entries for this lead yet</div>}
        {entries.map((e) => (
          <div key={e.entryId} className="flex items-center justify-between bg-white border border-line rounded-lg px-4 py-2.5">
            <div>
              <div className="text-sm font-semibold text-ink">{e.insuranceCompany || "—"} <Badge className="ml-1">{e.status}</Badge></div>
              <div className="text-xs text-ink-faint">Premium {inr(e.insuranceAmount)} · Rate {(Number(e.payoutRate) * 100).toFixed(1)}%</div>
            </div>
            <div className="text-right text-xs text-ink-soft">
              <div>Expected: <span className="font-mono">{inr(e.expectedPayout)}</span></div>
              <div>Outstanding: <span className="font-mono">{inr(e.payoutOutstanding)}</span></div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/* -------------------------------------------------- Activity */
function ActivityTab({ lead, activities, masters, onSaved, readOnly = false }) {
  const [form, setForm] = useState({ activityType: "Call", discussion: "", nextFollowup: "", date: todayISO() });
  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const add = async () => {
    if (!form.discussion) return toast.error("Add a discussion note");
    if (!form.date) return toast.error("Activity date is required");
    try {
      await post(`/leads/${lead.leadId}/activities`, { ...form, executive: lead.executive });
      toast.success("Activity logged");
      setForm({ activityType: "Call", discussion: "", nextFollowup: "", date: todayISO() });
      onSaved();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not log the activity"));
    }
    return undefined;
  };
  return (
    <div>
      {!readOnly && (
        <Card className="p-4 mb-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
            <Field label="Type"><Select value={form.activityType} onChange={set("activityType")}>{(masters?.activityTypes || []).map((t) => <option key={t}>{t}</option>)}</Select></Field>
            <Field label="Date"><Input data-testid="activity-date" type="date" value={form.date} onChange={set("date")} /></Field>
            <Field label="Next Follow-up"><Input data-testid="activity-followup" type="date" value={form.nextFollowup} onChange={set("nextFollowup")} /></Field>
            <div className="sm:col-span-2"><Field label="Discussion"><Input data-testid="activity-note" value={form.discussion} onChange={set("discussion")} /></Field></div>
          </div>
          <div className="flex justify-end mt-3">
            <Button data-testid="add-activity-btn" onClick={add}>Log</Button>
          </div>
        </Card>
      )}
      <div className="space-y-2">
        {activities.map((a) => (
          <div key={a.activityId} className="flex gap-3 bg-white border border-line rounded-lg px-4 py-2.5">
            <Badge>{a.activityType}</Badge>
            <div className="flex-1">
              <div className="text-sm text-ink">{a.discussion}</div>
              <div className="text-xs text-ink-faint">{fmtDate(a.date)} {a.time} · {a.executive || "—"}</div>
            </div>
          </div>
        ))}
        {!activities.length && <div className="text-sm text-ink-faint py-6 text-center">No activities yet</div>}
      </div>
    </div>
  );
}

/* -------------------------------------------------- Modals */
function paymentRefLabel(mode) {
  const m = String(mode || "").toLowerCase();
  if (m === "cheque") return "Cheque number";
  if (m === "upi" || m === "neft") return "UTR / transaction number";
  if (m === "card") return "Transaction number";
  return "Transaction number";
}

function paymentRefRequired(mode, amount) {
  const m = String(mode || "").toLowerCase();
  if (m === "cash" || m === "finance" || !m) return false;
  return Number(amount) > 0;
}

function CloseModal({ lead, onClose, onDone }) {
  const [reason, setReason] = useState("");
  const [closedDate, setClosedDate] = useState(todayISO());
  const [rc, setRc] = useState(lead.rcStatus === "Yes" || lead.rcStatus === "Done" ? "Done" : "");
  const [plate, setPlate] = useState(lead.numberPlate || "");
  const delivered = (lead.deliveryStatus || "").toLowerCase() === "delivered" || (lead.currentStatus || "").toLowerCase() === "delivered";
  const submit = async () => {
    if (!reason.trim()) return toast.error("Close Reason is required");
    if (!closedDate) return toast.error("Close date is required");
    try {
      await post(`/leads/${lead.leadId}/close`, { closeReason: reason, rc, numberPlate: plate, closedDate });
      toast.success("Lead closed");
      onDone();
    } catch (e) {
      toast.error(apiErrorMessage(e, "Close failed"));
    }
  };
  return (
    <MiniModal title="Close Lead" onClose={onClose} onSubmit={submit} submitLabel="Close Lead" danger testid="confirm-close-btn">
      {delivered && (
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
          <Field label="RC">
            <Select data-testid="close-rc" value={rc} onChange={(e) => setRc(e.target.value)}><option value="">Not yet</option><option value="Done">Done</option></Select>
          </Field>
          <Field label="Number Plate"><Input data-testid="close-plate" value={plate} onChange={(e) => setPlate(e.target.value)} /></Field>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <Field label="Close Date"><Input data-testid="close-date" type="date" value={closedDate} onChange={(e) => setClosedDate(e.target.value)} /></Field>
        <Field label="Close Reason"><Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Delivered & settled" /></Field>
      </div>
    </MiniModal>
  );
}

function CancelModal({ lead, actions, amend = false, onClose, onDone }) {
  const { isOwner } = useAuth();
  const [reasons, setReasons] = useState([]);
  const [reason, setReason] = useState(amend ? (lead.lastCancelReason || "") : "");
  const [remarks, setRemarks] = useState(amend ? (lead.lastCancelRemarks || "") : "");
  const [cancelDate, setCancelDate] = useState(
    amend ? (lead.lastCancelDate || todayISO()) : todayISO());
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    get("/cancel-reasons", { active_only: true })
      .then(setReasons)
      .catch(() => toast.error("Could not load cancel reasons"));
  }, []);

  const picked = reasons.find((r) => r.reason === reason);
  const money = Number(lead.totalReceived || 0) || Number(lead.bookingAmount || 0);
  const ownerNeeded = actions.cancelNeedsOwner && !isOwner;

  // Say up front what will happen to the lead, so nobody has to learn the
  // revival rules by watching leads reappear.
  const outcome = !picked ? "" :
    picked.revive === "now" ? "This lead goes straight back to New and the 3-day WhatsApp follow-up restarts."
      : picked.revive === "days" ? `This lead is parked and comes back automatically after ${picked.reviveAfterDays} days.`
        : "This lead stays cancelled. Nothing will be sent to the customer.";

  const submit = async () => {
    if (!reason) return toast.error("Pick a cancel reason");
    if (reason === "Other" && !remarks.trim()) return toast.error("Remarks are required for 'Other'");
    setBusy(true);
    const body = { cancelReason: reason, cancelRemarks: remarks, cancelDate };
    try {
      const res = amend
        ? await put(`/leads/${lead.leadId}/cancel`, body)
        : await post(`/leads/${lead.leadId}/cancel`, body);
      const verb = amend ? "Cancellation updated" : "Cancelled";
      toast.success(res.revivedNow ? `${verb} — lead is back in the funnel`
        : res.reviveOn ? `${verb} — returns on ${fmtDate(res.reviveOn)}`
          : amend ? "Cancellation updated" : "Lead cancelled");
      onDone();
    } catch (e) {
      toast.error(apiErrorMessage(e, amend ? "Amend failed" : "Cancel failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <MiniModal title={amend ? "Amend Cancellation" : "Cancel Lead"} onClose={onClose}
      onSubmit={submit} submitLabel={amend ? "Save Correction" : "Cancel Lead"}
      danger={!amend} testid={amend ? "confirm-amend-btn" : "confirm-cancel-btn"}
      submitDisabled={busy || (!amend && ownerNeeded)}>
      {amend && (
        <div className="mb-3 rounded-lg border border-cobalt/20 bg-cobalt-tint/40 px-3 py-2 text-xs text-ink-soft">
          Corrects the last cancellation in place. The executive's cancellation count is
          unchanged — cancelling again to fix a reason would count the same loss twice.
        </div>
      )}
      {money > 0 && (
        <div data-testid="cancel-money-warning"
          className="mb-3 flex gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <AlertTriangle size={15} className="mt-0.5 shrink-0" />
          <div>
            <b>{inr(money)} has already been received against this lead.</b> Cancelling does not
            reverse it — the refund is recorded separately on the Payments tab.
            {ownerNeeded && <> Only the owner can cancel a lead that has taken money.</>}
          </div>
        </div>
      )}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 mb-3">
        <Field label="Cancel Date">
          <Input data-testid="cancel-date" type="date" value={cancelDate}
            onChange={(e) => setCancelDate(e.target.value)} />
        </Field>
        <Field label="Reason">
          <Select data-testid="cancel-reason" value={reason} onChange={(e) => setReason(e.target.value)}>
            <option value="">Select…</option>
            {reasons.map((r) => <option key={r.reasonId}>{r.reason}</option>)}
          </Select>
        </Field>
      </div>
      <Field label={reason === "Other" ? "Remarks (required)" : "Remarks"}>
        <Input data-testid="cancel-remarks" value={remarks} onChange={(e) => setRemarks(e.target.value)}
          placeholder="What did the customer say?" />
      </Field>
      {outcome && (
        <p data-testid="cancel-outcome" className="mt-3 text-xs text-ink-soft">{outcome}</p>
      )}
      <p className="mt-2 text-xs text-ink-faint">
        This counts against {lead.executive || "the executive"} on the Cancellations report,
        and keeps counting even after the lead comes back.
      </p>
    </MiniModal>
  );
}

function AddPackUnitModal({ lead, masters, onClose, onSaved }) {
  const [model, setModel] = useState("");
  const [variant, setVariant] = useState("");
  const [soldDate, setSoldDate] = useState(todayISO());
  const [variants, setVariants] = useState([]);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!model) { setVariants([]); return undefined; }
    get("/price-master/variants", { model }).then(setVariants).catch(() => setVariants([]));
    return undefined;
  }, [model]);
  const save = async () => {
    if (!model) return toast.error("Pick a model for the extra unit");
    setBusy(true);
    try {
      const saved = await post(`/leads/${lead.leadId}/units`, { model, variant, soldDate });
      toast.success(`Unit ${saved.vehicleCount || ""} added. Fill its Price Structure and Scheme for the billed month.`);
      onSaved(saved);
    } catch (e) {
      toast.error(apiErrorMessage(e, "Could not add unit"));
    } finally { setBusy(false); }
  };
  const models = masters?.models || [];
  return (
    <MiniModal title="Add unit to this order" onClose={onClose} onSubmit={save}
      submitLabel={busy ? "Saving…" : "Add unit"} testid="save-pack-unit-btn" submitDisabled={busy}>
      <p className="text-sm text-ink-soft mb-3">
        Adds another vehicle on this file. Each unit has its own billed date, Price Structure and Scheme. That billed date picks the Scheme Master month. Final outstanding is calculated after every unit is filled. Unit 1 prices stay as they are.
      </p>
      <div className="grid grid-cols-1 gap-3 pb-2">
        <Field label="Billed date">
          <Input data-testid="pack-unit-billed-date" type="date" value={soldDate}
            onChange={(e) => setSoldDate(e.target.value)} />
        </Field>
        <Field label="Model">
          <Select data-testid="pack-unit-model" value={model} onChange={(e) => { setModel(e.target.value); setVariant(""); }}>
            <option value="">—</option>
            {models.map((s) => <option key={s}>{s}</option>)}
          </Select>
        </Field>
        <Field label="Variant">
          <Select data-testid="pack-unit-variant" value={variant} onChange={(e) => setVariant(e.target.value)}>
            <option value="">—</option>
            {variants.map((v) => (
              <option key={v.priceId || v.variant} value={v.variant}>
                {v.variant}{v.inYard ? ` · ${v.inYard} in yard` : ""}
              </option>
            ))}
          </Select>
        </Field>
      </div>
    </MiniModal>
  );
}

function MiniModal({ title, children, onClose, onSubmit, submitLabel, danger, testid, submitDisabled }) {
  // Title and the action row stay put; only the form body scrolls, so Confirm
  // Booking is always one tap away however long the form gets.
  return (
    <Modal onClose={onClose} width="max-w-lg">
      <h3 className="font-heading text-lg font-bold text-ink px-6 pt-6 pb-4 shrink-0">{title}</h3>
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-6">{children}</div>
      <div className="flex justify-end gap-2 px-6 py-4 border-t border-line bg-zinc-50/60 shrink-0">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant={danger ? "danger" : "primary"} data-testid={testid} onClick={onSubmit} disabled={submitDisabled}>{submitLabel}</Button>
      </div>
    </Modal>
  );
}
