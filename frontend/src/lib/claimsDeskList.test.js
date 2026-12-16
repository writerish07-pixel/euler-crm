/**
 * @jest-environment node
 */
import { buildClaimFiles, coulsonDeskCounts, fileVisible, pileCounts, schemeFile, workPart } from "./claimsDeskList";

const unfiled = {
  claimId: "C1",
  leadId: "LD1",
  customer: "Ramesh",
  component: "OEM Extra Support",
  componentKey: "oemExtraSupport",
  eligibleClaim: 8000,
  receivedAmount: 0,
  claimStatus: "Pending",
  chassisNumber: "CHS1",
  invoiceNumber: "INV1",
  oemMatch: { state: "not_filed", claimNumbers: [], trail: [] },
};

const rejected = {
  ...unfiled,
  claimId: "C-REJ",
  customer: "Rejected Extra",
  claimStatus: "Rejected",
  oemMatch: {
    state: "rejected",
    currentClaimNumber: "AF-OLD",
    claimNumbers: ["AF-OLD"],
    trail: [{ claimNumber: "AF-OLD", oemStatus: "Rejected", current: true, rejectedBy: "Ritesh Roy" }],
  },
};

const refiled = {
  ...rejected,
  claimId: "C-REF",
  claimStatus: "Submitted",
  oemMatch: {
    state: "filed",
    oemStatus: "RM Approval Pending",
    stageLabel: "RM Approval",
    stageDays: 2,
    currentClaimNumber: "AF-NEW",
    claimNumbers: ["AF-OLD", "AF-NEW"],
    hasDocument: true,
    trail: [
      { claimNumber: "AF-OLD", oemStatus: "Rejected", current: false },
      { claimNumber: "AF-NEW", oemStatus: "RM Approval Pending", current: true },
    ],
  },
};

const approved = {
  ...unfiled,
  claimId: "C-DUE",
  claimStatus: "Approved",
  oemMatch: { state: "accepted", hasDocument: true, currentClaimNumber: "AF-DUE", claimNumbers: ["AF-DUE"], trail: [] },
};

const paid = {
  ...approved,
  claimId: "C-PAID",
  receivedAmount: 8000,
  claimStatus: "Received",
};

test("unfiled and rejected files stay on Needs work with the claim trail", () => {
  expect(schemeFile(unfiled).bucket).toBe("work");
  expect(schemeFile(unfiled).status).toBe("File in Euler");
  expect(buildClaimFiles([unfiled], [])[0].coulson).toBe("Not filed in Coulson");
  expect(schemeFile(unfiled).next).toBe("File in Coulson");
  const file = schemeFile(rejected);
  expect(file.bucket).toBe("work");
  expect(file.status).toBe("File again");
  expect(file.trail[0].claimNumber).toBe("AF-OLD");
});

test("a refiled claim leaves Needs work and keeps both claim ids", () => {
  const file = schemeFile(refiled);
  expect(file.bucket).toBe("waiting");
  expect(file.claimNo).toBe("AF-NEW");
  expect(file.trail.map((step) => step.claimNumber)).toEqual(["AF-OLD", "AF-NEW"]);
  expect(fileVisible(file, { filter: "work", q: "AF-OLD" })).toBe(false);
  expect(fileVisible(file, { filter: "waiting", q: "af-old" })).toBe(true);
});

test("approved outstanding money sits on Money due and received money sits on Paid", () => {
  expect(schemeFile(approved).bucket).toBe("collect");
  expect(schemeFile(approved).next).toBe("Record money");
  expect(schemeFile(paid).bucket).toBe("paid");
});

test("All keeps an unmatched Euler row when a booking month is selected", () => {
  const euler = [{
    claimNumber: "DN-OPEN",
    status: "Rejected",
    needsResubmission: true,
    resubmittedBy: "DN-PART",
    claimedAmount: 2000,
    lineItems: [{ chassis: "CHS-OPEN", sourceInvoiceNumber: "INV-OPEN", leadIds: [] }],
    leadIds: [],
    linkedLineCount: 0,
  }];
  const files = buildClaimFiles([], euler);
  const row = files.find((file) => file.claimNo === "DN-OPEN");
  expect(row.status).toBe("File again");
  expect(fileVisible(row, { filter: "all", period: { month: "2026-12" } })).toBe(true);
  expect(fileVisible(row, { filter: "work" })).toBe(true);
});

test("an unmatched Euler claim is one Needs work row and a covered claim is not repeated", () => {
  const euler = [{
    claimNumber: "DN9",
    status: "RM Approval Pending",
    claimedAmount: 5000,
    lineItems: [{ chassis: "CHS9", leadIds: [] }],
    leadIds: [],
    linkedLineCount: 0,
  }];
  const files = buildClaimFiles([refiled], euler);
  expect(files.some((file) => file.claimNo === "DN9" && file.status === "Match lead")).toBe(true);
  expect(files.filter((file) => (file.trail || []).some((step) => step.claimNumber === "AF-NEW")).length).toBe(1);
});

test("file piles add up to All and a shared Coulson note is named on each file", () => {
  const files = buildClaimFiles([
    unfiled,
    rejected,
    refiled,
    approved,
    paid,
    { ...refiled, claimId: "C-SHARE", customer: "Other", leadId: "LD9" },
  ], []);
  const piles = pileCounts(files);
  expect(piles.work + piles.waiting + piles.collect + piles.paid).toBe(piles.all);
  expect(piles.all).toBe(files.length);
  const shared = files.filter((file) => file.claimNo === "AF-NEW");
  expect(shared).toHaveLength(2);
  expect(shared.every((file) => file.shared === 2)).toBe(true);
  expect(files.find((file) => file.id === "C-REF").coulson).toBe("RM Approval Pending");
  expect(workPart(files.find((file) => file.id === "C1"))).toBe("not_filed");
});

test("Coulson debit-note counts stay on the Coulson status words", () => {
  const desks = coulsonDeskCounts([
    { status: "Sales Department Approval Pending", count: 35 },
    { status: "RM Approval Pending", count: 5 },
  ]);
  expect(desks.find((desk) => desk.status === "Sales Department Approval Pending").count).toBe(35);
  expect(desks.find((desk) => desk.status === "Finance Department Approval Pending").count).toBe(0);
});
