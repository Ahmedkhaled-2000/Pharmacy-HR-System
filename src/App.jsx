import React from 'react';
import { AuthProvider } from './context/AuthContext';
import { DataProvider } from './context/DataContext';
import { UIProvider } from './context/UIContext';
import { NotificationProvider } from './context/NotificationContext';
import AppRoutes from './routes/AppRoutes';
import GlobalModalsContainer from './components/modals/GlobalModalsContainer';
import AppUpdateWatcher from './components/common/AppUpdateWatcher';
import UniversalShortcutsController from './components/common/UniversalShortcutsController';
import DesktopSystemTitleBar from './components/layout/DesktopSystemTitleBar';
import { getMobileConfig, applyMobileScale } from './utils/mobileConfigHelper';

/**
 * Inner Application shell
 */
function AppContent() {
  const [isDesktop] = React.useState(() => {
    return typeof window !== 'undefined' && Boolean(window.desktopAPI?.isDesktop);
  });

  React.useEffect(() => {
    if (typeof window !== 'undefined' && window.desktopAPI?.isDesktop) {
      document.body.classList.add('is-desktop-mode');
      document.documentElement.classList.add('is-desktop-app');
    } else {
      // تطبيق مقياس الخطوط وتكبير الواجهة المحفوظ للموبايل
      try {
        const cfg = getMobileConfig();
        if (cfg?.fontScale) {
          applyMobileScale(cfg.fontScale);
        }
      } catch {}
    }
  }, []);

  const isKioskRoute = typeof window !== 'undefined' && window.location.pathname.startsWith('/kiosk');

  return (
    <div className={`app-root-shell ${isDesktop ? 'is-desktop-environment' : ''}`}>
      <DesktopSystemTitleBar />
      <div className={`app-viewport-wrapper ${isDesktop ? 'desktop-viewport-fixed' : ''}`}>
        <AppRoutes />
      </div>
      {!isKioskRoute && <GlobalModalsContainer />}
      <AppUpdateWatcher />
      {!isKioskRoute && <UniversalShortcutsController />}
    </div>
  );
}

/**
 * Main Application Root with Modular Context Architecture
 */
export default function App() {
  return (
    <AuthProvider>
      <DataProvider>
        <UIProvider>
          <NotificationProvider>
            <AppContent />
          </NotificationProvider>
        </UIProvider>
      </DataProvider>
    </AuthProvider>
  );
}
