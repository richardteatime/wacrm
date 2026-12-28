import { beforeEach, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

import {
  assertWithinHours,
  canWriteFreely,
  DEFAULT_SENDING_RULES,
  isWithinHours,
  loadSendingRules,
  nextDayOpening,
  nextOpening,
  NotYetError,
} from './sending-rules';

const ROME = { timeZone: 'Europe/Rome', from: '08:30', to: '21:00' };
/** In winter Rome is one hour ahead of UTC, in summer two. */
const at = (iso: string) => new Date(iso);

let db: FakeLeadDb;
const client = () => db as unknown as SupabaseClient;

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
});

describe('the hours', () => {
  it.each([
    ['2026-12-28T07:29:59Z', false], // 08:29 in Rome
    ['2026-12-28T07:30:00Z', true],
    ['2026-12-28T19:59:00Z', true],
    ['2026-12-28T20:00:00Z', false], // 21:00
    ['2026-07-01T06:30:00Z', true], // 08:30 in summer
    ['2026-07-01T06:29:00Z', false],
  ])('at %s: %s', (now, open) => {
    expect(isWithinHours(ROME, at(now))).toBe(open);
  });

  it('may cross midnight, or last all day', () => {
    const night = { ...ROME, from: '20:00', to: '02:00' };
    expect(isWithinHours(night, at('2026-12-28T23:00:00Z'))).toBe(true);
    expect(isWithinHours(night, at('2026-12-28T11:00:00Z'))).toBe(false);
    const always = { ...ROME, from: '09:00', to: '09:00' };
    expect(isWithinHours(always, at('2026-12-28T02:00:00Z'))).toBe(true);
  });

  it('open now, or at the next opening', () => {
    const open = at('2026-12-28T12:34:56Z');
    expect(nextOpening(ROME, open)).toBe(open);
    // In the evening: tomorrow. Before dawn: today.
    expect(nextOpening(ROME, at('2026-12-28T22:10:30Z'))).toEqual(
      at('2026-12-29T07:30:00Z')
    );
    expect(nextOpening(ROME, at('2026-12-28T03:00:00Z'))).toEqual(
      at('2026-12-28T07:30:00Z')
    );
  });

  it('keep the local time across a change of clocks', () => {
    // Forward in the night of 28 March 2027, back on 31 October 2027.
    expect(nextOpening(ROME, at('2027-03-27T21:00:00Z'))).toEqual(
      at('2027-03-28T06:30:00Z')
    );
    expect(nextOpening(ROME, at('2027-10-30T20:00:00Z'))).toEqual(
      at('2027-10-31T07:30:00Z')
    );
  });

  it('that open in the hour the clocks skip still open', () => {
    const early = { ...ROME, from: '02:30', to: '21:00' };
    const opens = nextOpening(early, at('2027-03-27T21:00:00Z'));
    expect(isWithinHours(early, opens)).toBe(true);
    expect(opens.getTime()).toBeLessThanOrEqual(
      at('2027-03-28T02:00:00Z').getTime()
    );
  });

  it('of tomorrow, even while today is still open', () => {
    expect(nextDayOpening(ROME, at('2026-12-28T12:00:00Z'))).toEqual(
      at('2026-12-29T07:30:00Z')
    );
    // 00:30 in Rome is already the 29th.
    expect(nextDayOpening(ROME, at('2026-12-28T23:30:00Z'))).toEqual(
      at('2026-12-30T07:30:00Z')
    );
  });

  it('refuse with the time to come back', async () => {
    const night = at('2026-12-28T22:00:00Z');
    const refusal = await assertWithinHours(client(), 'acc', night).catch(
      (err) => err
    );
    expect(refusal).toBeInstanceOf(NotYetError);
    expect(refusal.until).toEqual(at('2026-12-29T07:30:00Z'));
    await expect(
      assertWithinHours(client(), 'acc', at('2026-12-28T12:00:00Z'))
    ).resolves.toBeUndefined();
  });
});

describe('canWriteFreely', () => {
  it('for a day after they wrote, less what a retry may take', () => {
    const now = at('2026-12-28T12:00:00Z');
    expect(canWriteFreely('2026-12-27T12:31:00Z', now)).toBe(true);
    expect(canWriteFreely('2026-12-27T12:30:00Z', now)).toBe(false);
    expect(canWriteFreely(null, now)).toBe(false);
  });
});

describe('loadSendingRules', () => {
  it('reads what Postgres returns', async () => {
    Object.assign(db.tables.accounts[0], {
      time_zone: 'Europe/London',
      send_from: '09:00:00',
      send_to: '18:30:00',
      daily_template_cap: 40,
      opt_out_reply: ' Ciao ',
    });
    expect(await loadSendingRules(client(), 'acc')).toEqual({
      timeZone: 'Europe/London',
      from: '09:00',
      to: '18:30',
      dailyTemplateCap: 40,
      optOutReply: 'Ciao',
    });
  });

  it('falls back on a time zone nobody knows', async () => {
    db.tables.accounts[0].time_zone = 'Europe/Pavia';
    expect((await loadSendingRules(client(), 'acc')).timeZone).toBe(
      DEFAULT_SENDING_RULES.timeZone
    );
  });
});
