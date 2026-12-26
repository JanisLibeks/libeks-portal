import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './api/client';
import { Layout } from './components/Layout';
import { LauncherPage } from './pages/LauncherPage';
import { HaPage } from './apps/ha/HaPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { AccountPage } from './pages/AccountPage';
import { VoicePage } from './apps/ha/voice/VoicePage';
import { initTheme } from './theme/theme';
import { Skeleton } from './components/States';

// Admin-only pages load on demand (keeps the main bundle small for everyone else)
const CarPage = lazy(() => import('./apps/car/CarPage').then((m) => ({ default: m.CarPage })));
const DocsPage = lazy(() => import('./apps/docs/DocsPage').then((m) => ({ default: m.DocsPage })));
const FotoPage = lazy(() => import('./apps/foto/FotoPage').then((m) => ({ default: m.FotoPage })));
const PlansPage = lazy(() => import('./apps/plans/PlansPage').then((m) => ({ default: m.PlansPage })));
const AdminPage = lazy(() => import('./pages/admin/AdminPage').then((m) => ({ default: m.AdminPage })));
const ApprovePage = lazy(() => import('./pages/admin/ApprovePage').then((m) => ({ default: m.ApprovePage })));
const page = (el: React.ReactNode) => <Suspense fallback={<Skeleton className="h-60" />}>{el}</Suspense>;
import './index.css';

// Theme before the first paint (saved per device, or ?theme=hud|klasisks)
initTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      // Retry only network errors; API errors (401/403/502…) are shown immediately.
      retry: (failureCount, error) => !(error instanceof ApiError) && failureCount < 2,
      refetchOnWindowFocus: true,
    },
  },
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route element={<Layout />}>
            <Route index element={<LauncherPage />} />
            <Route path="apps/ha" element={<HaPage />} />
            <Route path="apps/car" element={page(<CarPage />)} />
            <Route path="apps/docs" element={page(<DocsPage />)} />
            <Route path="apps/foto" element={page(<FotoPage />)} />
            <Route path="apps/plans" element={page(<PlansPage />)} />
            <Route path="balss" element={<VoicePage />} />
            <Route path="account" element={<AccountPage />} />
            <Route path="admin" element={page(<AdminPage />)} />
            <Route path="approve/:id" element={page(<ApprovePage />)} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
