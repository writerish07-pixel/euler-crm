/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("../lib/api", () => ({
  get: () => Promise.resolve([
    { staffId: "ST1", name: "Amit", role: "executive", status: "Active", reports: [] },
    { staffId: "ST2", name: "Desk", role: "accounts", status: "Active", reports: [] },
  ]),
  post: jest.fn(() => Promise.resolve({})),
  put: jest.fn(() => Promise.resolve({})),
  del: jest.fn(() => Promise.resolve({})),
  apiErrorMessage: (e, fallback) => fallback,
}));

import Staff from "./Staff";

async function render() {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => { root.render(<Staff />); });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return { host, root };
}

afterEach(() => { document.body.innerHTML = ""; });

test("Staff & Reports role list includes CRM and keeps the existing roles", async () => {
  const { host } = await render();
  const add = host.querySelector('[data-testid="add-staff-btn"]');
  await act(async () => { add.click(); });
  const select = document.querySelector('[data-testid="staff-role"]');
  const labels = [...select.options].map((o) => o.textContent);
  expect(labels).toEqual([
    "Executive", "Team Leader", "Showroom Admin", "Sales GM", "ASM", "RM",
    "Owner", "Accounts", "CRM",
  ]);
  expect(host.textContent).toContain("Accounts");
});
