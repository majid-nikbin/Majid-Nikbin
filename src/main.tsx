import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import './index.css';

if (typeof window !== 'undefined') {
  const cap = (window as any).Capacitor;
  const isNativeCapacitor = Boolean(
    cap?.isNativePlatform?.() ||
      (window as any).MarinerNativeStorage ||
      (window as any).MarinerGnssBridge ||
      window.location.protocol === 'capacitor:' ||
      window.location.protocol === 'file:'
  );

  if ('serviceWorker' in navigator) {
    if (isNativeCapacitor) {
      // Native APK already bundles all assets locally; stale SW caches cause boot flicker & chunk mismatches
      navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => {});

      if ('caches' in window) {
        caches
          .keys()
          .then((keys) =>
            Promise.all(
              keys
                .filter((k) => k.startsWith('mariner-pro-offline-'))
                .map((k) => caches.delete(k))
            )
          )
          .catch(() => {});
      }
    } else {
      window.addEventListener('load', () => {
        navigator.serviceWorker.register('./sw.js').catch((err) => {
          console.warn('Offline Service Worker registration failed:', err);
        });
      });
    }
  }

  // Global crash listener for diagnostics
  window.addEventListener('error', (event) => {
    console.error('Mariner Pro global error:', event.error || event.message);
  });
}

const rootElement = document.getElementById('root');
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <ErrorBoundary>
        <App />
      </ErrorBoundary>
    </StrictMode>,
  );
}
