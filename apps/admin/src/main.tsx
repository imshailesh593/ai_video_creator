import { Authenticated, Refine, useLogout } from '@refinedev/core';
import routerProvider from '@refinedev/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes } from 'react-router';
import { Accounting } from './accounting';
import { Audit } from './audit';
import { Dashboard } from './dashboard';
import './index.css';
import { Login } from './login';
import { Payments } from './payments';
import { Security } from './security';
import { SiteSettings } from './site-settings';
import { Switches } from './switches';
import { SystemHealth } from './health';
import { Payouts } from './payouts';
import { PipelineSettings } from './pipeline-settings';
import { InvoiceSettings } from './invoice-settings';
import { Plans } from './plans';
import { authProvider, dataProvider } from './providers';
import { ReferralSettings } from './referral-settings';
import { Renders } from './renders';
import { Users } from './users';

const links = [['/', 'Dashboard'], ['/users', 'Users'], ['/plans', 'Plans'], ['/payments', 'Payments'], ['/accounting', 'Accounting'], ['/invoice-settings', 'Invoice details'], ['/renders', 'Videos'], ['/video-settings', 'Video settings'], ['/payouts', 'Payouts'], ['/referrals', 'Referral settings'], ['/switches', 'Switches'], ['/site', 'Site settings'], ['/health', 'System health'], ['/security', 'Security'], ['/audit', 'Audit log']] as const;

function Shell() {
  const { mutate: logout } = useLogout();
  return (
    <div className="mx-auto max-w-6xl px-6 py-6">
      <nav className="mb-6 flex flex-wrap items-center gap-4 text-sm font-medium">
        {links.map(([to, label]) => (
          <NavLink key={to} to={to} end className={({ isActive }) => (isActive ? 'text-indigo-600' : '')}>{label}</NavLink>
        ))}
        <button className="btn-quiet ml-auto" onClick={() => logout()}>Sign out</button>
      </nav>
      <Outlet />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      <Refine
        routerProvider={routerProvider}
        authProvider={authProvider}
        dataProvider={dataProvider}
        resources={[{ name: 'users', list: '/users' }, { name: 'payouts', list: '/payouts' }, { name: 'audit', list: '/audit' }, { name: 'renders', list: '/renders' }, { name: 'plans', list: '/plans' }, { name: 'payments', list: '/payments' }]}
        options={{ disableTelemetry: true }}
      >
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route
            element={
              <Authenticated key="admin" fallback={<Navigate to="/login" />} loading={<p className="p-6">Loading…</p>}>
                <Shell />
              </Authenticated>
            }
          >
            <Route index element={<Dashboard />} />
            <Route path="/users" element={<Users />} />
            <Route path="/plans" element={<Plans />} />
            <Route path="/payments" element={<Payments />} />
            <Route path="/invoice-settings" element={<InvoiceSettings />} />
            <Route path="/renders" element={<Renders />} />
            <Route path="/video-settings" element={<PipelineSettings />} />
            <Route path="/payouts" element={<Payouts />} />
            <Route path="/referrals" element={<ReferralSettings />} />
            <Route path="/accounting" element={<Accounting />} />
            <Route path="/switches" element={<Switches />} />
            <Route path="/site" element={<SiteSettings />} />
            <Route path="/health" element={<SystemHealth />} />
            <Route path="/security" element={<Security />} />
            <Route path="/audit" element={<Audit />} />
          </Route>
        </Routes>
      </Refine>
    </BrowserRouter>
  </StrictMode>,
);
