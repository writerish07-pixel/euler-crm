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

/** Words on the Coulson claim register. Expansion Team is stored, Dealer Development is shown. */
export const COULSON_REGISTER = [
  "RM Approval Pending",
  "Dealer Development Department Approval Pending",
  "Sales Department Approval Pending",
  "Finance Department Approval Pending",
  "Credit Note Generation Pending",
  "Sales Invoice Generation Pending",
  "Credit Note Generated",
  "Sales Invoice Generated",
  "Bill Posted in SAP",
  "Settled",
  "Rejected",
  "Cancelled",
];

const PAID = ["Credit Note Generated", "Settled"];
const AWAITING_SETTLE = ["Sales Invoice Generated", "Bill Posted in SAP"];

export function registerStatus(status) {
  const text = String(status || "");
  if (text === "Expansion Team Approval Pending") return "Dealer Development Department Approval Pending";
  return text;
}

export function coulsonSettled(status) {
  return PAID.includes(String(status || ""));
}

export function coulsonPaid(status) {
  return coulsonSettled(status);
}

export function coulsonAwaitingSettle(status) {
  return AWAITING_SETTLE.includes(String(status || ""));
}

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
  return registerStatus(step.oemStatus || file.desk || "Filed in Coulson");
}

export function ageLine(days, since) {
  const n = Number(days || 0);
  if (!since && !n) return "";
  const when = since ? ` since ${since}` : "";
  return `${n} day${n === 1 ? "" : "s"}${when}`;
}

export function claimBucket(file) {
  return CLAIM_BUCKETS.includes(file?.bucket) ? file.bucket : "work";
}

export function claimIsComplete(file) {
  if (!file || file.bucket === "dropped") return false;
  if (file.bucket === "paid") return true;
  const status = String(file.scheme?.claimStatus || file.status || "");
  return status === "Received";
}

export function claimAmountMismatch(file) {
  const row = file?.scheme || file || {};
  if (row.amountMismatch) return true;
  const coulson = Number(row.coulsonAmount || 0);
  const eligible = Number(row.eligibleClaim || file?.eligible || 0);
  return coulson > 0 && Math.abs(eligible - coulson) > 1;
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
    coulsonAmount: Number(row.coulsonAmount || 0),
    amountMismatch: Boolean(row.amountMismatch),
    received: Number(row.receivedAmount || 0),
    bookingDate: row.bookingDate || "",
    claimNo: currentClaim(row),
    trail,
    desk: match.stageLabel || match.oemStatus || "",
    days,
    since: match.stageSinceDate || "",
    rejectedDate: match.rejectedDate || (trail.find((step) => step.current) || {}).rejectedDate || "",
    rejectedBy: match.rejectedBy || "",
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
  if (!file.claimNo) {
    file.bucket = "work";
    file.job = "not_filed";
    file.status = "Not in Coulson";
    file.next = "File in Coulson";
    file.tone = "danger";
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
  const generated = registerStatus(match.oemStatus || currentStep(trail, currentClaim(row)).oemStatus || "");
  if (coulsonPaid(generated)) {
    file.bucket = "paid";
    file.status = generated;
    file.next = "Open";
    file.tone = "success";
    return file;
  }
  if (coulsonAwaitingSettle(generated)) {
    file.status = generated;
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
  const coulsonStatus = registerStatus(match.oemStatus || currentStep(trail, currentClaim(row)).oemStatus || "");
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
    since: row.stageSinceDate || "",
    rejectedDate: row.rejectedDate || "",
    rejectedBy: row.rejectedBy || "",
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

export function appClaimFiles(scheme) {
  return (Array.isArray(scheme) ? scheme : [])
    .filter((row) => row.claimStatus !== "Dropped")
    .map((row) => {
      const file = schemeFile(row);
      file.coulson = coulsonWords(file);
      file.bucket = claimBucket(file);
      return file;
    });
}

export function liveCoulsonRows(rows) {
  return (Array.isArray(rows) ? rows : []).filter((row) => row && !row.missingFromOem);
}

export function coulsonClaimNumbers(rows) {
  return new Set(liveCoulsonRows(rows)
    .map((row) => String(row.claimNumber || "").toUpperCase())
    .filter(Boolean));
}

export function missingFromCoulson(file, coulsonNumbers, coulsonLoaded = false) {
  if (!file || file.kind !== "scheme") return false;
  const state = file.scheme?.oemMatch?.state || "";
  if (!file.claimNo || state === "not_filed") return true;
  if (!coulsonLoaded) return false;
  const nums = [file.claimNo, ...(file.trail || []).map((step) => step.claimNumber)]
    .map((num) => String(num || "").toUpperCase())
    .filter(Boolean);
  const held = coulsonNumbers instanceof Set ? coulsonNumbers : new Set(coulsonNumbers || []);
  return !nums.some((num) => held.has(num));
}

export function missingFromApp(row) {
  const state = row?.registerMatch?.state || "";
  return state !== "in_register";
}

export function coulsonRegisterCounts(rows) {
  const counts = Object.fromEntries(COULSON_REGISTER.map((status) => [status, 0]));
  for (const row of Array.isArray(rows) ? rows : []) {
    const status = registerStatus(row?.status);
    if (status in counts) counts[status] += 1;
    else if (status) counts[status] = (counts[status] || 0) + 1;
  }
  return Object.entries(counts).map(([status, count]) => ({ status, count }));
}

export function chassisKey(value) {
  return String(value || "").replace(/\s+/g, "").trim().toUpperCase();
}

export function eulerChassisList(row) {
  const lines = rowLineItems(row);
  const found = [
    ...lines.flatMap(lineChassisList),
    row?.chassis,
    row?.chassisNumber,
  ].map(chassisKey).filter(Boolean);
  return [...new Set(found)];
}

export function groupCoulsonByChassis(rows) {
  const groups = [];
  const index = new Map();
  for (const row of Array.isArray(rows) ? rows : []) {
    const keys = eulerChassisList(row);
    for (const chassis of (keys.length ? keys : ["No chassis"])) {
      let group = index.get(chassis);
      if (!group) {
        group = { chassis, claims: [] };
        index.set(chassis, group);
        groups.push(group);
      }
      group.claims.push(row);
    }
  }
  for (const group of groups) {
    group.claims.sort((a, b) => String(a.createdAt || a.createdDate || "").localeCompare(String(b.createdAt || b.createdDate || "")));
  }
  groups.sort((a, b) => a.chassis.localeCompare(b.chassis));
  return groups;
}

export function coulsonClaimTrail(row, rows) {
  const list = Array.isArray(rows) ? rows : [];
  const byNumber = new Map(list.map((item) => [item.claimNumber, item]));
  const previous = new Map();
  for (const item of list) {
    if (item?.resubmittedBy) previous.set(item.resubmittedBy, item);
  }
  let start = row || {};
  const seen = new Set();
  while (previous.get(start.claimNumber) && !seen.has(start.claimNumber)) {
    seen.add(start.claimNumber);
    start = previous.get(start.claimNumber);
  }
  const chain = [];
  let cursor = start;
  seen.clear();
  while (cursor && cursor.claimNumber && !seen.has(cursor.claimNumber)) {
    seen.add(cursor.claimNumber);
    chain.push(cursor);
    cursor = cursor.resubmittedBy ? byNumber.get(cursor.resubmittedBy) : null;
  }
  if (!chain.length && row) chain.push(row);
  return chain.map((item, index) => ({
    claimNumber: item.claimNumber || "",
    oemStatus: item.status || "",
    stageLabel: item.stageLabel || "",
    stageDays: Number(item.stageDays || 0),
    stageSinceDate: item.stageSinceDate || "",
    createdAt: item.createdDate || item.createdAt || "",
    rejectedDate: item.rejectedDate || "",
    rejectedBy: item.rejectedBy || "",
    amount: Number(item.claimedAmount || 0),
    current: index === chain.length - 1,
  }));
}

export function chassisTrail(chassis, schemeFiles, eulerRows) {
  const want = chassisKey(chassis);
  return {
    chassis: want,
    app: (schemeFiles || []).filter((file) => chassisKey(file.chassis) === want),
    coulson: (eulerRows || []).filter((row) => eulerChassisList(row).includes(want))
      .sort((a, b) => String(a.createdAt || a.createdDate || "").localeCompare(String(b.createdAt || b.createdDate || ""))),
  };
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
