import { Check } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import type { ClientStage } from '@/lib/sales/delivery';
import type { OfferStatus } from '@/lib/sales/offers';

type Variant = Parameters<typeof Badge>[0]['variant'];

const OFFER: Record<OfferStatus, Variant> = {
  draft: 'outline',
  sent: 'secondary',
  viewed: 'secondary',
  declined: 'outline',
  expired: 'outline',
  // Signed is the one that waits for us.
  signed: 'default',
  paid: 'secondary',
  withdrawn: 'outline',
};

export function OfferBadge({ status }: { status: OfferStatus }) {
  const t = useTranslations('Sales.status');
  return (
    <Badge variant={OFFER[status]}>
      {status === 'paid' && <Check aria-hidden />}
      {t(status)}
    </Badge>
  );
}

const STAGE: Record<ClientStage, Variant> = {
  onboarding: 'secondary',
  building: 'default',
  support: 'secondary',
  ended: 'outline',
  paused: 'outline',
  refunded: 'outline',
};

export function StageBadge({ stage }: { stage: ClientStage }) {
  const t = useTranslations('Sales.stage');
  return <Badge variant={STAGE[stage]}>{t(stage)}</Badge>;
}
