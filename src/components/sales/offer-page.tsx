'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { ChevronDown } from 'lucide-react';
import { Button, buttonVariants } from '@/components/ui/button';
import { fillContract, withBlanks } from '@/lib/sales/contract';
import { longDay } from '@/lib/sales/days';
import type { OfferView } from '@/lib/sales/offer-page';
import { canBeSigned, type Buyer } from '@/lib/sales/offers';
import { cn } from '@/lib/utils';
import { ContractText } from './contract-text';
import {
  OfferAccesses,
  OfferCalls,
  OfferIncludes,
  OfferPrice,
  OfferSteps,
  Section,
} from './offer-sections';
import { OfferSignature } from './offer-signature';
import { OfferStatusPanel } from './offer-status';

const SIGN_ID = 'sign';

/** On paper everything is a size smaller. */
const PRINT_CSS =
  '@page { margin: 18mm 16mm; } ' +
  '@media print { html { font-size: 80%; } li { break-inside: avoid; } }';

/** The answer of /api/offer: the offer as it is now, or what went wrong. */
export type OfferReply = { offer?: OfferView; error?: string; code?: string };

/** The offer as the client reads it, signs it, and finds it afterwards. */
export function OfferPage({
  token,
  initial,
  isPreview,
}: {
  token: string;
  initial: OfferView;
  /** One of us having a look. */
  isPreview: boolean;
}) {
  const t = useTranslations('Offer');
  const [offer, setOffer] = useState(initial);
  const [buyer, setBuyer] = useState<Buyer>(initial.buyer);
  const panel = useRef<HTMLDivElement>(null);

  async function post(body: Record<string, unknown>): Promise<OfferReply> {
    const response = await fetch(`/api/offer/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const reply: OfferReply = await response.json();
    if (reply.offer) setOffer(reply.offer);
    return reply;
  }

  // Said by the browser: a chat that fetches the link to show what it is
  // about has not opened the offer.
  useEffect(() => {
    if (isPreview) return;
    fetch(`/api/offer/${token}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'view' }),
    }).catch(() => {});
  }, [isPreview, token]);

  /** Signed, turned down, withdrawn from: what happens next is at the top. */
  function showPanel() {
    requestAnimationFrame(() => {
      panel.current?.scrollIntoView({ block: 'center' });
      panel.current?.focus({ preventScroll: true });
    });
  }

  const { package: sold, signed, status } = offer;
  const isOpen = canBeSigned(status, signed !== null);

  return (
    <div className="paper bg-background text-foreground min-h-dvh text-base">
      <style>{PRINT_CSS}</style>
      {isPreview && (
        <p className="bg-primary text-primary-foreground px-5 py-2.5 text-center text-sm print:hidden">
          {t('preview')}
        </p>
      )}
      <main className="mx-auto max-w-3xl px-5 py-10 sm:px-8 sm:py-14 print:max-w-none print:p-0">
        <header className="flex flex-wrap items-baseline justify-between gap-x-8 gap-y-1">
          <p className="text-lg font-semibold">{offer.from}</p>
          <p className="text-muted-foreground text-sm tabular-nums">
            {t('number', { number: offer.number, date: longDay(offer.date) })}
          </p>
        </header>

        <OfferStatusPanel
          ref={panel}
          offer={offer}
          isPreview={isPreview}
          post={post}
          onDone={showPanel}
        />

        {(signed || status !== 'withdrawn') && (
          <>
            <div className="pt-12 pb-10 sm:pt-16">
              <h1 className="text-4xl font-semibold tracking-tight text-balance sm:text-5xl">
                {sold.name}
              </h1>
              {sold.audience && (
                <p className="text-muted-foreground mt-4 max-w-prose text-lg">
                  {sold.audience}
                </p>
              )}
              {offer.message && (
                <p className="border-primary mt-8 max-w-prose border-l-2 pl-5 leading-relaxed whitespace-pre-line">
                  {offer.message}
                </p>
              )}
            </div>

            <OfferPrice offer={offer}>
              {isOpen && (
                <a
                  href={`#${SIGN_ID}`}
                  className={cn(
                    buttonVariants(),
                    'h-11 px-5 text-base print:hidden'
                  )}
                >
                  {t('goToSign')}
                </a>
              )}
            </OfferPrice>
            <OfferIncludes sold={sold} />
            <OfferSteps sold={sold} />
            <OfferCalls calls={sold.calls} />
            <OfferAccesses accesses={sold.accesses} />

            <Section
              label={t('contract')}
              className="print:block print:break-before-page print:border-0"
            >
              <Contract
                hash={signed?.hash}
                text={
                  signed?.contract ??
                  withBlanks(
                    fillContract(offer.contract, {
                      buyer_name: buyer.name,
                      buyer_tax_id: buyer.tax_id,
                      buyer_address: buyer.address,
                      buyer_email: buyer.email,
                      buyer_phone: buyer.phone,
                      signature: buyer.name,
                    })
                  )
                }
              />
            </Section>

            {isOpen && (
              <Section label={t('sign')} id={SIGN_ID}>
                <OfferSignature
                  offer={offer}
                  buyer={buyer}
                  onBuyer={setBuyer}
                  isPreview={isPreview}
                  post={post}
                  onDone={showPanel}
                />
              </Section>
            )}
          </>
        )}

        <Footer offer={offer} />
      </main>
    </div>
  );
}

/** A few lines of it, then all of it. On paper, always all of it. */
function Contract({ text, hash }: { text: string; hash?: string }) {
  const t = useTranslations('Offer');
  const [isOpen, setIsOpen] = useState(false);
  return (
    <div className="relative">
      <div
        id="contract-text"
        className={cn(!isOpen && 'max-h-72 overflow-hidden print:max-h-none')}
      >
        <ContractText text={text} className="text-[0.9375rem]" />
        {hash && (
          <p className="text-muted-foreground mt-6 text-xs break-all">
            {t('hash', { hash })}
          </p>
        )}
      </div>
      <div
        className={cn(
          'print:hidden',
          isOpen
            ? 'pt-5'
            : 'from-background via-background/90 absolute inset-x-0 bottom-0 bg-linear-to-t pt-20'
        )}
      >
        <Button
          variant="outline"
          className="h-11 px-4 text-base"
          aria-expanded={isOpen}
          aria-controls="contract-text"
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen ? t('contractLess') : t('contractMore')}
          <ChevronDown className={cn(isOpen && 'rotate-180')} />
        </Button>
      </div>
    </div>
  );
}

function Footer({ offer: { seller } }: { offer: OfferView }) {
  const t = useTranslations('Offer');
  const { name, tax_id, email, privacy_url } = seller;
  const details = [name, tax_id && t('taxId', { number: tax_id }), email];
  return (
    <footer className="border-border text-muted-foreground mt-10 border-t pt-6 text-sm">
      <p className="print:hidden">{t('questions')}</p>
      <p className="mt-1">
        {details.filter(Boolean).join(' · ')}
        {privacy_url && (
          <>
            {details.some(Boolean) && ' · '}
            <a
              href={privacy_url}
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              {t('privacy')}
            </a>
          </>
        )}
      </p>
    </footer>
  );
}
