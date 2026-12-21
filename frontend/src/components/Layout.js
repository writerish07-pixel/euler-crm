import React, { useState, useEffect, useRef } from "react";
import { NavLink, Link, useLocation, useNavigate } from "react-router-dom";
import {
  LayoutDashboard, Users, ClipboardList, ClipboardCheck, Wallet, Truck, Landmark,
  ShieldCheck, FileText, Percent, Trophy, Tag, ReceiptText,
  Coins, Activity, Search, Zap, Settings as SettingsIcon, LogOut, Download, TrendingUp,
  BarChart3, ShieldAlert, PieChart, ScrollText, Calculator, Map, Menu, X, Handshake, UserCog,
  MessageCircle, SlidersHorizontal, Ban, Landmark as LandmarkIcon, UserCheck, Warehouse, Bell,
  FileCheck, Scale, CalendarDays, PhoneCall, Wrench, PiggyBank, MonitorSmartphone,
} from "lucide-react";
import { cx, Button } from "./ui";
import { useAuth } from "../context/AuthContext";
import ConnectionBar from "./ConnectionBar";
import { get } from "../lib/api";
import LeadDrawer from "../pages/LeadDrawer";
import ExportDialog from "./ExportDialog";
import { fmtWhen } from "../lib/format";
import { openLeadPath } from "../lib/leadPaths";
import { keepNavItem } from "../lib/accountsNav";
import { claimsNavItems, useClaimsDeskMode } from "../lib/claimsDeskMode";
import ClaimsDeskSwitch from "./ClaimsDeskSwitch";
import SipDeskSwitch from "./SipDeskSwitch";
import { writeSipDeskMode } from "../lib/sipDeskMode";

const NAV = [
  { section: "Overview", items: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true, salesOnly: true },
    { to: "/monthly", label: "Monthly Register", icon: CalendarDays, monthly: true },
    { to: "/gm", label: "Sales GM Dashboard", icon: BarChart3, ownerOnly: true },
    { to: "/field", label: "Field Dashboard", icon: Map, fieldHome: true },
    { to: "/accounts", label: "Accounts Dashboard", icon: Calculator, accountsHome: true },
  ]},
  { section: "Sales Pipeline", pipeline: true, items: [
    { to: "/followup-leads", label: "Follow-up Lead Register", icon: ClipboardCheck },
    { to: "/leads", label: "Lead Register", icon: Users },
    { to: "/approvals", label: "Approvals", icon: Bell, salesOnly: true, approvals: true },
    { to: "/bookings", label: "Bookings", icon: ClipboardList },
    { to: "/quotations", label: "Quotations", icon: FileText, salesOnly: true },
    { to: "/activities", label: "Activity Log", icon: Activity, salesOnly: true },
    { to: "/edit-log", label: "Edit Log", icon: ScrollText, salesOnly: true },
    { to: "/deal-verify", label: "Deal verify", icon: PhoneCall, showroomDesk: true },
    { to: "/whatsapp", label: "WhatsApp", icon: MessageCircle, salesOnly: true },
    { to: "/cancellations", label: "Cancellations", icon: Ban },
    { to: "/allocation", label: "Lead Allocation", icon: UserCheck, showroomDesk: true },
  ]},
  { section: "Money", items: [
    { to: "/payments", label: "Payment Ledger", icon: Wallet, moneyDesk: true },
    { to: "/finance", label: "Finance Register", icon: Landmark, financeView: true },
    { to: "/oem-finance", label: "OEM Finance View", icon: LandmarkIcon, ownerOnly: true },
    { to: "/insurance", label: "Insurance Payouts", icon: ShieldCheck, moneyDesk: true },
    { to: "/insurance-agents", label: "Insurance Agents", icon: Handshake, ownerOnly: true },
    { to: "/insurance-report", label: "Payout Report", icon: TrendingUp, ownerOnly: true },
  ]},
  { section: "Fulfilment", items: [
    { to: "/deliveries", label: "Delivery Tracker", icon: Truck },
    { to: "/oem-billing", label: "OEM Billing", icon: ReceiptText, oemClaimDesk: true },
    { to: "/body-change-register", label: "Body Change Register", icon: ReceiptText, oemClaimDesk: true },
  ]},
  { section: "OEM & Commercial", items: [
    // Two different registers, deliberately named apart: the first is the dealer's
    // own scheme entitlement, the second is Euler's claim workflow mirrored in.
    { to: "/claims", label: "Scheme Claim Register", icon: ReceiptText, oemClaimDesk: true },
    { to: "/oem-claims", label: "OEM Claim Settlements", icon: FileCheck, oemClaimDesk: true },
    { to: "/oem-claims/no-vehicle", label: "Missing chassis", icon: FileCheck, oemClaimDesk: true },
    { to: "/oem-extra-support", label: "OEM Extra Support", icon: Handshake, oemClaimDesk: true },
    { to: "/dropped-extra-support", label: "Dropped Extra Support", icon: Ban, oemClaimDesk: true },
    { to: "/scheme-master", label: "Scheme Master", icon: Percent, showroomDesk: true },
    { to: "/incentive-master", label: "Incentive Master", icon: Trophy, ownerOnly: true },
    { to: "/executive-incentive", label: "Executive Incentive", icon: Trophy, gmHome: true },
    { to: "/dealer-earnings", label: "Dealer Earnings", icon: Coins, ownerOnly: true },
    { to: "/earnings-report", label: "Earnings Report", icon: TrendingUp, ownerOnly: true },
  ]},
  { section: "Owner Reports", ownerOnly: true, items: [
    { to: "/owner-commercial", label: "Owner Commercial", icon: BarChart3, ownerOnly: true },
    { to: "/oem-claim-dashboard", label: "OEM Claim Dashboard", icon: PieChart, ownerOnly: true },
    { to: "/claim-exceptions", label: "Claim Exceptions", icon: ShieldAlert, ownerOnly: true },
    { to: "/claim-reconciliation", label: "Claim Reconciliation", icon: Scale, ownerOnly: true },
    { to: "/audit-log", label: "Audit Trail", icon: ScrollText, ownerOnly: true },
    { to: "/erp-audit", label: "ERP Production Audit", icon: ShieldCheck, ownerOnly: true },
    { to: "/login-devices", label: "Login Devices", icon: MonitorSmartphone, ownerOnly: true },
  ]},
  { section: "Service", items: [
    { to: "/service", label: "Service", icon: Wrench, serviceDesk: true },
  ]},
  { section: "Catalogue & Admin", items: [
    { to: "/price-list", label: "Price List", icon: Tag, salesOnly: true },
    { to: "/inventory", label: "Yard Inventory", icon: Warehouse },
    { to: "/price-master", label: "Price Master", icon: SlidersHorizontal, ownerOnly: true },
    { to: "/staff", label: "Staff & Reports", icon: UserCog, staffDesk: true },
    { to: "/settings", label: "Settings", icon: SettingsIcon },
  ]},
];

const SIP_NAV = [
  { section: "Family SIP", items: [
    { to: "/sip", label: "SIP Balance", icon: PiggyBank, sipDesk: true, end: true },
    { to: "/settings", label: "My Password", icon: SettingsIcon },
  ]},
];

// The OEM's finance desk is an OUTSIDE party. Rather than filtering the normal
// nav — which shows anything not explicitly flagged, so a new unflagged page
// would appear for them — they get their own short list.
const OEM_NAV = [
  { section: "OEM", items: [
    { to: "/oem-finance", label: "Retail Finance", icon: Landmark, end: true },
    { to: "/settings", label: "My Password", icon: SettingsIcon },
  ]},
];

const CRM_NAV = [
  { section: "CRM desk", items: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
    { to: "/whatsapp", label: "WhatsApp", icon: MessageCircle },
  ]},
  { section: "Admin", items: [
    { to: "/settings", label: "Settings", icon: SettingsIcon },
  ]},
];

function Sidebar({ isOwner, isAccounts, isSipAccounts, isSalesStaff, isField, isMoneyDesk, canViewFinance, isOemFinance, isCrm, canEditCommercials, canManageShowroom, canManageStaff, isSalesGm, canApproveLeads, isExecutive, isTl, isTeamLead, canViewMonthly, canMatchOemClaims, serviceAreas, pendingApprovals, open, onNavigate, onClose, sipMode }) {
  const claimsDesk = useClaimsDeskMode();
  const deskLabel = sipMode || isSipAccounts ? "Family SIP Balance"
    : isOemFinance ? "OEM finance desk"
    : isCrm ? "CRM WhatsApp desk"
    : isAccounts ? "Accounts desk" : isField ? "Field desk" : isSalesGm ? "Sales GM desk"
      : isTl ? "Showroom Admin desk" : isTeamLead ? "Team Leader desk" : "EV Dealership";
  const nav = (sipMode || isSipAccounts) ? SIP_NAV : (isOemFinance ? OEM_NAV : (isCrm ? CRM_NAV : NAV));
  return (
    <aside
      data-testid="app-sidebar"
      className={cx(
        "fixed inset-y-0 left-0 z-50 w-64 flex flex-col border-r border-line bg-white transition-transform duration-200 ease-out",
        "lg:translate-x-0 lg:z-40",
        open ? "translate-x-0 shadow-drawer" : "-translate-x-full lg:translate-x-0",
      )}
    >
      <div className="h-16 flex items-center gap-2.5 px-5 border-b border-line shrink-0">
        <div className="h-9 w-9 rounded-lg bg-cobalt flex items-center justify-center"><Zap size={20} className="text-white" fill="white" /></div>
        <div className="min-w-0 flex-1">
          <div className="font-heading font-extrabold text-ink leading-none tracking-tight">{(sipMode || isSipAccounts) ? "SIP Balance" : "Euler CRM"}</div>
          <div className="text-[10px] uppercase tracking-widest text-ink-faint mt-0.5">{deskLabel}</div>
        </div>
        <button
          type="button"
          data-testid="sidebar-close"
          onClick={onClose}
          className="lg:hidden rounded-lg p-2 text-ink-faint hover:bg-zinc-100 hover:text-ink"
          aria-label="Close menu"
        >
          <X size={18} />
        </button>
      </div>
      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5 overscroll-contain">
        {nav.map((group) => {
          if (group.ownerOnly && !isOwner) return null;
          if (group.pipeline && !isSalesStaff && !isField && !isAccounts) return null;
          const items = claimsNavItems(group.items, claimsDesk).filter((i) => keepNavItem(i, {
            isOwner, isAccounts, isSipAccounts, isSalesStaff, isField, isMoneyDesk,
            canViewFinance, canEditCommercials, canManageShowroom, canManageStaff,
            isSalesGm, canApproveLeads, isExecutive, isTeamLead, canViewMonthly,
            canMatchOemClaims, serviceAreas,
          }));
          if (!items.length) return null;
          return (
            <div key={group.section}>
              <div className="px-3 mb-1.5 text-[10px] font-semibold uppercase tracking-widest text-ink-faint">{group.section}</div>
              <div className="space-y-0.5">
                {items.map((item) => (
                  <NavLink key={item.to} to={item.to} end={item.end}
                    data-testid={`nav-${item.label.toLowerCase().replace(/\s+/g, "-")}`}
                    onClick={onNavigate}
                    className={({ isActive }) => cx("group flex items-center gap-2.5 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors", isActive ? "bg-cobalt-tint text-cobalt" : "text-ink-soft hover:bg-zinc-100 hover:text-ink")}>
                    <item.icon size={17} className="shrink-0" />
                    <span className="truncate">{item.label}</span>
                    {item.approvals && pendingApprovals > 0 && (
                      <span className="ml-auto text-[10px] font-bold tabular bg-red-50 text-red-700 px-1.5 py-0.5 rounded-full">{pendingApprovals}</span>
                    )}
                  </NavLink>
                ))}
                {group.section === "OEM & Commercial" && items.some((i) => i.to === "/claims") ? (
                  <div className="px-3 pt-1">
                    <ClaimsDeskSwitch className="text-xs font-medium text-ink-faint hover:text-ink" />
                  </div>
                ) : null}
                {isOwner && group.section === "Overview" && !sipMode ? (
                  <div className="px-3 pt-2">
                    <SipDeskSwitch className="text-xs font-medium text-ink-faint hover:text-ink" />
                  </div>
                ) : null}
                {isOwner && sipMode && group.section === "Family SIP" ? (
                  <div className="px-3 pt-2">
                    <SipDeskSwitch className="text-xs font-medium text-ink-faint hover:text-ink" />
                  </div>
                ) : null}
              </div>
            </div>
          );
        })}
      </nav>
      <div className="px-5 py-3 border-t border-line text-[11px] text-ink-faint shrink-0"><span className="font-mono">v2.4</span> · Full-stack</div>
    </aside>
  );
}

function SyncBadge() {
  const [s, setS] = useState(null);
  useEffect(() => {
    let live = true;
    const load = () => get("/integrations/gsheets").then((d) => { if (live) setS(d); }).catch(() => {});
    load();
    const t = setInterval(load, 60000);
    return () => { live = false; clearInterval(t); };
  }, []);
  if (!s) return null;
  const connected = s.enabled && s.canWrite;
  const hardFail = connected && s.health?.hardFailure === true;
  let tone, dot, label, title;
  if (s.envSafety?.writeBlocked) {
    tone = "bg-sky-50 text-sky-700 ring-sky-600/20"; dot = "bg-sky-500"; label = "Preview · Writes Blocked";
    title = s.envSafety.blockReason || "Preview is isolated from the production Google Sheet — writes are blocked by design.";
  } else if (hardFail) {
    tone = "bg-red-50 text-red-700 ring-red-600/20"; dot = "bg-red-500"; label = "Sync Error";
    title = `Last sheet write failed: ${s.health?.lastError || "unknown"}`;
  } else if (connected) {
    tone = "bg-emerald-50 text-emerald-700 ring-emerald-600/20"; dot = "bg-emerald-500 animate-pulse"; label = "Sheet Synced";
    title = s.health?.lastError && s.health?.lastErrorClass === "sheet_shape"
      ? `Connected. A side tab or pending column was skipped: ${s.health.lastError}`
      : (s.health?.lastWriteAt ? `Last write ${fmtWhen(s.health.lastWriteAt)}` : "Connected — writes flow to your Google Sheet");
  } else {
    tone = "bg-amber-50 text-amber-700 ring-amber-600/20"; dot = "bg-amber-500"; label = "Sync Off";
    title = s.reason || "Google Sheet sync not enabled";
  }
  const short = hardFail ? "Err" : (connected ? "OK" : "Off");
  return (
    <div data-testid="sync-badge" title={title} className={cx("flex items-center gap-2 rounded-full ring-1 ring-inset px-2.5 sm:px-3 py-1.5", tone)}>
      <span className={cx("h-1.5 w-1.5 rounded-full shrink-0", dot)} />
      <span className="text-xs font-medium whitespace-nowrap sm:hidden">{short}</span>
      <span className="text-xs font-medium whitespace-nowrap hidden sm:inline">{label}</span>
    </div>
  );
}

function GlobalLeadSearch() {
  const { isOemFinance, isCrm, isSalesStaff, isField } = useAuth();
  const navigate = useNavigate();
  const [q, setQ] = useState("");
  const [hits, setHits] = useState([]);
  const [open, setOpen] = useState(false);
  // "" = idle, "searching", or "done" — so an empty result says so instead of
  // looking like the search did nothing.
  const [state, setState] = useState("");
  // The text the current `hits` were found for. Enter only opens a hit that
  // belongs to what is in the box now, not the previous search's first row.
  const [hitsFor, setHitsFor] = useState("");
  const seq = useRef(0);
  const [drawerLead, setDrawerLead] = useState(null);
  const [masters, setMasters] = useState(null);
  const box = useRef(null);

  useEffect(() => {
    if (isOemFinance || isCrm) return undefined;
    get("/masters").then(setMasters).catch(() => {});
    return undefined;
  }, [isOemFinance, isCrm]);

  useEffect(() => {
    if (isOemFinance || isCrm) return undefined;
    const term = q.trim();
    const mine = ++seq.current;
    if (term.length < 2) { setHits([]); setState(""); return undefined; }
    setState("searching");
    const t = setTimeout(() => {
      get("/leads", { q: term, limit: 8, scope: "all" }).then((rows) => {
        if (mine !== seq.current) return;
        setHits(Array.isArray(rows) ? rows.slice(0, 8) : []);
        setHitsFor(term);
        setState("done");
        setOpen(true);
      }).catch(() => {
        if (mine !== seq.current) return;
        setHits([]);
        setState("done");
        setOpen(true);
      });
    }, 250);
    return () => clearTimeout(t);
  }, [q, isOemFinance, isCrm]);

  useEffect(() => {
    const onDoc = (e) => {
      if (box.current && !box.current.contains(e.target)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, []);

  const pick = (row) => {
    const id = row?.leadId || row;
    setOpen(false);
    setQ("");
    setHits([]);
    setState("");
    if (isSalesStaff || isField) {
      navigate(openLeadPath(id, row));
      return;
    }
    setDrawerLead(id);
  };

  if (isOemFinance || isCrm) return null;

  return (
    <div className="relative flex-1 min-w-0 max-w-md" ref={box} data-testid="global-lead-search">
      <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-ink-faint pointer-events-none" />
      <input
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onFocus={() => q.trim().length >= 2 && setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === "Escape") { setOpen(false); e.currentTarget.blur(); }
          if (e.key === "Enter" && hits.length && hitsFor === q.trim()) { e.preventDefault(); pick(hits[0]); }
        }}
        type="search"
        enterKeyHint="search"
        aria-label="Search leads"
        placeholder="Search name / mobile / lead ID…"
        data-testid="header-search"
        className="w-full rounded-lg bg-zinc-100 border-0 py-2 pl-9 pr-3 text-sm text-ink placeholder:text-ink-faint focus:ring-2 focus:ring-cobalt focus:bg-white transition-all"
      />
      {open && q.trim().length >= 2 && hits.length === 0 && (
        <div className="absolute left-0 right-0 mt-1 bg-white rounded-xl border border-line shadow-drawer px-3 py-3 z-50 text-sm text-ink-soft" data-testid="search-empty">
          {state === "searching" ? "Searching…" : `No lead found for “${q.trim()}”. Try the last 4–5 digits of the mobile or the lead ID.`}
        </div>
      )}
      {open && hits.length > 0 && (
        <div className="absolute left-0 right-0 mt-1 bg-white rounded-xl border border-line shadow-drawer py-1 z-50 max-h-80 overflow-y-auto">
          {hits.map((r) => (
            <button
              key={r.leadId}
              type="button"
              data-testid={`search-hit-${r.leadId}`}
              onClick={() => pick(r)}
              className="w-full text-left px-3 py-2 hover:bg-zinc-50"
            >
              <div className="text-sm font-semibold text-ink">{r.customerName}</div>
              <div className="text-[11px] text-ink-faint font-mono">{r.leadId} · {r.mobile || "—"} · {r.interestedModel || ""}</div>
            </button>
          ))}
        </div>
      )}
      {drawerLead && (
        <LeadDrawer leadId={drawerLead} masters={masters} onClose={() => setDrawerLead(null)} onChanged={() => {}} />
      )}
    </div>
  );
}

const ROLE_LABEL = {
  owner: "Owner",
  sales_gm: "Sales GM",
  tl: "Showroom Admin",
  team_lead: "Team Leader",
  executive: "Executive",
  accounts: "Accounts",
  asm: "ASM",
  rm: "RM",
  oem_finance: "OEM Finance",
  sip_accounts: "SIP Accounts",
};

function Topbar({ onMenuOpen, sipMode }) {
  const { user, logout, canExport, isOwner, isSipAccounts } = useAuth();
  const location = useLocation();
  const [menu, setMenu] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  const menuBox = useRef(null);
  // Tapping anywhere else, or Escape, closes the account menu.
  useEffect(() => {
    if (!menu) return undefined;
    const onDoc = (e) => { if (menuBox.current && !menuBox.current.contains(e.target)) setMenu(false); };
    const onKey = (e) => { if (e.key === "Escape") setMenu(false); };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("touchstart", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("touchstart", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [menu]);
  useEffect(() => { setMenu(false); }, [location.pathname]);
  const initials = (user?.name || user?.email || "U").slice(0, 2).toUpperCase();
  return (
    <>
    <header className="shrink-0 z-30 flex h-14 sm:h-16 items-center gap-2 sm:gap-4 border-b border-line bg-white/80 backdrop-blur px-3 sm:px-6">
      <button
        type="button"
        data-testid="mobile-menu-btn"
        onClick={onMenuOpen}
        className="lg:hidden shrink-0 rounded-lg p-2 text-ink hover:bg-zinc-100"
        aria-label="Open menu"
      >
        <Menu size={20} />
      </button>
      {sipMode ? (
        <div className="text-sm font-medium text-ink-soft truncate" data-testid="sip-topbar-label">
          Family SIP · bank runway
        </div>
      ) : (
        <GlobalLeadSearch />
      )}
      <div className="ml-auto flex items-center gap-1.5 sm:gap-3 shrink-0">
        {isOwner && !isSipAccounts ? (
          <SipDeskSwitch className="hidden sm:inline text-xs font-semibold text-cobalt hover:underline" />
        ) : null}
        {canExport && !sipMode && (
          <Button
            variant="secondary"
            data-testid="export-btn"
            onClick={() => setExportOpen(true)}
            className="!px-2.5 sm:!px-3.5"
          >
            <Download size={15} />
            <span className="hidden sm:inline">Export</span>
          </Button>
        )}
        {!sipMode ? <SyncBadge /> : null}
        <div className="relative" ref={menuBox}>
          <button data-testid="user-menu" type="button" aria-label="Account menu" aria-expanded={menu} onClick={() => setMenu((m) => !m)} className="h-9 w-9 rounded-full bg-ink flex items-center justify-center text-white text-sm font-bold font-heading">{initials}</button>
          {menu && (
            <div className="absolute right-0 mt-2 w-52 bg-white rounded-xl border border-line shadow-drawer py-1.5 z-50">
              <div className="px-3 py-2 border-b border-line">
                <div className="text-sm font-semibold text-ink truncate">{user?.name || "User"}</div>
                <div className="text-xs text-ink-faint truncate">{user?.loginId || user?.email}</div>
                <div className="text-[10px] uppercase font-bold text-cobalt mt-1">{ROLE_LABEL[user?.role] || user?.role}</div>
              </div>
              <Link to="/settings" data-testid="change-password-menu" onClick={() => setMenu(false)}
                className="w-full flex items-center gap-2 px-3 py-2 text-sm text-ink hover:bg-zinc-50 transition-colors">
                Change password
              </Link>
              <button data-testid="logout-btn" onClick={logout} className="w-full flex items-center gap-2 px-3 py-2 text-sm text-red-600 hover:bg-red-50 transition-colors"><LogOut size={15} /> Sign out</button>
            </div>
          )}
        </div>
      </div>
    </header>
      {canExport && (
        <ExportDialog
          open={exportOpen}
          onClose={() => setExportOpen(false)}
          pathname={location.pathname}
        />
      )}
    </>
  );
}

export default function Layout({ children }) {
  const { user, isOwner, isAccounts, isSipAccounts, isSalesStaff, isField, isMoneyDesk, canViewFinance, isOemFinance, isCrm, canEditCommercials, canManageShowroom, canManageStaff, isSalesGm, canApproveLeads, isExecutive, isTl, isTeamLead, canViewMonthly, canMatchOemClaims, sessionError, retrySession } = useAuth();
  const [navOpen, setNavOpen] = useState(false);
  const [pendingApprovals, setPendingApprovals] = useState(0);
  const location = useLocation();
  // Owner Switch desk: on /sip the shell hides CRM nav.
  // Outside sip_accounts always stays on the SIP shell (never Euler CRM desks).
  const sipMode = isSipAccounts || (isOwner && location.pathname.startsWith("/sip"));

  useEffect(() => {
    if (isSipAccounts) return undefined;
    if (location.pathname.startsWith("/sip") && isOwner) writeSipDeskMode("sip");
    else if (isOwner && !location.pathname.startsWith("/sip")) writeSipDeskMode("euler");
  }, [location.pathname, isOwner, isSipAccounts]);

  useEffect(() => {
    if (!canApproveLeads && !isExecutive && !isTeamLead) return undefined;
    let live = true;
    const load = () => get("/lead-requests/summary").then((d) => {
      if (live) setPendingApprovals(Number(d?.pending || 0));
    }).catch(() => {});
    load();
    const t = setInterval(load, 30000);
    return () => { live = false; clearInterval(t); };
  }, [canApproveLeads, isExecutive, isTeamLead, location.pathname]);

  // Close mobile drawer on route change
  useEffect(() => { setNavOpen(false); }, [location.pathname]);

  // Lock body scroll while mobile menu is open
  useEffect(() => {
    if (!navOpen) return undefined;
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { document.body.style.overflow = prev; };
  }, [navOpen]);

  return (
    <div className="h-[100dvh] bg-app overflow-hidden" data-testid="app-shell">
      {/* Mobile backdrop */}
      {navOpen && (
        <button
          type="button"
          data-testid="sidebar-backdrop"
          aria-label="Close menu"
          className="fixed inset-0 z-40 bg-ink/40 backdrop-blur-[2px] lg:hidden"
          onClick={() => setNavOpen(false)}
        />
      )}

      <Sidebar
        isOwner={isOwner}
        isAccounts={isAccounts}
        isSipAccounts={isSipAccounts}
        isSalesStaff={isSalesStaff}
        isField={isField}
        isMoneyDesk={isMoneyDesk}
        canViewFinance={canViewFinance}
        isOemFinance={isOemFinance}
        isCrm={isCrm}
        canEditCommercials={canEditCommercials}
        canManageShowroom={canManageShowroom}
        canManageStaff={canManageStaff}
        isSalesGm={isSalesGm}
        canApproveLeads={canApproveLeads}
        isExecutive={isExecutive}
        isTl={isTl}
        isTeamLead={isTeamLead}
        canViewMonthly={canViewMonthly}
        canMatchOemClaims={canMatchOemClaims}
        serviceAreas={user?.serviceAccess?.areas || []}
        pendingApprovals={pendingApprovals}
        open={navOpen}
        onClose={() => setNavOpen(false)}
        onNavigate={() => setNavOpen(false)}
        sipMode={sipMode}
      />

      <div className="lg:ml-64 flex flex-col h-[100dvh] min-w-0">
        <div className="shrink-0"><ConnectionBar /></div>
        {sessionError ? (
          <button type="button" data-testid="session-retry-bar"
            onClick={retrySession}
            className="shrink-0 z-40 w-full bg-amber-50 text-amber-900 text-xs font-semibold px-3 py-2 text-center">
            {sessionError} — Retry
          </button>
        ) : null}
        <Topbar onMenuOpen={() => setNavOpen(true)} sipMode={sipMode} />
        {/* NOTE: Drawers and modals portal to <body> via ui.js `Portal` so a
            transform on an ancestor cannot trap `position: fixed`. Do not add
            animate-fade-up (or any transform) on <main> — it used to pin overlays
            to the page-tall box instead of the viewport. */}
        <main className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain p-3 sm:p-6 lg:p-8 pb-[calc(0.75rem+env(safe-area-inset-bottom))] min-w-0">{children}</main>
      </div>
    </div>
  );
}
