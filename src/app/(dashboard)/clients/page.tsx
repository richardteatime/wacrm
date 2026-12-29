import { Suspense } from 'react';
import { ClientsView } from '@/components/sales/clients-view';

// Clients and offers. The page is behind the middleware and the dashboard
// shell; what it shows is loaded under RLS.
export default function ClientsPage() {
  // `useSearchParams` needs the boundary: see the settings page.
  return (
    <Suspense fallback={null}>
      <ClientsView />
    </Suspense>
  );
}
