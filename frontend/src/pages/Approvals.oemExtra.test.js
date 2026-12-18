/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("../lib/api", () => ({
  get: () => Promise.resolve([{
    requestId: "LR26000055",
    customerName: "OEM Wait",
    mobile: "9876500055",
    interestedModel: "Turbo Max",
    variant: "Maxx (PV)",
    executive: "Amit",
    status: "pending",
    budget: 500000,
    kycComplete: true,
    kycMissing: [],
    dealSheetMissing: false,
    oemExtraProofMissing: true,
    oemExtraSupportReceived: 7000,
    documents: [],
  }]),
  post: jest.fn(),
  uploadFile: jest.fn(),
  downloadFile: jest.fn(),
  apiErrorMessage: (e, fallback) => fallback,
}));
jest.mock("../context/AuthContext", () => ({
  useAuth: () => ({ canApproveLeads: true, isExecutive: false, isSalesGm: false }),
}));
jest.mock("../lib/pwa", () => ({ enableApproverPush: () => Promise.resolve({ ok: false }) }));

import Approvals from "./Approvals";

test("approve stays enabled when OEM Extra proof is still missing", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<Approvals />);
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const btn = host.querySelector('[data-testid="approve-LR26000055"]');
  expect(btn).toBeTruthy();
  expect(btn.disabled).toBe(false);
  expect(btn.title || "").toMatch(/Mark Delivered/i);
  await act(async () => { root.unmount(); });
  host.remove();
});
