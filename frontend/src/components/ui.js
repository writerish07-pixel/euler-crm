import React, { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, Loader2 } from "lucide-react";
import { reportActionError } from "../lib/actionErrors";

export const cx = (...a) => a.filter(Boolean).join(" ");

/** Shared cap for registers, dashboards, and any other list “window”. */
export const PANEL_MAX_H = "min(28rem, calc(100dvh - 14rem))";

/** Cap a long list or an opened detail so the page itself stays put. */
export function ScrollBox({ className, children, maxHeight = PANEL_MAX_H, testid, ...rest }) {
  return (
    <div
      data-testid={testid || "scroll-box"}
      className={cx("overflow-x-auto overflow-y-auto overscroll-contain", className)}
      style={{ maxHeight: maxHeight === true ? PANEL_MAX_H : maxHeight }}
      {...rest}
    >
      {children}
    </div>
  );
}

/** Bring the panel a clicked row opened into the current view. */
export function useRevealOnOpen(key, testid) {
  useEffect(() => {
    if (!key || !testid || typeof document === "undefined") return undefined;
    const node = document.querySelector(`[data-testid="${testid}"]`);
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ block: "nearest", inline: "nearest" });
    }
    return undefined;
  }, [key, testid]);
}

/**
 * Render an overlay into <body> instead of leaving it inside the page tree.
 *
 * `position: fixed` is NOT relative to the viewport when any ancestor has a
 * transform, filter, backdrop-filter, perspective or contain:paint — that
 * ancestor becomes the containing block instead. Layout's <main> carries
 * `animate-fade-up`, whose `both` fill-mode leaves a permanent
 * `transform: translateY(0)`, so every drawer and modal was being sized against
 * <main> — an element as tall as the whole lead list. The pinned footer really
 * was pinned, just to the bottom of a page-tall box, so it moved further out of
 * reach with every lead added.
 *
 * Portalling to <body> escapes that for good, and keeps working if someone adds
 * a transform anywhere in the layout later.
 */
export function Portal({ children }) {
  if (typeof document === "undefined") return null;
  return createPortal(children, document.body);
}

/** Freeze the page behind an overlay so a scroll gesture cannot leak through. */
export function useBodyScrollLock(active = true) {
  useEffect(() => {
    if (!active || typeof document === "undefined") return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [active]);
}

// Open drawers / modals, oldest first. Escape closes only the top one, so a
// confirm box inside a lead drawer does not close the drawer as well.
const overlayStack = [];

/** Close the top-most overlay with the Escape key, the same as tapping outside it. */
export function useEscapeToClose(active, onClose) {
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    if (!active || typeof document === "undefined") return undefined;
    const token = {};
    overlayStack.push(token);
    const onKey = (e) => {
      if (e.key !== "Escape" || overlayStack[overlayStack.length - 1] !== token) return;
      if (typeof latest.current !== "function") return;
      e.preventDefault();
      latest.current();
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
      const i = overlayStack.indexOf(token);
      if (i >= 0) overlayStack.splice(i, 1);
    };
  }, [active]);
}

export function Card({ className, children, ...rest }) {
  return (
    <div className={cx("bg-white rounded-xl border border-line shadow-card", className)} {...rest}>
      {children}
    </div>
  );
}

export function PageHeader({ title, subtitle, actions }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4 mb-5 sm:mb-6">
      <div className="min-w-0">
        <h1 className="font-heading text-xl sm:text-2xl font-extrabold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="text-sm text-ink-soft mt-1">{subtitle}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2 shrink-0">{actions}</div>}
    </div>
  );
}

/**
 * When `onClick` returns a promise (an async save), the button disables itself
 * and shows a spinner until it settles. A second tap on a slow connection used
 * to post the same receipt, activity or booking twice.
 */
export function Button({ variant = "primary", className, children, onClick, disabled, ...rest }) {
  const styles = {
    primary: "bg-cobalt text-white hover:bg-cobalt-hover shadow-sm",
    secondary: "bg-white text-ink ring-1 ring-inset ring-line hover:bg-zinc-50",
    ghost: "text-ink-soft hover:bg-zinc-100 hover:text-ink",
    danger: "bg-red-600 text-white hover:bg-red-700",
  };
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => { alive.current = false; };
  }, []);
  const handleClick = onClick ? (e) => {
    if (running.current) {
      if (e && typeof e.preventDefault === "function") e.preventDefault();
      return undefined;
    }
    const out = onClick(e);
    if (out && typeof out.then === "function") {
      running.current = true;
      setBusy(true);
      const done = () => {
        running.current = false;
        if (alive.current) setBusy(false);
      };
      out.then(done, (err) => { done(); reportActionError(err); });
    }
    return out;
  } : undefined;
  return (
    <button
      className={cx(
        "inline-flex items-center justify-center gap-1.5 rounded-lg px-3.5 py-2 text-sm font-medium transition-colors duration-150 disabled:opacity-50 disabled:pointer-events-none",
        styles[variant],
        className
      )}
      onClick={handleClick}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      {...rest}
    >
      {busy && <Loader2 size={14} className="animate-spin shrink-0" aria-hidden="true" />}
      {children}
    </button>
  );
}

const STATUS_TONES = {
  New: "bg-blue-50 text-blue-700 ring-blue-600/20",
  Contacted: "bg-sky-50 text-sky-700 ring-sky-600/20",
  "Follow-up": "bg-violet-50 text-violet-700 ring-violet-600/20",
  "In Progress": "bg-amber-50 text-amber-700 ring-amber-600/20",
  Booked: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  "Finance Process": "bg-indigo-50 text-indigo-700 ring-indigo-600/20",
  Delivered: "bg-teal-50 text-teal-700 ring-teal-600/20",
  "Close Won": "bg-emerald-50 text-emerald-800 ring-emerald-600/20",
  Lost: "bg-red-50 text-red-700 ring-red-600/20",
  Active: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  Closed: "bg-zinc-100 text-zinc-600 ring-zinc-500/20",
  Pending: "bg-amber-50 text-amber-700 ring-amber-600/20",
  Approved: "bg-emerald-50 text-emerald-700 ring-emerald-600/20",
  Submitted: "bg-sky-50 text-sky-700 ring-sky-600/20",
  Received: "bg-teal-50 text-teal-700 ring-teal-600/20",
  Rejected: "bg-red-50 text-red-700 ring-red-600/20",
  Open: "bg-amber-50 text-amber-700 ring-amber-600/20",
  "Not Applicable": "bg-zinc-100 text-zinc-500 ring-zinc-400/20",
};

export function Badge({ children, tone, className, ...rest }) {
  const t = tone || STATUS_TONES[children] || "bg-zinc-100 text-zinc-700 ring-zinc-500/20";
  return (
    <span {...rest} className={cx("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1 ring-inset whitespace-nowrap", t, className)}>
      {children || "—"}
    </span>
  );
}

// rowClassName is optional and tints a row from its own data — used where a row's
// state matters more than any single cell (a claim nobody filed with the OEM).
// Tables stay a fixed box and scroll inside, so a long list does not push the
// panel a clicked row opened down to the end of the page. Pass maxHeight={false}
// only when a caller must grow with the page.
export function Table({ columns, rows, onRowClick, empty = "No records", rowKey, rowClassName, maxHeight = true }) {
  const list = Array.isArray(rows) ? rows : [];
  const capped = maxHeight !== false && maxHeight != null && maxHeight !== "";
  return (
    <Card className="overflow-hidden">
      <div
        data-testid="table-scroll"
        className={cx("overflow-x-auto", capped && "overflow-y-auto overscroll-contain")}
        style={capped ? { maxHeight: maxHeight === true ? PANEL_MAX_H : maxHeight } : undefined}
      >
        <table className="w-full text-left">
          <thead>
            <tr className={cx("bg-zinc-50 border-b border-line", capped && "sticky top-0 z-10")}>
              {columns.map((c) => (
                <th key={c.key} className={cx("px-2 sm:px-4 py-2.5 text-[11px] font-semibold uppercase tracking-wider text-ink-faint whitespace-nowrap", c.align === "right" && "text-right")}>
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {list.length === 0 && (
              <tr>
                <td colSpan={columns.length} className="px-4 py-12 text-center text-sm text-ink-faint whitespace-normal">
                  <span className="sticky left-4 right-4 inline-block">{empty}</span>
                </td>
              </tr>
            )}
            {list.map((row, i) => (
              <tr
                key={rowKey ? row[rowKey] : i}
                onClick={onRowClick ? () => onRowClick(row) : undefined}
                data-testid={rowKey ? `row-${row[rowKey]}` : undefined}
                className={cx("border-b border-zinc-100 last:border-0 transition-colors", onRowClick && "cursor-pointer hover:bg-cobalt-tint/50", rowClassName && rowClassName(row))}
              >
                {columns.map((c) => (
                  <td key={c.key} className={cx("px-2 sm:px-4 py-2.5 text-sm text-ink align-middle whitespace-nowrap", c.align === "right" && "text-right tabular", c.mono && "font-mono text-[13px]")}>
                    {c.render ? c.render(row) : row[c.key] ?? "—"}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function Drawer({ open, onClose, title, subtitle, children, width = "max-w-2xl", footer, scroll = true }) {
  useBodyScrollLock(!!open);
  useEscapeToClose(!!open, onClose);
  if (!open) return null;
  return (
    <Portal>
      {/* h-[100dvh] not h-full: on mobile the browser chrome shrinks the visual
          viewport, and 100vh would push the footer under it. */}
      <div className="fixed inset-0 z-50 h-[100dvh]" data-testid="drawer-root">
        <div className="absolute inset-0 bg-ink/40 backdrop-blur-[2px]" onClick={onClose} data-testid="drawer-overlay" />
        <div className={cx("absolute inset-y-0 right-0 w-full min-w-0 bg-white shadow-drawer flex flex-col animate-drawer-in", width)}>
          <div className="flex items-start justify-between gap-3 px-4 sm:px-6 py-4 border-b border-line shrink-0">
            <div className="min-w-0 flex-1">
              <h2 className="font-heading text-base sm:text-lg font-bold text-ink break-words">{title}</h2>
              {subtitle && <div className="text-xs text-ink-soft mt-0.5 break-words">{subtitle}</div>}
            </div>
            <button type="button" onClick={onClose} data-testid="drawer-close" aria-label="Close" title="Close (Esc)" className="rounded-lg p-1.5 text-ink-faint hover:bg-zinc-100 hover:text-ink transition-colors shrink-0">
              <X size={18} />
            </button>
          </div>
          <div className={cx(
            "flex-1 min-h-0 px-4 sm:px-6 py-5",
            scroll ? "overflow-y-auto overscroll-contain" : "overflow-hidden flex flex-col",
          )}>{children}</div>
          {footer && <div className="border-t border-line px-4 sm:px-6 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))] bg-zinc-50/60 shrink-0 overflow-x-auto">{footer}</div>}
        </div>
      </div>
    </Portal>
  );
}

/**
 * Centred modal shell. Same portal + scroll-lock treatment as Drawer, and the
 * body scrolls inside the card so a long form never pushes its buttons off
 * screen.
 */
export function Modal({ open = true, onClose, children, width = "max-w-lg", testid }) {
  useBodyScrollLock(!!open);
  useEscapeToClose(!!open, onClose);
  if (!open) return null;
  return (
    <Portal>
      <div className={cx("fixed inset-0 z-[60] h-[100dvh] flex items-center justify-center p-4")} data-testid={testid}>
        <div className="absolute inset-0 bg-ink/50 backdrop-blur-sm" onClick={onClose} />
        <Card role="dialog" aria-modal="true" className={cx("relative w-full max-h-[calc(100dvh-2rem)] flex flex-col animate-fade-up min-w-0", width)}>
          {children}
        </Card>
      </div>
    </Portal>
  );
}

/** Confirm before creating / saving a second lead on a mobile already in Euler. */
export function MobileClashDialog({ clash, onOpenExisting, onAnotherVehicle, onCancel, busy, canOpenExisting = true }) {
  if (!clash) return null;
  const existing = clash.existing || [];
  const pending = clash.pending || [];
  const onlyClosed = clash.code === "mobile_previous_deal";
  const otherCust = clash.code === "mobile_other_customer";
  const otherExec = clash.code === "mobile_other_executive";
  const heldBy = clash.executive || existing[0]?.executive || pending[0]?.executive || "";
  const title = otherExec
    ? (heldBy ? `This lead is already with ${heldBy}` : "This lead is already with another executive")
    : otherCust
      ? "This mobile is already on another customer"
      : onlyClosed
        ? "This mobile was used before"
        : "This mobile already has a deal";
  const confirmLabel = onlyClosed ? "New purchase" : "Another vehicle";
  const showAnother = !otherExec;
  const showOpen = canOpenExisting && existing.length > 0;
  return (
    <Modal onClose={onCancel} width="max-w-lg" testid="mobile-clash-modal">
      <div className="flex-1 min-h-0 overflow-y-auto p-6">
        <h3 className="font-heading text-lg font-bold text-ink">{title}</h3>
        <p className="text-sm text-ink-soft mt-2">{clash.message}</p>
        {existing.length > 0 && (
          <ul className="mt-3 space-y-2">
            {existing.map((l) => (
              <li key={l.leadId}>
                {showOpen ? (
                <button
                  type="button"
                  data-testid={`open-existing-${l.leadId}`}
                  className="w-full text-left rounded-lg ring-1 ring-inset ring-line px-3 py-2 hover:bg-cobalt-tint/40"
                  onClick={() => onOpenExisting(l.leadId)}
                >
                  <div className="text-sm font-medium text-ink">{l.leadId} · {l.customerName || "—"}</div>
                  <div className="text-[11px] text-ink-faint">
                    {[l.executive, l.interestedModel, l.variant, l.currentStatus].filter(Boolean).join(" · ")}
                  </div>
                </button>
                ) : (
                <div className="rounded-lg ring-1 ring-inset ring-line px-3 py-2" data-testid={`held-by-${l.leadId}`}>
                  <div className="text-sm font-medium text-ink">{l.leadId} · {l.customerName || "—"}</div>
                  <div className="text-[11px] text-ink-faint">
                    {[l.executive, l.interestedModel, l.variant, l.currentStatus].filter(Boolean).join(" · ")}
                  </div>
                </div>
                )}
              </li>
            ))}
          </ul>
        )}
        {pending.length > 0 && (
          <p className="text-xs text-ink-soft mt-3">
            Waiting for approval: {pending.map((p) => [p.executive, p.requestId].filter(Boolean).join(" · ")).join(", ")}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 px-6 py-4 border-t border-line bg-zinc-50/60 shrink-0">
        <Button variant="secondary" onClick={onCancel}>Cancel</Button>
        {showOpen && existing.length === 1 && (
          <Button variant="secondary" data-testid="open-existing-btn" onClick={() => onOpenExisting(existing[0].leadId)}>
            Open existing
          </Button>
        )}
        {showAnother && (
          <Button data-testid="another-vehicle-btn" onClick={onAnotherVehicle} disabled={busy}>
            {busy ? "Saving…" : confirmLabel}
          </Button>
        )}
      </div>
    </Modal>
  );
}

export function Field({ label, children }) {
  return (
    <label className="block">
      <span className="block text-xs font-medium text-ink-soft mb-1">{label}</span>
      {children}
    </label>
  );
}

const inputCls = "block w-full rounded-lg border-0 py-2 px-3 text-sm text-ink ring-1 ring-inset ring-line placeholder:text-ink-faint focus:ring-2 focus:ring-inset focus:ring-cobalt transition-shadow bg-white";

/**
 * Number fields: a desktop mouse wheel over a focused amount used to change it
 * silently (₹50,000 became ₹49,999 while scrolling the form). Phones get the
 * number pad.
 */
const stopWheelChange = (e) => {
  if (typeof document !== "undefined" && document.activeElement === e.currentTarget) e.currentTarget.blur();
};

export function Input({ className, ...rest }) {
  const numberProps = rest.type === "number"
    ? { inputMode: "decimal", onWheel: stopWheelChange }
    : null;
  return <input className={cx(inputCls, className)} {...numberProps} {...rest} />;
}

export function Select({ className, children, ...rest }) {
  return (
    <select className={cx(inputCls, "pr-8", className)} {...rest}>
      {children}
    </select>
  );
}

export function StatCard({ label, value, sub, icon: Icon, tone = "text-cobalt" }) {
  return (
    <Card className="p-3 sm:p-4 hover:shadow-md transition-shadow min-w-0">
      <div className="flex items-start justify-between gap-2">
        <span className="text-[11px] sm:text-xs font-medium text-ink-soft leading-snug min-w-0 break-words">{label}</span>
        {Icon && <Icon size={16} className={cx(tone, "shrink-0")} />}
      </div>
      <div className="mt-2 font-heading text-lg sm:text-2xl font-extrabold text-ink tabular break-all">{value}</div>
      {sub && <div className="mt-1 text-[11px] sm:text-xs text-ink-faint break-words">{sub}</div>}
    </Card>
  );
}

export function Tabs({ tabs, active, onChange }) {
  return (
    <div className="flex gap-1 border-b border-line -mx-4 px-4 sm:-mx-6 sm:px-6 mb-5 overflow-x-auto overscroll-x-contain scrollbar-thin">
      {tabs.map((t) => (
        <button
          key={t.key}
          data-testid={`tab-${t.key}`}
          onClick={() => onChange(t.key)}
          className={cx(
            "px-3 py-2.5 text-sm font-medium border-b-2 -mb-px transition-colors whitespace-nowrap shrink-0",
            active === t.key ? "border-cobalt text-cobalt" : "border-transparent text-ink-soft hover:text-ink"
          )}
        >
          {t.label}
        </button>
      ))}
    </div>
  );
}

