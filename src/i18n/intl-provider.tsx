'use client';

import { NextIntlClientProvider } from 'next-intl';
import { useSyncExternalStore, type ComponentProps } from 'react';

type Props = Required<
  Pick<
    ComponentProps<typeof NextIntlClientProvider>,
    'locale' | 'messages' | 'timeZone' | 'children'
  >
>;

const subscribe = () => () => {};
const localTimeZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;

/**
 * Shows times on the clock of whoever is reading. next-intl would take the
 * server's, usually UTC: `timeZone` is that one, as hydration has to match
 * what was rendered there.
 */
export function IntlProvider({ timeZone, ...props }: Props) {
  const local = useSyncExternalStore(subscribe, localTimeZone, () => timeZone);
  return <NextIntlClientProvider {...props} timeZone={local} />;
}
