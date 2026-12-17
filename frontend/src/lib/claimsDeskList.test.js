/**
 * @jest-environment node
 */
import { appClaimFiles, buildClaimFiles, chassisTrail, claimAmountMismatch, claimIsComplete, coulsonClaimNumbers, coulsonClaimTrail, coulsonDeskCounts, coulsonRegisterCounts, fileVisible, liveCoulsonRows, missingFromCoulson, pileCounts, schemeFile, workPart } from "./claimsDeskList";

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
  expect(schemeFile(unfiled).status).toBe("Not in Coulson");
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

test("a manual app claim with no Coulson number is not in Coulson", () => {
  const file = schemeFile({
    ...unfiled,
    claimId: "M1",
    manual: true,
    claimStatus: "Submitted",
    oemMatch: {},
  });
  expect(file.next).toBe("File in Coulson");
  expect(file.status).toBe("Not in Coulson");
  expect(missingFromCoulson({ ...file, kind: "scheme", scheme: { oemMatch: {} } })).toBe(true);
  expect(file.coulson || "Not filed in Coulson").toBe("Not filed in Coulson");
});

test("Credit Note Generated and Settled are paid, and Bill Posted in SAP is not", () => {
  const paid = schemeFile({
    ...approved,
    claimId: "C-CN",
    claimStatus: "Submitted",
    oemMatch: {
      state: "accepted",
      oemStatus: "Credit Note Generated",
      stageDays: 22,
      stageSinceDate: "2026-11-20",
      hasDocument: true,
      currentClaimNumber: "AF-CN",
      claimNumbers: ["AF-CN"],
      trail: [{ claimNumber: "AF-CN", oemStatus: "Credit Note Generated", current: true, stageSinceDate: "2026-11-20" }],
    },
  });
  expect(paid.bucket).toBe("paid");
  expect(paid.next).toBe("Open");
  expect(paid.status).toBe("Credit Note Generated");
  const settled = schemeFile({
    ...approved,
    claimId: "C-SET",
    oemMatch: {
      state: "accepted",
      oemStatus: "Settled",
      hasDocument: true,
      currentClaimNumber: "AF-SET",
      claimNumbers: ["AF-SET"],
      trail: [{ claimNumber: "AF-SET", oemStatus: "Settled", current: true }],
    },
  });
  expect(settled.bucket).toBe("paid");
  expect(settled.next).toBe("Open");
  const sap = schemeFile({
    ...approved,
    claimId: "C-SAP",
    claimStatus: "Submitted",
    oemMatch: {
      state: "filed",
      oemStatus: "Bill Posted in SAP",
      stageDays: 4,
      hasDocument: true,
      currentClaimNumber: "AF-SAP",
      claimNumbers: ["AF-SAP"],
      trail: [{ claimNumber: "AF-SAP", oemStatus: "Bill Posted in SAP", current: true }],
    },
  });
  expect(sap.bucket).toBe("waiting");
  expect(sap.next).toBe("Wait");
  expect(sap.status).toBe("Bill Posted in SAP");
});

test("Credit Note Generated with money still due is not Needs work", () => {
  const row = {
    ...approved,
    claimId: "C-CN",
    claimStatus: "Submitted",
    oemMatch: {
      state: "filed",
      oemStatus: "Credit Note Generated",
      stageDays: 22,
      stageSinceDate: "2026-11-20",
      hasDocument: true,
      currentClaimNumber: "AF-CN",
      claimNumbers: ["AF-CN"],
      trail: [{ claimNumber: "AF-CN", oemStatus: "Credit Note Generated", current: true, stageSinceDate: "2026-11-20" }],
    },
  };
  const file = schemeFile(row);
  expect(file.bucket).toBe("paid");
  expect(file.next).toBe("Open");
  expect(file.status).toBe("Credit Note Generated");
});

test("Expansion Team counts as Dealer Development, and chassis trail keeps every Coulson claim", () => {
  const files = appClaimFiles([unfiled, approved]);
  expect(files).toHaveLength(2);
  expect(missingFromCoulson(files.find((file) => file.id === "C1"))).toBe(true);
  const rows = [
    { claimNumber: "AF-1", status: "Expansion Team Approval Pending", createdDate: "2026-11-01", lineItems: [{ chassis: "CHS1" }], registerMatch: { state: "unknown_lead" } },
    { claimNumber: "AF-2", status: "Rejected", createdDate: "2026-10-01", rejectedDate: "2026-10-13", lineItems: [{ chassis: "CHS1" }], registerMatch: { state: "in_register" } },
  ];
  const counts = coulsonRegisterCounts(rows);
  expect(counts.find((row) => row.status === "Dealer Development Department Approval Pending").count).toBe(1);
  expect(counts.find((row) => row.status === "Sales Invoice Generation Pending").count).toBe(0);
  expect(liveCoulsonRows([...rows, { claimNumber: "AF-GONE", missingFromOem: true }])).toHaveLength(2);
  expect(missingFromCoulson({ ...files.find((file) => file.id === "C-DUE"), claimNo: "AF-DUE", trail: [{ claimNumber: "AF-DUE" }] }, coulsonClaimNumbers(rows), true)).toBe(true);
  const trail = chassisTrail("CHS1", files, rows);
  expect(trail.coulson.map((row) => row.claimNumber)).toEqual(["AF-2", "AF-1"]);
  expect(trail.app.some((file) => file.chassis === "CHS1")).toBe(true);
});

test("a rejected Coulson claim trails forward through each refile", () => {
  const rows = [
    { claimNumber: "AF-OLD", status: "Rejected", resubmittedBy: "AF-MID", rejectedDate: "2026-08-19", rejectedBy: "Siddhartha Sharma (RM)", createdDate: "2026-07-29" },
    { claimNumber: "AF-MID", status: "Rejected", resubmittedBy: "AF-NEW", rejectedDate: "2026-10-23", createdDate: "2026-09-01" },
    { claimNumber: "AF-NEW", status: "Sales Department Approval Pending", createdDate: "2026-10-24", stageSinceDate: "2026-12-10", stageDays: 6 },
    { claimNumber: "AF-OTHER", status: "Settled", createdDate: "2026-08-01" },
  ];
  const trail = coulsonClaimTrail(rows[0], rows);
  expect(trail.map((step) => step.claimNumber)).toEqual(["AF-OLD", "AF-MID", "AF-NEW"]);
  expect(trail.map((step) => step.current)).toEqual([false, false, true]);
  expect(trail[0].rejectedDate).toBe("2026-08-19");
});

test("complete claims are the paid files, and a Coulson amount gap is a mismatch", () => {
  const pending = schemeFile(unfiled);
  expect(claimIsComplete(pending)).toBe(false);
  const paid = schemeFile({
    ...approved,
    claimId: "C-DONE",
    claimStatus: "Received",
    receivedAmount: 5000,
    eligibleClaim: 5000,
  });
  expect(claimIsComplete(paid)).toBe(true);
  expect(claimAmountMismatch({ scheme: { eligibleClaim: 5000, coulsonAmount: 4200, amountMismatch: true } })).toBe(true);
  expect(claimAmountMismatch({ scheme: { eligibleClaim: 5000, coulsonAmount: 5000 } })).toBe(false);
});

test("Coulson debit-note counts stay on the Coulson status words", () => {
  const desks = coulsonDeskCounts([
    { status: "Sales Department Approval Pending", count: 35 },
    { status: "RM Approval Pending", count: 5 },
  ]);
  expect(desks.find((desk) => desk.status === "Sales Department Approval Pending").count).toBe(35);
  expect(desks.find((desk) => desk.status === "Finance Department Approval Pending").count).toBe(0);
});
