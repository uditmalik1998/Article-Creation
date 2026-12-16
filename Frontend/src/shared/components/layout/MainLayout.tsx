import React, { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { PageTransition } from '../motion/PageTransition';
import { AppSidebar, useSidebarCollapsed } from './AppSidebar';
import { isMcCatalogLoaded, loadMcCatalog } from '../../../data/majorCategoryMcCodeMap';
import './MainLayout.css';

interface MainLayoutProps {
  children: React.ReactNode;
}

const AUTH_PATHS = new Set(['/login', '/register']);

const MainLayout: React.FC<MainLayoutProps> = ({ children }) => {
  const location = useLocation();
  const [collapsed, setCollapsed] = useSidebarCollapsed();

  const isAuthenticated = !!localStorage.getItem('authToken');
  const isAuthPage = AUTH_PATHS.has(location.pathname);
  const isLandingPage = location.pathname === '/';

  // FG major category catalog (MC codes) comes from the backend since 2026-12-16; pages
  // use it synchronously, so wait for it once after login. A failed load doesn't block.
  const needsCatalog = isAuthenticated && !isAuthPage && !isLandingPage;
  const [catalogReady, setCatalogReady] = useState(isMcCatalogLoaded());
  useEffect(() => {
    if (!needsCatalog || catalogReady) return;
    let alive = true;
    loadMcCatalog().finally(() => { if (alive) setCatalogReady(true); });
    return () => { alive = false; };
  }, [needsCatalog, catalogReady]);

  if (isAuthPage) {
    return <div className="auth-layout">{children}</div>;
  }

  // Landing page has its own LandingNavbar — no sidebar chrome.
  if (isLandingPage) {
    return (
      <div className="main-layout flex h-screen flex-col overflow-hidden">
        <main className="content-landing flex-1 overflow-auto">
          <PageTransition>{children}</PageTransition>
        </main>
      </div>
    );
  }

  // Authenticated app shell — left sidebar + content.
  return (
    <div className="main-layout flex h-screen overflow-hidden">
      {isAuthenticated && <AppSidebar collapsed={collapsed} onCollapsedChange={setCollapsed} />}
      <main className="content-shell flex-1 overflow-auto">
        {needsCatalog && !catalogReady
          ? <div className="flex h-full items-center justify-center text-sm text-slate-500">Loading…</div>
          : <PageTransition>{children}</PageTransition>}
      </main>
    </div>
  );
};

export default MainLayout;
