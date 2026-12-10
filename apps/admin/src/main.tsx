import { Authenticated, Refine, useLogout } from '@refinedev/core';
import routerProvider from '@refinedev/react-router';
import { Activity, ChartColumn, Clapperboard, CreditCard, FileText, Gift, Globe, LayoutDashboard, LogOut, Menu, Package, ScrollText, Send, ShieldCheck, SlidersHorizontal, ToggleRight, Users as Users2 } from 'lucide-react';
import { StrictMode, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, NavLink, Outlet, Route, Routes, useLocation } from 'react-router';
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

const groups = [
  { title: '', links: [['/', 'Dashboard', LayoutDashboard]] },
  { title: 'Customers', links: [['/users', 'Users', Users2], ['/renders', 'Videos', Clapperboard]] },
  {
    title: 'Money',
    links: [['/plans', 'Plans', Package], ['/payments', 'Payments', CreditCard], ['/payouts', 'Payouts', Send], ['/accounting', 'Accounting', ChartColumn], ['/invoice-settings', 'Invoice details', FileText], ['/referrals', 'Referral settings', Gift]],
  },
  {
    title: 'System',
    links: [['/video-settings', 'Video settings', SlidersHorizontal], ['/switches', 'Switches', ToggleRight], ['/site', 'Site settings', Globe], ['/health', 'System health', Activity], ['/security', 'Security', ShieldCheck], ['/audit', 'Audit log', ScrollText]],
  },
] as const;

function Shell() {
  const { mutate: logout } = useLogout();
  const { pathname } = useLocation();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);

  return (
    <div className="min-h-screen lg:pl-64">
      <header className="sticky top-0 z-30 flex items-center gap-3 border-b border-stone-200 bg-white px-4 py-3 lg:hidden">
        <button className="btn-quiet px-2" onClick={() => setOpen(!open)} aria-label="Menu" aria-expanded={open}><Menu className="size-5" aria-hidden /></button>
        <span className="font-bold">AI Video admin</span>
      </header>
      {open && <div className="fixed inset-0 z-30 bg-ink-950/50 lg:hidden" onClick={() => setOpen(false)} />}
      <aside className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col bg-ink-950 text-stone-300 transition-transform lg:translate-x-0 ${open ? 'translate-x-0' : '-translate-x-full'}`}>
        <div className="flex items-center gap-2.5 px-5 py-5">
          <span className="grid size-9 place-items-center rounded-xl bg-gradient-to-br from-marigold to-brand-600 text-white"><Clapperboard className="size-5" aria-hidden /></span>
          <span className="leading-tight"><span className="block font-bold text-white">AI Video</span><span className="block text-xs text-stone-400">Admin panel</span></span>
        </div>
        <nav className="flex-1 space-y-5 overflow-y-auto px-3 pb-4">
          {groups.map((group) => (
            <div key={group.title} className="space-y-0.5">
              {group.title && <p className="px-3 pb-1 text-[11px] font-bold tracking-widest text-stone-500 uppercase">{group.title}</p>}
              {group.links.map(([to, label, Icon]) => (
                <NavLink
                  key={to} to={to} end
                  className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition ${isActive ? 'bg-white/10 text-white [&>svg]:text-marigold' : 'hover:bg-white/5 hover:text-white'}`}
                >
                  <Icon className="size-4 shrink-0" aria-hidden />{label}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <div className="border-t border-white/10 p-3">
          <button className="flex w-full cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium hover:bg-white/5 hover:text-white" onClick={() => logout()}>
            <LogOut className="size-4" aria-hidden />Sign out
          </button>
        </div>
      </aside>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-8 sm:py-8">
        <Outlet />
      </main>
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
