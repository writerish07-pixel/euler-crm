/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
const mockGet = jest.fn();
jest.mock("../lib/api", () => ({
  get: (...args) => mockGet(...args),
  post: jest.fn(),
  apiErrorMessage: (e, fallback) => fallback,
}));
jest.mock("../context/AuthContext", () => ({
  useAuth: () => ({ isOwner: true }),
}));
jest.mock("../components/LeadLink", () => ({
  LeadLink: ({ subtitle }) => <span>{subtitle}</span>,
  useLeadDrawer: () => ({ openLead: jest.fn(), drawer: null }),
}));

import BodyChangeRegister from "./BodyChangeRegister";

test("body change register lists company bill beside the customer bill", async () => {
  mockGet.mockResolvedValue({
    rows: [{
      chassis: "MD9EVDAD26L217086",
      invoiceNumber: "AF-122-I26270307",
      soldDate: "2026-12-02",
      customerName: "shiv kumar yadav",
      companyVariant: "Maxx (FB)",
      companyBodyType: "FB",
      customerVariant: "Maxx (DV220)",
      customerBodyType: "DV220",
      bodyChange: "FB → DV220",
      invoiceAmount: 855000,
      crmVariant: "Maxx (DV220)",
      leadId: "",
    }],
    count: 1,
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<BodyChangeRegister />); });
  await act(async () => { await Promise.resolve(); });
  expect(mockGet).toHaveBeenCalledWith("/body-change-register", {});
  expect(host.textContent).toContain("MD9EVDAD26L217086");
  expect(host.textContent).toContain("Maxx (FB)");
  expect(host.textContent).toContain("Maxx (DV220)");
  expect(host.textContent).toContain("FB → DV220");
  expect(host.textContent).toContain("shiv kumar yadav");
  await act(async () => { root.unmount(); });
  host.remove();
});
