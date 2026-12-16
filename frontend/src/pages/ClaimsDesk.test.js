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
          receivedAmount: 0,
          chassisNumber: "CHS1",
          invoiceNumber: "INV1",
          oemMatch: { state: "not_filed", claimNumbers: [], trail: [] },
          claimStatus: "Pending",
        },
        {
          claimId: "C2",
          leadId: "LD2",
          customer: "Sita",
          component: "Consumer Offer",
          componentKey: "consumerDiscount",
          eligibleClaim: 2000,
          receivedAmount: 2000,
          oemMatch: { state: "accepted", claimNumbers: ["DN2"], currentClaimNumber: "DN2", trail: [{ claimNumber: "DN2", oemStatus: "Settled", current: true }] },
          claimStatus: "Received",
        },
        {
          claimId: "C3",
          leadId: "LD3",
          customer: "Rejected Extra",
          component: "OEM Extra Support",
          componentKey: "oemExtraSupport",
          eligibleClaim: 25000,
          receivedAmount: 0,
          chassisNumber: "CHS3",
          invoiceNumber: "INV3",
          claimStatus: "Submitted",
          oemMatch: {
            state: "filed",
            oemStatus: "RM Approval Pending",
            stageLabel: "RM Approval",
            stageDays: 2,
            hasDocument: true,
            currentClaimNumber: "AF-NEW",
            claimNumbers: ["AF-OLD", "AF-NEW"],
            trail: [
              { claimNumber: "AF-OLD", oemStatus: "Rejected", current: false, rejectedDate: "2026-10-13", rejectedBy: "Ritesh Roy" },
              { claimNumber: "AF-NEW", oemStatus: "RM Approval Pending", current: true },
            ],
          },
        },
      ]);
    }
    if (url === "/oem-claims/summary") {
      return Promise.resolve({
        total: 1,
        totals: { claimed: 8000, approved: 0, openClaimed: 8000 },
        mirror: { missingVehicle: 0, withVehicle: 1, missingDocument: 0 },
        buckets: [{ status: "Sales Department Approval Pending", count: 35 }],
        rejected: [],
        invoiceConflicts: [],
      });
    }
    if (url === "/oem-claims") {
      return Promise.resolve([{
        claimNumber: "DN9",
        status: "Dealer Development Department Approval Pending",
        claimedAmount: 8000,
        approvedAmount: 0,
        createdDate: "2026-11-27",
        stageLabel: "Dealer Development Approval",
        stageDays: 10,
        lineItems: [
          { lineId: "L1", description: "Additional Support", chassis: "MD9TRAIL01", leadIds: [] },
        ],
        leadIds: [],
        linkedLineCount: 0,
        registerMatch: { state: "unknown_lead" },
        terminal: false,
      }]);
    }
    return Promise.resolve([]);
  },
  post: jest.fn(() => Promise.resolve({})),
  apiErrorMessage: (_e, fallback) => fallback,
}));

import ClaimsDesk from "./ClaimsDesk";

beforeEach(() => {
  window.localStorage.removeItem(CLAIMS_DESK_KEY);
});

test("one claims list shows Needs work, the refile trail, and the old screens link", async () => {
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
  expect(el.textContent).toContain("Needs work");
  expect(el.textContent).toContain("Waiting on Euler");
  expect(el.textContent).toContain("Collect money");
  expect(el.textContent).toContain("These are our claim files. Coulson counts debit notes.");
  expect(el.textContent).toContain("Coulson debit notes");
  expect(el.textContent).toContain("Sales Department Approval Pending");
  expect(el.textContent).toContain("claim files");
  expect(el.textContent).toContain("Ramesh");
  expect(el.textContent).toContain("Not filed in Coulson");
  expect(el.textContent).toContain("File in Coulson");
  expect(el.querySelector("[data-testid='claims-work-breakdown']").textContent).toContain("Not filed");
  expect(el.querySelector("[data-testid='claims-mobile-list']").textContent).toContain("File in Coulson");
  expect(el.textContent).toContain("Euler claim, no lead");
  expect(el.textContent).not.toContain("Jobs to do");
  expect(el.querySelector("[data-testid='claims-desk-switch']").textContent).toContain("Old claim screens");
  expect(el.textContent).not.toContain("Sita");

  const waiting = el.querySelector("[data-testid='claims-filter-waiting']");
  await act(async () => {
    waiting.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(el.textContent).toContain("Rejected Extra");
  expect(el.textContent).toContain("AF-OLD");
  expect(el.textContent).toContain("AF-NEW");
  expect(el.textContent).toContain("RM Approval Pending");
  expect(el.textContent).toContain("Waiting 2 days");

  const row = el.querySelector("[data-testid='row-C3']");
  await act(async () => {
    row.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  const trail = el.querySelector("[data-testid='claim-trail']");
  expect(trail).toBeTruthy();
  expect(trail.textContent).toContain("AF-OLD");
  expect(trail.textContent).toContain("Rejected");
  expect(trail.textContent).toContain("Ritesh Roy");
  expect(trail.textContent).toContain("AF-NEW");
  expect(trail.textContent).toContain("Current claim");

  const paid = el.querySelector("[data-testid='claims-filter-paid']");
  await act(async () => {
    paid.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); });
  expect(el.textContent).toContain("Sita");
  expect(el.textContent).toContain("Paid");
  await act(async () => { root.unmount(); });
  el.remove();
});
