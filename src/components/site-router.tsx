import { lazy, Suspense } from 'react';
import { createBrowserRouter, Link, Outlet, replace, RouterProvider } from 'react-router';
import App from '@/App';
import { AuthGate } from '@/components/auth-gate';
import { AuthShell } from '@/components/auth-forms';
import { financePageRoutes, mobilePath, viewPaths } from '@/lib/navigation';

const MobileApp = lazy(() => import('@/components/mobile-app').then((module) => ({ default: module.MobileApp })));

function ProtectedPages() {
  return <AuthGate><Outlet /></AuthGate>;
}

function RouteMessage({ title, detail }: { title: string; detail: string }) {
  return <AuthShell>
    <div className="auth-heading"><h1>{title}</h1><p>{detail}</p></div>
    <Link className="auth-button" to={viewPaths.overview}>Back to Dashboard</Link>
  </AuthShell>;
}

const router = createBrowserRouter([{
  errorElement: <RouteMessage title="Page unavailable" detail="Return to Dashboard or refresh to try again." />,
  children: [
    { path: '/goals', loader: () => replace(viewPaths.savings) },
    {
      element: <ProtectedPages />,
      children: [
        { element: <App />, children: financePageRoutes },
        { path: mobilePath, element: <Suspense fallback={<AuthShell><p role="status">Loading your workspace…</p></AuthShell>}><MobileApp /></Suspense> },
      ],
    },
    {
      path: '*',
      element: <RouteMessage title="Page not found" detail="Check the address or return to Dashboard." />,
    },
  ],
}]);

export function SiteRouter() {
  return <RouterProvider router={router} onError={() => {}} />;
}
