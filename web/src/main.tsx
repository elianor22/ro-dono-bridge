import { type ComponentType, lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';

/** Shown when the API is not reachable, for example while the server is still starting. */
function LoadError() {
  return (
    <main role="alert" className="px-4 py-16 text-center text-sm text-[#141413]">
      <p>Server tidak bisa dihubungi. Pastikan aplikasinya sedang menyala.</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-3 cursor-pointer underline underline-offset-2"
      >
        Coba lagi
      </button>
    </main>
  );
}

// Separate bundles, so donors do not download the admin dashboard.
const Page = lazy((): Promise<{ default: ComponentType }> => {
  const page = window.location.pathname === '/donate' ? import('./DonatePage') : import('./App');
  return page.catch((err: unknown) => {
    console.error(err);
    return { default: LoadError };
  });
});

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
