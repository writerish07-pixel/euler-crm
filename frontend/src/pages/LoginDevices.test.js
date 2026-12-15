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

test("Login Devices shows live and past devices with presence", async () => {
  mockGet.mockResolvedValue({
    sessionCount: 1,
    accountCount: 2,
    userCount: 2,
    signedInCount: 1,
    onlineCount: 1,
    multiDeviceCount: 0,
    deletedCount: 1,
    orphansPurged: 0,
    polledAt: "2026-12-15T10:00:00+00:00",
    accounts: [
      {
        userId: "u1",
        name: "Amit",
        loginId: "amit",
        role: "executive",
        sessionCount: 1,
        historyCount: 1,
        signedIn: true,
        online: true,
        presence: "online",
        multiDevice: false,
        lastLoginAt: "2026-12-15T10:00:00+00:00",
        lastLoginLabel: "Chrome on Android",
        lastLoginIp: "1.1.1.1",
        sessions: [
          { sessionId: "s1", userId: "u1", label: "Chrome on Android", ip: "1.1.1.1",
            lastSeenAt: "2026-12-15T10:00:00+00:00", createdAt: "2026-12-15T09:00:00+00:00",
            userAgent: "Android Chrome", presence: "online", live: true },
        ],
        history: [
          { sessionId: "s0", userId: "u1", label: "Safari on iPhone", ip: "2.2.2.2",
            lastSeenAt: "2026-12-14T11:00:00+00:00", createdAt: "2026-12-14T09:30:00+00:00",
            revokedAt: "2026-12-14T12:00:00+00:00",
            userAgent: "iPhone Safari", presence: "signed_out", live: false },
        ],
      },
      {
        userId: "u3",
        name: "CRM Desk",
        loginId: "crm.desk",
        role: "crm",
        sessionCount: 0,
        historyCount: 0,
        signedIn: false,
        online: false,
        presence: "offline",
        multiDevice: false,
        lastLoginAt: "",
        sessions: [],
        history: [],
      },
      {
        userId: "u-gone",
        name: "Old Exec",
        loginId: "old.exec",
        role: "executive",
        deleted: true,
        deletedAt: "2026-12-01T08:00:00+00:00",
        sessionCount: 0,
        historyCount: 0,
        signedIn: false,
        online: false,
        presence: "offline",
        multiDevice: false,
        lastLoginAt: "2026-12-01T08:00:00+00:00",
        lastLoginLabel: "Account deleted",
        sessions: [],
        history: [],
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
  expect(host.textContent).toMatch(/Online/);
  expect(host.textContent).toMatch(/Signed out/);
  expect(host.textContent).toMatch(/CRM Desk/);
  expect(host.textContent).toMatch(/No sign-in recorded yet/);
  expect(host.textContent).toMatch(/Old Exec/);
  expect(host.textContent).toMatch(/Deleted/);
  expect(host.textContent).toMatch(/Account deleted — not signed in/);
  expect(mockGet).toHaveBeenCalledWith("/auth/sessions/all");
  await act(async () => { root.unmount(); });
  host.remove();
});
