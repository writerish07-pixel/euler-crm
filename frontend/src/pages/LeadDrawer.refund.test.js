/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("../lib/api", () => ({
  get: (url) => {
    if (String(url).includes("/refund-position")) {
      return Promise.resolve({
        excessReceived: 80000,
        refundedAmount: 0,
        dealCancelled: true,
        doHeld: 50000,
        customerHeld: 30000,
        financeDos: [{ financeFileNumber: "FN26000001", financer: "Shriram", reversible: 50000 }],
      });
    }
    return Promise.resolve({});
  },
  post: jest.fn(() => Promise.resolve({})),
  put: jest.fn(),
  patch: jest.fn(),
  del: jest.fn(),
  apiErrorMessage: (_e, fallback) => fallback,
  apiErrorDetail: () => "",
  downloadFile: jest.fn(),
}));
jest.mock("../context/AuthContext", () => ({
  useAuth: () => ({ isOwner: true, isMoneyDesk: true }),
}));

import { PaymentsTab } from "./LeadDrawer";

test("cancelled lead with a finance DO offers DO reverse", async () => {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter>
        <PaymentsTab
          lead={{
            leadId: "LD-DO-1",
            customerName: "Cancelled DO",
            dealCancelled: true,
            excessReceived: 80000,
            refundedAmount: 0,
            totalReceived: 80000,
            customerPayable: 80000,
            customerOutstanding: 0,
          }}
          payments={[{
            receiptNumber: "PY1",
            amount: 50000,
            paymentMode: "Finance",
            financeFileNumber: "FN26000001",
            financerName: "Shriram",
            date: "2026-12-03",
          }]}
          masters={{ paymentModes: ["Cash", "UPI", "Cheque", "NEFT", "Finance"], financers: ["Shriram"] }}
          isOwner
          isMoneyDesk
          onSaved={() => {}}
        />
      </MemoryRouter>,
    );
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  const mode = host.querySelector("[data-testid='refund-mode']");
  expect(mode).toBeTruthy();
  expect([...mode.options].map((o) => o.value)).toContain("DO reverse");
  expect(host.textContent).toContain("Finance DO");
  await act(async () => {
    mode.value = "DO reverse";
    mode.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.querySelector("[data-testid='refund-do-file']")).toBeTruthy();
  expect(host.textContent).toContain("FN26000001");
  expect(host.textContent).toContain("Record DO reverse");
  await act(async () => { root.unmount(); });
  host.remove();
});
