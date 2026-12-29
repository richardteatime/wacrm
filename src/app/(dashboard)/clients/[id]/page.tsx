import { notFound } from 'next/navigation';
import { ClientView } from '@/components/sales/client-view';
import { isUuid } from '@/lib/api/v1/pagination';

/** `/clients/<id>`: what to deliver, the calls, the instalments. */
export default async function ClientPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  if (!isUuid(id)) notFound();
  return <ClientView id={id} />;
}
