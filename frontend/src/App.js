import React from "react";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { Toaster } from "sonner";
import { AuthProvider, useAuth } from "./context/AuthContext";
import ErrorBoundary from "./components/ErrorBoundary";
import Layout from "./components/Layout";
import Login from "./pages/Login";
import Share from "./pages/Share";
import Dashboard from "./pages/Dashboard";
import ExecutiveDashboard from "./pages/ExecutiveDashboard";
import FieldDashboard from "./pages/FieldDashboard";
import AccountsDashboard from "./pages/AccountsDashboard";
import Leads from "./pages/Leads";
import PriceMaster from "./pages/PriceMaster";
import PriceList from "./pages/PriceList";
import Inventory from "./pages/Inventory";
import Workshop from "./pages/Workshop";
import Cancellations from "./pages/Cancellations";
import SchemeMaster from "./pages/SchemeMaster";
import IncentiveMaster from "./pages/IncentiveMaster";
import ExecutiveIncentive from "./pages/ExecutiveIncentive";
import Payments from "./pages/Payments";
import Deliveries from "./pages/Deliveries";
import OemBilling from "./pages/OemBilling";
import BodyChangeRegister from "./pages/BodyChangeRegister";
import Finance from "./pages/Finance";
import Insurance from "./pages/Insurance";
import ClaimsRoute, { OemClaimsRoute } from "./pages/ClaimsRoute";
import Activities from "./pages/Activities";
import DealerEarnings from "./pages/DealerEarnings";
import Quotations from "./pages/Quotations";
import Bookings from "./pages/Bookings";
import Settings from "./pages/Settings";
import InsurancePayoutReport from "./pages/InsurancePayoutReport";
import InsuranceAgents from "./pages/InsuranceAgents";
import Staff from "./pages/Staff";
import WhatsAppInbox from "./pages/WhatsAppInbox";
import EarningsReport from "./pages/EarningsReport";
import OwnerCommercialReport from "./pages/OwnerCommercialReport";
import OemClaimDashboard from "./pages/OemClaimDashboard";
import ClaimExceptions from "./pages/ClaimExceptions";
import ERPProductionAudit from "./pages/ERPProductionAudit";
import AuditLog from "./pages/AuditLog";
import LoginDevices from "./pages/LoginDevices";
import EditLog from "./pages/EditLog";
import DealVerify from "./pages/DealVerify";
import OemFinance from "./pages/OemFinance";
import ClaimReconciliation from "./pages/ClaimReconciliation";
import DroppedExtraSupport from "./pages/DroppedExtraSupport";
import OemExtraSupport from "./pages/OemExtraSupport";
import Allocation from "./pages/Allocation";
import SalesGmDashboard from "./pages/SalesGmDashboard";
import Approvals from "./pages/Approvals";
import MonthlyRegister from "./pages/MonthlyRegister";
import SipBalance from "./pages/SipBalance";
import CrmDashboard from "./pages/CrmDashboard";

function homePath(auth) {
  // The OEM finance desk has exactly one page. Sending it anywhere else would
  // bounce off the API's 403 and look like a broken app.
  if (auth.isOemFinance) return "/oem-finance";
  if (auth.isSipAccounts) return "/sip";
  if (auth.isAccounts) return "/accounts";
  if (auth.isField) return "/field";
  return "/";
}

function Protected({ children, ownerOnly, salesOnly, moneyDesk, financeView, fieldOk, fieldOnly, accountsHome, accountsOk, oemOk, dealDesk, showroomDesk, staffDesk, gmHome, monthlyOk, oemClaimDesk, serviceDesk, sipDesk }) {
  const auth = useAuth();
  const { user, isOwner, isSalesStaff, isField, isMoneyDesk, isAccounts, isSipAccounts, canViewFinance, isOemFinance, isCrm, canEditCommercials, canManageShowroom, canManageStaff, isSalesGm, canViewMonthly, canMatchOemClaims, sessionError, retrySession } = auth;
  const loc = useLocation();
  if (user === undefined) {
    return (
      <div className="min-h-screen grid place-items-center p-6 text-center">
        <div>
          <div className="text-ink-faint">Signing you in…</div>
          {sessionError ? <p className="text-sm text-amber-800 mt-2">{sessionError}</p> : null}
          <button type="button" className="mt-4 text-sm text-cobalt underline" onClick={() => retrySession()}>
            Retry
          </button>
        </div>
      </div>
    );
  }
  if (!user) return <Navigate to="/login" state={{ from: loc }} replace />;
  // An outside role reaches only the pages that name it. Everything else is a
  // redirect here and a 403 on the API — the browser is not the enforcement.
  if (isOemFinance && !oemOk) return <Navigate to="/oem-finance" replace />;
  // Outside SIP login: cash log + password only — never Euler CRM desks.
  if (isSipAccounts && !sipDesk && loc.pathname !== "/settings") {
    return <Navigate to="/sip" replace />;
  }
  // CRM stays on its own desk. Existing roles are unchanged by this gate.
  if (isCrm && loc.pathname !== "/" && loc.pathname !== "/whatsapp" && loc.pathname !== "/settings") {
    return <Navigate to="/" replace />;
  }
  if (ownerOnly && !isOwner) return <Navigate to={homePath(auth)} replace />;
  if (sipDesk && !isOwner && !isSipAccounts) return <Navigate to={homePath(auth)} replace />;
  if (dealDesk && !canEditCommercials) return <Navigate to={homePath(auth)} replace />;
  if (showroomDesk && !canManageShowroom) return <Navigate to={homePath(auth)} replace />;
  if (serviceDesk && !isOwner && !(user?.serviceAccess?.areas || []).length) return <Navigate to={homePath(auth)} replace />;
  if (staffDesk && !canManageStaff) return <Navigate to={homePath(auth)} replace />;
  if (fieldOnly && !isField && !isOwner) return <Navigate to={homePath(auth)} replace />;
  if (gmHome && !isSalesGm && !isOwner) return <Navigate to={homePath(auth)} replace />;
  if (monthlyOk && !canViewMonthly) return <Navigate to={homePath(auth)} replace />;
  if (accountsHome && !isAccounts && !isOwner && !isSalesStaff) {
    return <Navigate to={homePath(auth)} replace />;
  }
  if (financeView && !canViewFinance) return <Navigate to={homePath(auth)} replace />;
  if (moneyDesk && !isMoneyDesk) return <Navigate to={homePath(auth)} replace />;
  if (oemClaimDesk && !canMatchOemClaims) return <Navigate to={homePath(auth)} replace />;
  if (salesOnly && !isSalesStaff && !isCrm && !(fieldOk && isField) && !(accountsOk && isAccounts)) {
    return <Navigate to={homePath(auth)} replace />;
  }
  return <Layout><ErrorBoundary compact>{children}</ErrorBoundary></Layout>;
}

function HomeRedirect() {
  const { isAccounts, isField, isExecutive, isOemFinance, isSipAccounts, isSalesGm, isTl, isTeamLead, isCrm } = useAuth();
  if (isOemFinance) return <Navigate to="/oem-finance" replace />;
  if (isSipAccounts) return <Navigate to="/sip" replace />;
  if (isCrm) return <CrmDashboard />;
  if (isAccounts) return <Navigate to="/accounts" replace />;
  if (isField) return <Navigate to="/field" replace />;
  if (isSalesGm) return <SalesGmDashboard />;
  if (isExecutive) return <ExecutiveDashboard />;
  if (isTeamLead) return <ExecutiveDashboard teamView />;
  if (isTl) {
    return (
      <div data-testid="tl-home">
        <Dashboard />
        <div className="mt-10 pt-8 border-t border-line">
          <ExecutiveDashboard teamView />
        </div>
      </div>
    );
  }
  return <Dashboard />;
}

function AppRoutes() {
  const P = (el, opts = {}) => (
    <Protected
      ownerOnly={opts.ownerOnly}
      salesOnly={opts.salesOnly}
      moneyDesk={opts.moneyDesk}
      financeView={opts.financeView}
      fieldOk={opts.fieldOk}
      fieldOnly={opts.fieldOnly}
      accountsHome={opts.accountsHome}
      accountsOk={opts.accountsOk}
      oemOk={opts.oemOk}
      dealDesk={opts.dealDesk}
      showroomDesk={opts.showroomDesk}
      serviceDesk={opts.serviceDesk}
      staffDesk={opts.staffDesk}
      gmHome={opts.gmHome}
      monthlyOk={opts.monthlyOk}
      oemClaimDesk={opts.oemClaimDesk}
      sipDesk={opts.sipDesk}
    >
      {el}
    </Protected>
  );
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/share" element={<Share />} />
      <Route path="/" element={P(<HomeRedirect />)} />
      <Route path="/monthly" element={P(<MonthlyRegister />, { monthlyOk: true })} />
      <Route path="/accounts" element={P(<AccountsDashboard />, { accountsHome: true })} />
      <Route path="/field" element={P(<FieldDashboard />, { fieldOnly: true })} />
      <Route path="/gm" element={P(<SalesGmDashboard />, { gmHome: true })} />
      <Route path="/leads" element={P(<Leads />, { salesOnly: true, fieldOk: true, accountsOk: true })} />
      <Route path="/followup-leads" element={P(<Leads followup />, { salesOnly: true, fieldOk: true, accountsOk: true })} />
      <Route path="/approvals" element={P(<Approvals />, { salesOnly: true })} />
      <Route path="/bookings" element={P(<Bookings />, { salesOnly: true, fieldOk: true })} />
      <Route path="/quotations" element={P(<Quotations />, { salesOnly: true })} />
      <Route path="/activities" element={P(<Activities />, { salesOnly: true })} />
      <Route path="/whatsapp" element={P(<WhatsAppInbox />, { salesOnly: true })} />
      {/* Every role that sees the funnel sees who is dropping out of it. The API
          scopes an executive to their own leads. */}
      <Route path="/cancellations" element={P(<Cancellations />, { fieldOk: true })} />
      {/* Owner too, so you can see exactly what the OEM sees before issuing a login. */}
      <Route path="/oem-finance" element={P(<OemFinance />, { oemOk: true })} />
      <Route path="/allocation" element={P(<Allocation />, { showroomDesk: true })} />
      <Route path="/sip" element={P(<SipBalance />, { sipDesk: true })} />
      <Route path="/payments" element={P(<Payments />, { moneyDesk: true })} />
      <Route path="/finance" element={P(<Finance />, { financeView: true })} />
      <Route path="/insurance" element={P(<Insurance />, { moneyDesk: true })} />
      <Route path="/insurance-agents" element={P(<InsuranceAgents />, { ownerOnly: true })} />
      <Route path="/deliveries" element={P(<Deliveries />)} />
      <Route path="/oem-billing" element={P(<OemBilling />, { oemClaimDesk: true })} />
      <Route path="/body-change-register" element={P(<BodyChangeRegister />, { oemClaimDesk: true })} />
      <Route path="/claims" element={P(<ClaimsRoute />, { oemClaimDesk: true })} />
      {/* Euler's own claim workflow. The new Claims page can send these routes
          back into itself. Classic mode still renders the original screens. */}
      <Route path="/oem-claims" element={P(<OemClaimsRoute />, { oemClaimDesk: true })} />
      <Route path="/oem-claims/no-vehicle" element={P(<OemClaimsRoute missingVehicleOnly />, { oemClaimDesk: true })} />
      <Route path="/oem-extra-support" element={P(<OemExtraSupport />, { oemClaimDesk: true })} />
      <Route path="/dropped-extra-support" element={P(<DroppedExtraSupport />, { oemClaimDesk: true })} />
      <Route path="/claim-reconciliation" element={P(<ClaimReconciliation />, { ownerOnly: true })} />
      <Route path="/scheme-master" element={P(<SchemeMaster />, { showroomDesk: true })} />
      <Route path="/incentive-master" element={P(<IncentiveMaster />, { ownerOnly: true })} />
      <Route path="/executive-incentive" element={P(<ExecutiveIncentive />, { gmHome: true })} />
      <Route path="/dealer-earnings" element={P(<DealerEarnings />, { ownerOnly: true })} />
      <Route path="/insurance-report" element={P(<InsurancePayoutReport />, { ownerOnly: true })} />
      <Route path="/earnings-report" element={P(<EarningsReport />, { ownerOnly: true })} />
      <Route path="/owner-commercial" element={P(<OwnerCommercialReport />, { ownerOnly: true })} />
      <Route path="/oem-claim-dashboard" element={P(<OemClaimDashboard />, { ownerOnly: true })} />
      <Route path="/claim-exceptions" element={P(<ClaimExceptions />, { ownerOnly: true })} />
      <Route path="/erp-audit" element={P(<ERPProductionAudit />, { ownerOnly: true })} />
      <Route path="/audit-log" element={P(<AuditLog />, { ownerOnly: true })} />
      <Route path="/login-devices" element={P(<LoginDevices />, { ownerOnly: true })} />
      <Route path="/edit-log" element={P(<EditLog />, { salesOnly: true })} />
      <Route path="/deal-verify" element={P(<DealVerify />, { showroomDesk: true })} />
      <Route path="/price-list" element={P(<PriceList />, { salesOnly: true, fieldOk: true })} />
      <Route path="/inventory" element={P(<Inventory />)} />
      <Route path="/service" element={P(<Workshop />, { serviceDesk: true })} />
      <Route path="/workshop" element={P(<Workshop />, { serviceDesk: true })} />
      <Route path="/price-master" element={P(<PriceMaster />, { ownerOnly: true })} />
      <Route path="/staff" element={P(<Staff />, { staffDesk: true })} />
      <Route path="/settings" element={P(<Settings />)} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Toaster richColors position="top-center" duration={4000} />
        <AuthProvider>
          <AppRoutes />
        </AuthProvider>
      </BrowserRouter>
    </ErrorBoundary>
  );
}
