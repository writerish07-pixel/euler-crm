/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
const mockGet = jest.fn();
jest.mock("../lib/api", () => ({
  get: (...args) => mockGet(...args),
  put: jest.fn(),
  post: jest.fn(),
  apiErrorMessage: (_e, fallback) => fallback,
}));
jest.mock("./CrmLeadPanel", () => () => null);

import CrmDashboard from "./CrmDashboard";

test("CRM desk shows waiting replies and converted bookings", async () => {
  mockGet.mockResolvedValue({
    needsReply: 1,
    unread: 1,
    bookingCount: 1,
    excessReceived: 2500,
    waiting: [{ leadId: "LD1", customerName: "Asha", executive: "Amit", lastMessageText: "Call me" }],
    bookings: [{
      leadId: "LD2", customerName: "Ravi", bookingDate: "2026-12-01",
      previousExecutive: "Amit", customerOutstanding: 0, excessReceived: 2500,
    }],
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<MemoryRouter><CrmDashboard /></MemoryRouter>);
  });
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[data-testid="crm-dashboard"]')).toBeTruthy();
  expect(host.textContent).toMatch(/Asha/);
  expect(host.textContent).toMatch(/Ravi/);
  expect(host.textContent).not.toMatch(/Excess/);
  expect(host.textContent).not.toMatch(/Outstanding/);
  expect(mockGet).toHaveBeenCalledWith("/crm/dashboard");
  await act(async () => { root.unmount(); });
  host.remove();
});
