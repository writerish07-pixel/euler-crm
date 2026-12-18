/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const mockAuth = { isField: false, isExecutive: false, isShowroomAdmin: false, canManageShowroom: false };
const leadGets = [];
const mockPeriodState = { month: "", year: "", params: {} };
let mockLeadListMode = "default";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
jest.mock("../lib/api", () => ({
  get: (url, params) => {
    const path = String(url);
    if (path === "/leads" || path.indexOf("/leads") === 0) {
      leadGets.push({ url: path, params: params || {} });
      if (mockLeadListMode === "period-miss") {
        if (params && (params.month || params.year)) return Promise.resolve([]);
        return Promise.resolve([{
          leadId: "LD26000271",
          customerName: "Kamal Sharma",
          currentStatus: "Delivered",
          deliveryDate: "2026-12-14",
          bookingDate: "2026-12-14",
        }]);
      }
      const rows = [
        {
          leadId: "LD26001001", customerName: "Approved Singh", currentStatus: "Booked",
          executive: "Amit", needsUpdate: true, dealVerifyMismatch: true,
          updateFlags: [{ code: "kyc", message: "KYC missing: Aadhaar front" }],
        },
        { leadId: "LD26001002", customerName: "Ready Ram", currentStatus: "Contacted", executive: "Amit", needsUpdate: false, updateFlags: [] },
        {
          leadId: "LD26001003", customerName: "Devang Deal", currentStatus: "Booked",
          executive: "Devang", needsUpdate: false, updateFlags: [],
        },
      ];
      const exec = params && params.executive;
      return Promise.resolve(exec ? rows.filter((r) => r.executive === exec) : rows);
    }
    if (path === "/masters") {
      return Promise.resolve({ executives: ["Amit", "Devang"], models: ["Turbo Max"] });
    }
    return Promise.resolve([]);
  },
  apiErrorMessage: (e, fallback) => fallback || String(e),
}));
jest.mock("../components/ReportActions", () => () => <div />);
jest.mock("../components/PeriodBar", () => () => <div />);
jest.mock("../lib/period", () => ({
  usePeriodState: () => ({
    month: mockPeriodState.month,
    year: mockPeriodState.year,
    params: mockPeriodState.params,
    onChange: () => {},
  }),
}));
jest.mock("../components/CallLink", () => () => <span />);
jest.mock("./LeadDrawer", () => () => null);
jest.mock("./LeadImport", () => () => null);
jest.mock("./NewLeadDrawer", () => () => null);
jest.mock("../components/CompleteFormatDrawer", () => () => null);
jest.mock("../context/AuthContext", () => ({
  useAuth: () => mockAuth,
}));

import Leads from "./Leads";

async function renderLeads(followup = false, initialEntry = "/leads") {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(
      <MemoryRouter initialEntries={[initialEntry]}>
        <Leads followup={followup} />
      </MemoryRouter>,
    );
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  return { host, root };
}

afterEach(() => {
  document.body.innerHTML = "";
  leadGets.length = 0;
  mockLeadListMode = "default";
  mockPeriodState.month = "";
  mockPeriodState.year = "";
  mockPeriodState.params = {};
  mockAuth.isShowroomAdmin = false;
  mockAuth.isExecutive = false;
  mockAuth.isField = false;
  mockAuth.canManageShowroom = false;
});

test("owner lead register is booked files, not New enquiries", async () => {
  const { host, root } = await renderLeads();
  expect(host.textContent).toMatch(/Lead Register/);
  expect(document.querySelector('[data-testid="filter-New"]')).toBeFalsy();
  expect(document.querySelector('[data-testid="filter-Booked"]')).toBeTruthy();
  await act(async () => { root.unmount(); });
});

test("follow-up lead register lists New enquiries", async () => {
  const { host, root } = await renderLeads(true);
  expect(host.textContent).toMatch(/Follow-up Lead Register/);
  expect(document.querySelector('[data-testid="filter-New"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="filter-Contacted"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="filter-all"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="filter-Booked"]')).toBeFalsy();
  await act(async () => { root.unmount(); });
});

test("showroom admin follow-up register keeps New so OEM and approved files stay visible", async () => {
  mockAuth.isShowroomAdmin = true;
  const { root } = await renderLeads(true);
  expect(document.querySelector('[data-testid="filter-New"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="filter-Contacted"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="filter-all"]')).toBeTruthy();
  await act(async () => { root.unmount(); });
});

test("showroom admin sees deal mismatch; executive does not", async () => {
  mockAuth.canManageShowroom = true;
  mockAuth.isShowroomAdmin = true;
  const admin = await renderLeads();
  expect(admin.host.querySelector('[data-testid="deal-verify-flag-LD26001001"]')).toBeTruthy();
  expect(admin.host.textContent).toMatch(/Deal mismatch/);
  await act(async () => { admin.root.unmount(); });

  mockAuth.canManageShowroom = false;
  mockAuth.isShowroomAdmin = false;
  mockAuth.isExecutive = true;
  const exec = await renderLeads();
  expect(exec.host.querySelector('[data-testid="deal-verify-flag-LD26001001"]')).toBeFalsy();
  expect(exec.host.textContent).not.toMatch(/Deal mismatch/);
  await act(async () => { exec.root.unmount(); });
});

test("showroom admin sees exact update gaps and can filter to those leads", async () => {
  mockAuth.isShowroomAdmin = true;
  const { host, root } = await renderLeads();
  expect(host.textContent).toMatch(/KYC missing: Aadhaar front/);
  const chip = document.querySelector('[data-testid="filter-needs-update"]');
  expect(chip).toBeTruthy();
  await act(async () => { chip.click(); });
  expect(host.textContent).toMatch(/Approved Singh/);
  expect(host.textContent).not.toMatch(/Ready Ram/);
  await act(async () => { root.unmount(); });
});

test("lead register shows executive filter and passes it to the API", async () => {
  const { host, root } = await renderLeads();
  const sel = document.querySelector('[data-testid="filter-executive"]');
  expect(sel).toBeTruthy();
  await act(async () => {
    sel.value = "Devang";
    sel.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
  expect(leadGets.some((g) => g.params && g.params.executive === "Devang")).toBe(true);
  expect(host.textContent).toMatch(/Devang Deal/);
  expect(host.textContent).not.toMatch(/Approved Singh/);
  await act(async () => { root.unmount(); });
});

test("field scoreboard chain shows backlink and filters by executive URL", async () => {
  mockAuth.isField = true;
  const { host, root } = await renderLeads(
    false, "/leads?executive=Amit&from=field&month=2026-11");
  expect(document.querySelector('[data-testid="lead-register-exec-chain"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="back-to-field-dashboard"]')).toBeTruthy();
  expect(document.querySelector('[data-testid="chain-executive-name"]')?.textContent).toBe("Amit");
  expect(leadGets.some((g) => g.params && g.params.executive === "Amit")).toBe(true);
  expect(host.textContent).toMatch(/Approved Singh/);
  expect(host.textContent).not.toMatch(/Devang Deal/);
  await act(async () => { root.unmount(); });
});

test("executive role hides the executive filter select", async () => {
  mockAuth.isExecutive = true;
  const { root } = await renderLeads();
  expect(document.querySelector('[data-testid="filter-executive"]')).toBeFalsy();
  await act(async () => { root.unmount(); });
});

test("empty search on a month explains period mismatch, not status", async () => {
  mockLeadListMode = "period-miss";
  mockPeriodState.month = "2026-12";
  mockPeriodState.params = { month: "2026-12" };
  const { host, root } = await renderLeads();
  const box = document.querySelector('[data-testid="lead-search"]');
  expect(box).toBeTruthy();
  await act(async () => {
    const native = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value");
    native.set.call(box, "kamal shar");
    box.dispatchEvent(new Event("input", { bubbles: true }));
    box.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    await new Promise((r) => setTimeout(r, 350));
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(host.textContent).toMatch(/outside this period/i);
  expect(host.textContent).toMatch(/LD26000271/);
  expect(host.textContent).not.toMatch(/is on this register as Delivered/);
  await act(async () => { root.unmount(); });
});
