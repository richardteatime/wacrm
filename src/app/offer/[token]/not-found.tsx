import { useTranslations } from 'next-intl';

export default function OfferNotFound() {
  const t = useTranslations('Offer');
  return (
    <main className="paper mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-2 px-6 py-16">
      <h1 className="text-2xl font-semibold">{t('missingTitle')}</h1>
      <p className="text-muted-foreground">{t('missingText')}</p>
    </main>
  );
}
