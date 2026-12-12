import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Route, Routes } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ApiError } from './api/client';
import { Layout } from './components/Layout';
import { LauncherPage } from './pages/LauncherPage';
import { HaPage } from './apps/ha/HaPage';
import { CarPage } from './apps/car/CarPage';
import { DocsPage } from './apps/docs/DocsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { AccountPage } from './pages/AccountPage';
import { AdminPage } from './pages/admin/AdminPage';
import { ApprovePage } from './pages/admin/ApprovePage';
import { VoicePage } from './apps/ha/voice/VoicePage';
import { initTheme } from './theme/theme';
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
            <Route path="apps/car" element={<CarPage />} />
            <Route path="apps/docs" element={<DocsPage />} />
            <Route path="balss" element={<VoicePage />} />
            <Route path="account" element={<AccountPage />} />
            <Route path="admin" element={<AdminPage />} />
            <Route path="approve/:id" element={<ApprovePage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>
  </StrictMode>,
);
