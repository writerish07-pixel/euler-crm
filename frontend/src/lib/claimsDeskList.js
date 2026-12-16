import { claimHasVehicle, eulerClaimJob, lineChassisList, rowLeadIds, rowLineItems } from "./claimMatch";

export const CLAIM_FILTERS = [
  { id: "work", label: "Needs work" },
  { id: "waiting", label: "Waiting on Euler" },
  { id: "collect", label: "Money due" },
  { id: "paid", label: "Paid" },
  { id: "all", label: "All" },
];

export function outstandingOf(row) {
  return Math.max(0, Number(row?.eligibleClaim || 0) - Number(row?.receivedAmount || 0));
}

export function shortDesk(label) {
  const text = String(label || "");
  if (/rm approval/i.test(text)) return "RM";
  if (/dealer development/i.test(text)) return "Dealer Development";
  if (/expansion/i.test(text)) return "Expansion";
  if (/sales/i.test(text)) return "Sales";
  if (/finance/i.test(text)) return "Finance";
  if (/sap|bill posted/i.test(text)) return "SAP";
  if (/credit note|sales invoice|settled/i.test(text)) return "Approved";
  return text.replace(/ Department Approval Pending$/i, "").replace(/ Approval Pending$/i, "").trim();
}

function trailOf(match) {
  return Array.isArray(match?.trail) ? match.trail : [];
}

function currentClaim(row) {
  const match = row?.oemMatch || {};
  if (match.currentClaimNumber) return match.currentClaimNumber;
  const trail = trailOf(match);
  const current = trail.find((t) => t.current);
  if (current?.claimNumber) return current.claimNumber;
  const nums = match.claimNumbers || [];
  return nums.length ? nums[nums.length - 1] : (row?.claimReference || "");
}

function waitingLabel(desk, days) {
  const where = desk || "Euler";
  return days ? `Waiting at ${where}, ${days} days` : `Waiting at ${where}`;
}

export function schemeFile(row) {
  const match = row?.oemMatch || {};
  const state = match.state || "";
  const due = outstandingOf(row);
  const days = Number(match.stageDays || 0);
  const desk = shortDesk(match.stageLabel || match.oemStatus || "");
  const trail = trailOf(match);
  const paid = row.claimStatus === "Received" || (due <= 0.01 && Number(row.receivedAmount || 0) > 0.01);
  const file = {
    id: row.claimId,
    kind: "scheme",
    customer: row.customer || "Claim",
    leadId: row.leadId || "",
    chassis: row.chassisNumber || "",
    invoice: row.invoiceNumber || "",
    component: `${row.component || ""}${row.unitSno ? ` · Unit ${row.unitSno}` : ""}`,
    due,
    eligible: Number(row.eligibleClaim || 0),
    received: Number(row.receivedAmount || 0),
    bookingDate: row.bookingDate || "",
    claimNo: currentClaim(row),
    trail,
    desk: match.stageLabel || match.oemStatus || "",
    days,
    docs: match.hasDocument !== false,
    query: match.hasInQuery ? (match.queryRemark || "Euler is asking") : "",
    scheme: row,
    euler: null,
    job: "",
    bucket: "waiting",
    status: "Waiting on Euler",
    next: "Open",
    tone: "info",
  };

  if (row.claimStatus === "Dropped") {
    file.bucket = "dropped";
    file.status = "Dropped";
    file.next = "Dropped";
    file.tone = "neutral";
    return file;
  }
  if (paid) {
    file.bucket = "paid";
    file.status = "Paid";
    file.next = "Open";
    file.tone = "neutral";
    return file;
  }
  if (state === "rejected" || (row.claimStatus === "Rejected" && state !== "filed" && state !== "accepted")) {
    file.bucket = "work";
    file.job = "rejected";
    file.status = "File again";
    file.next = "File in Coulson";
    file.tone = "danger";
    return file;
  }
  if (!row.manual && state === "not_filed") {
    file.bucket = "work";
    file.job = "not_filed";
    file.status = "File in Euler";
    file.next = "File in Coulson";
    file.tone = "danger";
    return file;
  }
  if (state === "cancelled" || row.claimStatus === "Cancelled" || match.oemStatus === "Cancelled") {
    file.bucket = "work";
    file.job = "relink";
    file.status = "Cancelled — relink";
    file.next = "Relink";
    file.tone = "warning";
    return file;
  }
  if (state === "unmapped") {
    file.bucket = "work";
    file.job = "match";
    file.status = "Check match";
    file.next = "Match";
    file.tone = "warning";
    return file;
  }
  if (match.hasInQuery) {
    file.bucket = "work";
    file.job = "asking";
    file.status = "Euler asking";
    file.next = "Open";
    file.tone = "warning";
    return file;
  }
  if ((state === "filed" || state === "accepted") && match.hasDocument === false) {
    file.bucket = "work";
    file.job = "docs";
    file.status = "Upload doc in Euler";
    file.next = "Open";
    file.tone = "warning";
    return file;
  }
  if (state === "accepted" || row.claimStatus === "Approved" || row.claimStatus === "Partial") {
    if (due > 0.01) {
      file.bucket = "collect";
      file.status = "Euler approved";
      file.next = "Record money";
      file.tone = "success";
      return file;
    }
    file.bucket = "paid";
    file.status = "Paid";
    file.next = "Open";
    file.tone = "neutral";
    return file;
  }
  if (state === "filed" || row.claimStatus === "Submitted") {
    file.status = waitingLabel(desk, days);
    if (days > 15) {
      file.bucket = "work";
      file.job = "overdue";
      file.next = "Chase Euler";
      file.tone = "warning";
      return file;
    }
    file.bucket = "waiting";
    file.next = "Wait";
    file.tone = "info";
    return file;
  }
  if (due > 0.01) {
    file.bucket = "work";
    file.status = row.claimStatus || "Open";
    file.next = "Open";
    file.tone = "neutral";
    return file;
  }
  file.bucket = "paid";
  file.status = "Paid";
  file.next = "Open";
  file.tone = "neutral";
  return file;
}

function eulerVehicle(row) {
  const lines = rowLineItems(row);
  const chassis = lines.flatMap(lineChassisList).find(Boolean) || row.chassis || row.chassisNumber || "";
  const invoice = lines.map((li) => li.sourceInvoiceNumber).find(Boolean) || "";
  return { chassis, invoice };
}

export function eulerFile(row) {
  const job = eulerClaimJob(row);
  const vehicle = eulerVehicle(row);
  const days = Number(row.stageDays || 0);
  const desk = shortDesk(row.stageLabel || row.status || "");
  const rejectedOpen = row.status === "Rejected" && (
    row.needsResubmission
    || (!String(row.resubmittedBy || "").trim() && !String(row.registerMatch?.resubmittedBy || "").trim())
  );
  const trail = [{
    claimNumber: row.claimNumber || "",
    oemStatus: row.status || "",
    stageLabel: row.stageLabel || "",
    stageDays: days,
    createdAt: row.createdDate || row.createdAt || "",
    rejectedDate: row.rejectedDate || "",
    rejectedBy: row.rejectedBy || "",
    amount: Number(row.claimedAmount || 0),
    current: true,
  }];
  const file = {
    id: `euler-${row.claimNumber}`,
    kind: "euler",
    customer: rowLeadIds(row).length ? "Euler claim" : "Euler claim, no lead",
    leadId: rowLeadIds(row)[0] || "",
    chassis: vehicle.chassis,
    invoice: vehicle.invoice,
    component: rowLineItems(row).map((li) => li.claimType || li.description).filter(Boolean)[0] || "Euler claim",
    due: Number(row.claimedAmount || 0),
    eligible: Number(row.claimedAmount || 0),
    received: 0,
    bookingDate: "",
    claimNo: row.claimNumber || "",
    trail,
    desk: row.stageLabel || row.status || "",
    days,
    docs: row.hasDocument !== false,
    query: row.hasInQuery ? (row.queryRemark || "Euler is asking") : "",
    scheme: null,
    euler: row,
    job: job || (rejectedOpen ? "rejected" : ""),
    bucket: "work",
    status: "Match lead",
    next: "Match",
    tone: "warning",
  };
  if (job === "missing_chassis" || !claimHasVehicle(row)) {
    file.customer = "Chassis missing";
    file.status = "Sync from Euler";
    file.next = "Sync";
    file.job = "missing_chassis";
    return file;
  }
  if (rejectedOpen) {
    file.status = "File again";
    file.next = "File in Coulson";
    file.tone = "danger";
    file.job = "rejected";
    return file;
  }
  if (job === "no_lead") {
    file.status = "Match lead";
    file.next = "Match";
    return file;
  }
  if (row.hasInQuery) {
    file.status = "Euler asking";
    file.next = "Open";
    file.job = "asking";
    return file;
  }
  file.bucket = days > 15 ? "work" : "waiting";
  file.status = waitingLabel(desk, days);
  file.next = days > 15 ? "Chase Euler" : "Wait";
  file.tone = days > 15 ? "warning" : "info";
  return file;
}

export function buildClaimFiles(scheme, euler) {
  const files = (Array.isArray(scheme) ? scheme : [])
    .filter((row) => row.claimStatus !== "Dropped")
    .map(schemeFile);
  const covered = new Set();
  for (const file of files) {
    if (file.claimNo) covered.add(String(file.claimNo).toUpperCase());
    for (const step of file.trail) {
      if (step.claimNumber) covered.add(String(step.claimNumber).toUpperCase());
    }
  }
  for (const row of Array.isArray(euler) ? euler : []) {
    const num = String(row.claimNumber || "").toUpperCase();
    if (num && covered.has(num)) continue;
    const job = eulerClaimJob(row);
    const rejectedOpen = row.status === "Rejected" && (
      row.needsResubmission || !String(row.resubmittedBy || "").trim()
    );
    if (job === "missing_chassis" || job === "no_lead" || rejectedOpen || row.hasInQuery) {
      files.push(eulerFile(row));
    }
  }
  return files;
}

export function fileSearchBlob(file) {
  return [
    file.customer,
    file.leadId,
    file.chassis,
    file.invoice,
    file.claimNo,
    file.component,
    file.status,
    file.query,
    ...(file.trail || []).map((step) => `${step.claimNumber || ""} ${step.oemStatus || ""}`),
  ].join(" ").toLowerCase();
}

function inBookingPeriod(bookingDate, period) {
  if (!period || (!period.month && !period.year)) return true;
  const day = String(bookingDate || "").slice(0, 10);
  if (period.month) return day.startsWith(period.month);
  if (period.year) return day.startsWith(String(period.year));
  return true;
}

export function fileVisible(file, { filter = "work", q = "", period = null } = {}) {
  if (!file || file.bucket === "dropped") return false;
  const needle = String(q || "").trim().toLowerCase();
  if (needle && !fileSearchBlob(file).includes(needle)) return false;
  if (filter !== "all" && file.bucket !== filter) return false;
  if ((filter === "all" || filter === "paid") && file.kind === "scheme") {
    return inBookingPeriod(file.bookingDate, period);
  }
  // Euler rows have no booking date. Keep them on All when a month is selected.
  return true;
}
