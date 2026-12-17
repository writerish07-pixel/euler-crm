/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";
import { CLAIMS_DESK_KEY } from "../lib/claimsDeskMode";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("../context/AuthContext", () => ({
  useAuth: () => ({ canSyncOemClaims: false, isMoneyDesk: false }),
}));
jest.mock("../lib/api", () => ({
  get: (url) => {
    if (url === "/claims") {
      return Promise.resolve([
        {
          claimId: "C1",
          leadId: "LD1",
          customer: "Ramesh",
          component: "Consumer Offer",
          componentKey: "consumerDiscount",
          eligibleClaim: 5000,
          coulsonAmount: 4000,
          amountMismatch: true,
          receivedAmount: 0,
          chassisNumber: "CHS1",
          invoiceNumber: "INV1",
          oemMatch: { state: "not_filed", claimNumbers: [], trail: [] },
          claimStatus: "Pending",
        },
        {
          claimId: "C-CN",
          leadId: "LD2",
          customer: "Sakil",
          component: "Consumer Scheme",
          componentKey: "consumerDiscount",
          eligibleClaim: 25000,
          receivedAmount: 0,
          chassisNumber: "CHS2",
          invoiceNumber: "INV2",
          claimStatus: "Submitted",
          oemMatch: {
            state: "filed",
            oemStatus: "Credit Note Generated",
            stageDays: 9,
            stageSinceDate: "2026-12-07",
            hasDocument: true,
            currentClaimNumber: "AF-CN",
            claimNumbers: ["AF-CN"],
            trail: [{ claimNumber: "AF-CN", oemStatus: "Credit Note Generated", current: true, stageSinceDate: "2026-12-07", createdAt: "2026-12-03" }],
          },
        },
        {
          claimId: "C3",
          leadId: "LD3",
          customer: "Rejected Extra",
          component: "OEM Extra Support",
          componentKey: "oemExtraSupport",
          eligibleClaim: 25000,
          receivedAmount: 0,
          chassisNumber: "CHS1",
          invoiceNumber: "INV3",
          claimStatus: "Submitted",
          oemMatch: {
            state: "filed",
            oemStatus: "RM Approval Pending",
            stageLabel: "RM Approval",
            stageDays: 2,
            stageSinceDate: "2026-12-10",
            hasDocument: true,
            currentClaimNumber: "AF-NEW",
            claimNumbers: ["AF-OLD", "AF-NEW"],
            trail: [
              { claimNumber: "AF-OLD", oemStatus: "Rejected", current: false, rejectedDate: "2026-10-13", rejectedBy: "Ritesh Roy", createdAt: "2026-10-01" },
              { claimNumber: "AF-NEW", oemStatus: "RM Approval Pending", current: true, createdAt: "2026-10-14", stageSinceDate: "2026-12-10" },
            ],
          },
        },
      ]);
    }
    if (url === "/oem-claims/summary") {
      return Promise.resolve({
        total: 2,
        totals: { claimed: 8000, approved: 0, openClaimed: 8000 },
        mirror: { missingVehicle: 0, withVehicle: 2, missingDocument: 0 },
        buckets: [],
        rejected: [],
        invoiceConflicts: [],
      });
    }
    if (url === "/oem-claims") {
      return Promise.resolve([
        {
          claimNumber: "AF-OLD",
          status: "Rejected",
          claimedAmount: 5000,
          createdDate: "2026-10-01",
          rejectedDate: "2026-10-13",
          rejectedBy: "Ritesh Roy",
          resubmittedBy: "AF-NEW",
          needsResubmission: false,
          stageDays: 4,
          stageSinceDate: "2026-10-13",
          lineItems: [{ lineId: "L0", chassis: "CHS1", sourceInvoiceNumber: "INV3", leadIds: ["LD3"] }],
          leadIds: ["LD3"],
          registerMatch: { state: "in_register" },
        },
        {
          claimNumber: "AF-CN",
          status: "Credit Note Generated",
          claimedAmount: 25000,
          createdDate: "2026-12-03",
          stageDays: 9,
          stageSinceDate: "2026-12-07",
          lineItems: [{ lineId: "LCN", chassis: "CHS2", sourceInvoiceNumber: "INV2", leadIds: ["LD2"] }],
          leadIds: ["LD2"],
          registerMatch: { state: "in_register" },
        },
        {
          claimNumber: "AF-NEW",
          status: "RM Approval Pending",
          claimedAmount: 25000,
          createdDate: "2026-10-14",
          stageDays: 2,
          stageSinceDate: "2026-12-10",
          lineItems: [{ lineId: "LNEW", chassis: "CHS1", sourceInvoiceNumber: "INV3", leadIds: ["LD3"] }],
          leadIds: ["LD3"],
          registerMatch: { state: "in_register" },
        },
        {
          claimNumber: "DN9",
          status: "Dealer Development Department Approval Pending",
          claimedAmount: 8000,
          createdDate: "2026-11-27",
          stageLabel: "Dealer Development Approval",
          stageDays: 10,
          stageSinceDate: "2026-12-02",
          lineItems: [{ lineId: "L1", description: "Additional Support", chassis: "MD9TRAIL01", leadIds: [] }],
          leadIds: [],
          linkedLineCount: 0,
          registerMatch: { state: "unknown_lead" },
          terminal: false,
        },
      ]);
    }
    return Promise.resolve([]);
  },
  post: jest.fn(() => Promise.resolve({ booked: 0 })),
  apiErrorMessage: (_e, fallback) => fallback,
}));

import ClaimsDesk from "./ClaimsDesk";

beforeEach(() => {
  window.localStorage.removeItem(CLAIMS_DESK_KEY);
});

test("two claim tabs cross-check mismatches and keep the chassis trail", async () => {
  const el = document.createElement("div");
  document.body.appendChild(el);
  const root = createRoot(el);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <ClaimsDesk />
      </MemoryRouter>,
    );
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(el.textContent).toContain("Our claims");
  expect(el.textContent).toContain("Coulson claims");
  expect(el.textContent).toContain("In this app, not in Coulson");
  expect(el.textContent).toContain("In Coulson, not matched in this app");
  expect(el.textContent).toContain("Pending claims");
  expect(el.textContent).toContain("Complete claims");
  expect(el.textContent).toContain("Amount mismatch");
  expect(el.textContent).toContain("Ramesh");
  expect(el.textContent).toContain("Not filed in Coulson");
  expect(el.textContent).not.toContain("Sakil");
  expect(el.textContent).toContain("Credit note");
  expect(el.textContent).toContain("Settled");

  const complete = el.querySelector("[data-testid='claims-pile-complete']");
  await act(async () => {
    complete.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(el.textContent).toContain("Sakil");
  expect(el.textContent).toContain("Credit Note Generated");
  expect(el.querySelector("[data-testid='claims-next-C-CN']").textContent).toBe("Open");

  const pending = el.querySelector("[data-testid='claims-pile-pending']");
  await act(async () => {
    pending.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  const mismatch = el.querySelector("[data-testid='claims-pile-mismatch']");
  await act(async () => {
    mismatch.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(el.textContent).toContain("Ramesh");
  expect(el.textContent).toContain("Amount differs");

  await act(async () => {
    pending.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(el.querySelector("[data-testid='claims-missing-coulson']").textContent).toContain("1");
  expect(el.querySelector("[data-testid='claims-desk-switch']").textContent).toContain("Old claim screens");

  const row = el.querySelector("[data-testid='row-C3']");
  await act(async () => {
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  const trail = el.querySelector("[data-testid='claim-trail']");
  expect(trail.textContent).toContain("AF-OLD");
  expect(trail.textContent).toContain("Rejected");
  expect(trail.textContent).toContain("Ritesh Roy");
  expect(trail.textContent).toContain("AF-NEW");
  expect(trail.textContent).toContain("Refiled");

  const coulson = el.querySelector("[data-testid='claims-tab-coulson']");
  await act(async () => {
    coulson.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(el.textContent).toContain("Dealer Development Department Approval Pending");
  expect(el.textContent).toContain("Rejected");
  expect(el.textContent).toContain("days since last status");
  expect(el.textContent).toContain("Rejected");
  expect(el.textContent).toContain("Ritesh Roy");
  expect(el.textContent).toContain("Refiled as AF-NEW");
  expect(el.textContent).toContain("CHS1");

  const chassis = el.querySelector("[data-testid='coulson-chassis-CHS1'] button");
  await act(async () => {
    chassis.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  const chassisTrail = el.querySelector("[data-testid='chassis-claim-trail']");
  expect(chassisTrail.textContent).toContain("All claims on CHS1");
  expect(chassisTrail.textContent).toContain("AF-OLD");
  expect(chassisTrail.textContent).toContain("Rejected Extra");
  expect(chassisTrail.textContent).toContain("AF-NEW");
  await act(async () => { root.unmount(); });
  el.remove();
});
