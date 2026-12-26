import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

// Separate bundles, so donors do not download the admin dashboard.
const Page = lazy(() =>
  window.location.pathname === '/donate' ? import('./DonatePage') : import('./App')
);

const container = document.getElementById('root');
if (!container) {
  throw new Error('Missing #root element');
}

createRoot(container).render(
  <StrictMode>
    <Suspense>
      <Page />
    </Suspense>
  </StrictMode>
);
