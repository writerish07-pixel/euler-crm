import { useEffect, useState } from "react";

/** Owner Switch between Euler CRM shell and Family SIP Balance desk.
 * Accounts never uses this — they open /sip from the nav (cash log only).
 */
const KEY = "euler.sipDeskMode";

export function readSipDeskMode() {
  try {
    return localStorage.getItem(KEY) === "sip" ? "sip" : "euler";
  } catch {
    return "euler";
  }
}

export function writeSipDeskMode(mode) {
  try {
    localStorage.setItem(KEY, mode === "sip" ? "sip" : "euler");
  } catch {
    /* ignore */
  }
  try {
    window.dispatchEvent(new Event("euler-sip-desk-mode"));
  } catch {
    /* ignore */
  }
}

export function useSipDeskMode() {
  const [mode, setMode] = useState(() => readSipDeskMode());
  useEffect(() => {
    const sync = () => setMode(readSipDeskMode());
    window.addEventListener("storage", sync);
    window.addEventListener("euler-sip-desk-mode", sync);
    return () => {
      window.removeEventListener("storage", sync);
      window.removeEventListener("euler-sip-desk-mode", sync);
    };
  }, []);
  return mode;
}
