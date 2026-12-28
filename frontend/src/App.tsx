import { PageLoader } from './components/Skeletons';
import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import ErrorBoundary from './components/ErrorBoundary';
import ProtectedRoute from './components/ProtectedRoute';
import CnWorkInProgress from './components/CnWorkInProgress';
import LoginPage from './pages/LoginPage';
import ShopPage from './pages/ShopPage';
import { LanguageProvider } from './context/LanguageContext';
import EasterEggHost from './components/EasterEggHost';

const InventoryPage = lazy(() => import('./pages/InventoryPage'));
const CatalogPage = lazy(() => import('./pages/CatalogPage'));
const BundlePage = lazy(() => import('./pages/BundlePage'));
const BundleDetailPage = lazy(() => import('./pages/BundleDetailPage'));
const PricesPage = lazy(() => import('./pages/PricesPage'));
const AccessoryPage = lazy(() => import('./pages/AccessoryPage'));
const ReflectivePage = lazy(() => import('./pages/ReflectivePage'));
const BattlePassPage = lazy(() => import('./pages/BattlePassPage'));
const ProfilePage = lazy(() => import('./pages/ProfilePage'));
const SettingsPage = lazy(() => import('./pages/SettingsPage'));

function CnGate({ page, children }: { page: string; children: React.ReactNode }) {
  const { state } = useAuth();
  if (state.puuid?.startsWith('cn:')) {
    return <CnWorkInProgress page={page} />;
  }
  return <>{children}</>;
}

export default function App() {
  return (
    <AuthProvider>
      <LanguageProvider>
        <BrowserRouter basename={import.meta.env.BASE_URL}>
          <ErrorBoundary>
            <Suspense fallback={<PageLoader />}>
              <Routes>
                <Route path="/" element={<LoginPage />} />
                <Route
                  path="/shop"
                  element={
                    <ProtectedRoute>
                      <ShopPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/inventory"
                  element={
                    <ProtectedRoute>
                      <InventoryPage />
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/profile"
                  element={
                    <ProtectedRoute>
                      <CnGate page="Profile">
                        <ProfilePage />
                      </CnGate>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/battlepass"
                  element={
                    <ProtectedRoute>
                      <CnGate page="Battle Pass">
                        <BattlePassPage />
                      </CnGate>
                    </ProtectedRoute>
                  }
                />
                <Route
                  path="/accessories"
                  element={
                    <ProtectedRoute>
                      <CnGate page="Accessories">
                        <AccessoryPage />
                      </CnGate>
                    </ProtectedRoute>
                  }
                />
                <Route path="/settings" element={<SettingsPage />} />
                <Route path="/catalog" element={<CatalogPage />} />
                <Route path="/bundle" element={<BundlePage />} />
                <Route path="/bundle/:uuid" element={<BundleDetailPage />} />
                <Route path="/prices" element={<PricesPage />} />
                <Route path="/reflective" element={<ReflectivePage />} />
              </Routes>
            </Suspense>
          </ErrorBoundary>
          <EasterEggHost />
        </BrowserRouter>
      </LanguageProvider>
    </AuthProvider>
  );
}
