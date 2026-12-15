/**
 * @jest-environment jsdom
 */
import React, { act } from "react";
import { createRoot } from "react-dom/client";

global.IS_REACT_ACT_ENVIRONMENT = true;

jest.mock("sonner", () => ({ toast: { error: jest.fn(), success: jest.fn() } }));
const mockGet = jest.fn();
const mockDel = jest.fn();
const mockPost = jest.fn();
jest.mock("../lib/api", () => ({
  get: (...args) => mockGet(...args),
  del: (...args) => mockDel(...args),
  post: (...args) => mockPost(...args),
  apiErrorMessage: (_e, fallback) => fallback,
}));

import LoginDevices from "./LoginDevices";

test("Login Devices lists every Settings login including offline ones", async () => {
  mockGet.mockResolvedValue({
    sessionCount: 2,
    accountCount: 3,
    userCount: 3,
    signedInCount: 1,
    multiDeviceCount: 1,
    accounts: [
      {
        userId: "u1",
        name: "Amit",
        loginId: "amit",
        role: "executive",
        sessionCount: 2,
        signedIn: true,
        multiDevice: true,
        sessions: [
          { sessionId: "s1", userId: "u1", label: "Chrome on Android", ip: "1.1.1.1",
            lastSeenAt: "2026-12-15T10:00:00+00:00", createdAt: "2026-12-15T09:00:00+00:00",
            userAgent: "Android Chrome" },
          { sessionId: "s2", userId: "u1", label: "Safari on iPhone", ip: "2.2.2.2",
            lastSeenAt: "2026-12-15T11:00:00+00:00", createdAt: "2026-12-15T09:30:00+00:00",
            userAgent: "iPhone Safari" },
        ],
      },
      {
        userId: "u2",
        name: "Owner",
        loginId: "owner",
        role: "owner",
        sessionCount: 0,
        signedIn: false,
        multiDevice: false,
        sessions: [],
      },
      {
        userId: "u3",
        name: "CRM Desk",
        loginId: "crm.desk",
        role: "crm",
        sessionCount: 0,
        signedIn: false,
        multiDevice: false,
        sessions: [],
      },
    ],
  });
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  await act(async () => {
    root.render(<LoginDevices />);
  });
  await act(async () => { await Promise.resolve(); });
  expect(host.querySelector('[data-testid="login-devices-page"]')).toBeTruthy();
  expect(host.textContent).toMatch(/Amit/);
  expect(host.textContent).toMatch(/Chrome on Android/);
  expect(host.textContent).toMatch(/Safari on iPhone/);
  expect(host.textContent).toMatch(/2 devices/);
  expect(host.textContent).toMatch(/CRM Desk/);
  expect(host.textContent).toMatch(/Not signed in/);
  expect(host.textContent).toMatch(/Offline/);
  expect(host.textContent).toMatch(/All logins/);
  expect(mockGet).toHaveBeenCalledWith("/auth/sessions/all");
  await act(async () => { root.unmount(); });
  host.remove();
});
