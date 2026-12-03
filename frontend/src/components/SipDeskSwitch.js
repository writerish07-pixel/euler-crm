import React from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { readSipDeskMode, writeSipDeskMode } from "../lib/sipDeskMode";

/** Owner-only toggle: Euler CRM ↔ Family SIP Balance (no CRM data shared). */
export default function SipDeskSwitch({ className = "" }) {
  const navigate = useNavigate();
  const location = useLocation();
  const onSip = location.pathname.startsWith("/sip") || readSipDeskMode() === "sip";

  return (
    <button
      type="button"
      data-testid="sip-desk-switch"
      onClick={() => {
        if (onSip) {
          writeSipDeskMode("euler");
          navigate("/");
        } else {
          writeSipDeskMode("sip");
          navigate("/sip");
        }
      }}
      className={className || "text-sm font-medium text-ink-soft hover:text-ink hover:underline"}
    >
      {onSip ? "Switch to Euler CRM" : "Switch to SIP Balance"}
    </button>
  );
}
