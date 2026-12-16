import { claimHasVehicle, eulerClaimJob, lineChassisList, rowLeadIds, rowLineItems } from "./claimMatch";

export const CLAIM_FILTERS = [
  { id: "work", label: "Needs work" },
  { id: "waiting", label: "Waiting on Euler" },
  { id: "collect", label: "Collect money" },
  { id: "paid", label: "Paid" },
  { id: "all", label: "All" },
];

export const CLAIM_BUCKETS = ["work", "waiting", "collect", "paid"];

export const COULSON_DESKS = [
  "RM Approval Pending",
  "Dealer Development Department Approval Pending",
  "Expansion Team Approval Pending",
  "Sales Department Approval Pending",
  "Finance Department Approval Pending",
  "Credit Note Generation Pending",
  "Sales Invoice Generation Pending",
];

export const WORK_PARTS = [
  { id: "not_filed", label: "Not filed" },
  { id: "rejected", label: "Rejected, file again" },
  { id: "docs", label: "Missing document" },
  { id: "overdue", label: "Waiting over 15 days" },
  { id: "match", label: "Match or relink" },
  { id: "asking", label: "Euler asking" },
  { id: "other", label: "Other" },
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

function currentStep(trail, claimNo) {
  const steps = Array.isArray(trail) ? trail : [];
  return steps.find((step) => step.current)
    || steps.find((step) => step.claimNumber === claimNo)
    || steps[steps.length - 1]
    || {};
}

export function coulsonWords(file) {
  if (!file?.claimNo) return "Not filed in Coulson";
  const step = currentStep(file.trail, file.claimNo);
  return step.oemStatus || file.desk || "Filed in Coulson";
}

export function claimBucket(file) {
  return CLAIM_BUCKETS.includes(file?.bucket) ? file.bucket : "work";
}

export function pileCounts(files) {
  const counts = { work: 0, waiting: 0, collect: 0, paid: 0, all: 0 };
  for (const file of Array.isArray(files) ? files : []) {
    if (!file || file.bucket === "dropped") continue;
    counts[claimBucket(file)] += 1;
    counts.all += 1;
  }
  return counts;
}

export function workPart(file) {
  if (file?.job === "not_filed") return "not_filed";
  if (file?.job === "rejected") return "rejected";
  if (file?.job === "docs") return "docs";
  if (file?.job === "overdue") return "overdue";
  if (file?.job === "match" || file?.job === "relink" || file?.job === "missing_chassis" || file?.next === "Match" || file?.next === "Relink") return "match";
  if (file?.job === "asking" || file?.query) return "asking";
  return "other";
}

export function coulsonDeskCounts(buckets) {
  const byStatus = new Map((Array.isArray(buckets) ? buckets : []).map((row) => [row.status, Number(row.count || 0)]));
  return COULSON_DESKS.map((status) => ({ status, count: byStatus.get(status) || 0 }));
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
  const shared = {};
  for (const file of files) {
    const num = String(file.claimNo || "").toUpperCase();
    if (num) shared[num] = (shared[num] || 0) + 1;
  }
  for (const file of files) {
    file.bucket = claimBucket(file);
    file.coulson = coulsonWords(file);
    const num = String(file.claimNo || "").toUpperCase();
    file.shared = num ? shared[num] || 0 : 0;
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
    file.coulson,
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
  if (filter !== "all" && claimBucket(file) !== filter) return false;
  if ((filter === "all" || filter === "paid") && file.kind === "scheme") {
    return inBookingPeriod(file.bookingDate, period);
  }
  // Euler rows have no booking date. Keep them on All when a month is selected.
  return true;
}
