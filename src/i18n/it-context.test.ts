import { createTranslator } from 'next-intl';
import { format, formatDistance } from 'date-fns';
import { describe, expect, it } from 'vitest';
import messages from '../../messages/it.json';
import { getDateLocale } from './date-locale';
import type { Translate } from '@/lib/i18n/translate';
import { presenceLabel } from '@/lib/presence';
import { buildHandoffSummary } from '@/lib/ai/handoff';
import { notificationText } from '@/lib/notifications/notification-text';

function translator(namespace: string): Translate {
  return createTranslator({
    locale: 'it',
    messages,
    namespace: namespace as never,
    onError: (error) => {
      throw error;
    },
  }) as unknown as Translate;
}

describe('Italian messages in their UI context', () => {
  it('makes the mode agree with the sentence around it', () => {
    const t = translator('Settings.appearance');
    expect(t('useMode', { mode: t('modes.light') })).toBe(
      'Usa la modalità chiara'
    );
    expect(t('useMode', { mode: t('modes.dark') })).toBe(
      'Usa la modalità scura'
    );
  });

  it('formats dates and elapsed durations in Italian', () => {
    const locale = getDateLocale('it');
    const start = new Date(2026, 9, 18, 12, 0);
    expect(format(start, 'PPP', { locale })).toBe('18 ottobre 2026');
    expect(
      formatDistance(new Date(2026, 9, 18, 12, 5), start, { locale })
    ).toBe('5 minuti');
  });

  it('renders presence and its relative time in Italian', () => {
    const now = new Date('2026-10-18T12:00:00Z').getTime();
    const t = translator('Presence');
    expect(presenceLabel('online', null, now, t)).toBe('Online adesso');
    expect(presenceLabel('offline', '2026-10-18T10:00:00Z', now, t)).toBe(
      'Offline, ultimo accesso 2 ore fa'
    );
    expect(t('hoursAgo', { count: 1 })).toBe('1 ora fa');
  });

  it.each([
    [0, 'senza rispondere'],
    [1, 'dopo 1 risposta'],
    [2, 'dopo 2 risposte'],
  ])(
    'renders a handoff after %i replies without exposing ICU syntax',
    (replyCount, phrase) => {
      const text = buildHandoffSummary(
        {
          replyCount: Number(replyCount),
          messages: [{ role: 'user', content: 'help {please}' }],
        },
        translator('Handoff')
      );
      expect(text).toBe(
        `🤖 L’agente AI ha passato la chat a una persona ${phrase}. Ultimo messaggio del cliente: “help {please}”`
      );
    }
  );

  // The import dialog only ever reads the base key, never its `_plural` twin,
  // and in Italian the whole sentence changes with the number.
  it.each([
    ['importBtn', 'Importa 1 contatto', 'Importa 3 contatti'],
    ['toastImported', '1 contatto importato', '3 contatti importati'],
    ['toastSkipped', '1 duplicato saltato', '3 duplicati saltati'],
    ['resultInvalidPhone', '1 telefono non valido', '3 telefoni non validi'],
  ])('counts contacts in the import dialog: %s', (key, one, three) => {
    const t = translator('Contacts.importModal');
    expect(t(key, { count: 1 })).toBe(one);
    expect(t(key, { count: 3 })).toBe(three);
  });

  it('localizes assignment notifications without changing stored content', () => {
    const original = {
      type: 'conversation_assigned' as const,
      title: 'New conversation assigned',
      body: 'Original English body',
    };
    const t = translator('Notifications');
    expect(
      notificationText(original, { actor: 'Anna', contact: 'Acme' }, t)
    ).toEqual({
      title: 'Nuova chat assegnata',
      body: 'Anna ti ha assegnato una chat con Acme',
    });
    expect(notificationText(original, {}, t).body).toBe(
      'Qualcuno ti ha assegnato una chat con un contatto'
    );
    expect(original.body).toBe('Original English body');
  });

  it('shows the example of an API key header with its angle brackets', () => {
    const t = createTranslator({ locale: 'it', messages });
    expect(
      t.markup('Settings.apiKeys.description', {
        apiCode: (chunks) => chunks,
        headerCode: (chunks) => chunks,
      })
    ).toContain('Authorization: Bearer <key>');
  });
});
