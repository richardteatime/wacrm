import type { SupabaseClient } from '@supabase/supabase-js';
import { describe, expect, it } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import {
  DEFAULT_SALES_SETTINGS,
  loadSalesSettings,
  MAX_CONTRACT_LENGTH,
  readSalesSettings,
} from './settings';
import { SETTINGS } from './testing/samples';

describe('loadSalesSettings', () => {
  it('starts from defaults, and reads the VAT as a number', async () => {
    const db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
    const load = () =>
      loadSalesSettings(db as unknown as SupabaseClient, 'acc');
    await expect(load()).resolves.toEqual(DEFAULT_SALES_SETTINGS);
    db.rawInsert('sales_settings', { account_id: 'acc', vat_rate: '22.00' });
    await expect(load()).resolves.toMatchObject({ vat_rate: 22 });
  });
});

describe('readSalesSettings', () => {
  const read = (over: object = {}) =>
    readSalesSettings({ ...SETTINGS, ...over });

  it('keeps what it knows', () => {
    const settings = read({ seller: { ...SETTINGS.seller, iban: 'IT60' } });
    expect(settings).toMatchObject({
      vat_rate: 22,
      offer_days: 7,
      withdrawal_days: 14,
      contract: SETTINGS.contract,
      clauses: SETTINGS.clauses,
    });
    expect(settings.seller).toMatchObject({
      name: 'Seller Ltd',
      court: '',
      privacy_url: '',
    });
    expect(settings.seller).not.toHaveProperty('iban');
  });

  it('has no clauses to approve without a contract', () => {
    expect(read({ contract: ' ' })).toMatchObject({
      contract: null,
      clauses: null,
    });
  });

  it.each([
    ['vatRate', { vat_rate: 101 }],
    ['vatRate', { vat_rate: NaN }],
    ['vatRate', { vat_rate: '22' }],
    ['offerDays', { offer_days: 0 }],
    ['withdrawalDays', { withdrawal_days: -1 }],
    // Left empty, which is not the same as none.
    ['withdrawalDays', { withdrawal_days: null }],
    ['paymentLink', { payment_url: 'pay.test' }],
    // Whoever signs clicks on it.
    ['privacyLink', { seller: { privacy_url: 'javascript:alert(1)' } }],
    ['unknownField', { contract: 'Between {{seler}} and {{buyer_name}}' }],
    ['contractTooLong', { contract: 'x'.repeat(MAX_CONTRACT_LENGTH + 1) }],
  ])('says that it is about the %s', (key, over) => {
    expect(() => read(over)).toThrow(expect.objectContaining({ key }));
  });
});
