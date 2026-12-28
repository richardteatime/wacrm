import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';
import { stopLeadAgent } from './takeover';

let db: FakeLeadDb;
const stop = () =>
  stopLeadAgent(db as unknown as SupabaseClient, {
    accountId: 'acc',
    conversationId: 'conv',
  });
const paused = () => db.tables.conversations[0].ai_autoreply_disabled;

beforeEach(() => {
  db = new FakeLeadDb({ accountId: 'acc', ownerId: 'owner' });
  db.rawInsert('conversations', {
    id: 'conv',
    account_id: 'acc',
    ai_autoreply_disabled: false,
  });
  db.rawInsert('ai_configs', {
    account_id: 'acc',
    is_active: true,
    auto_reply_enabled: true,
    auto_reply_mode: 'qualify',
  });
});

describe('stopLeadAgent', () => {
  it('pauses the lead agent once a person has written', async () => {
    await stop();
    expect(paused()).toBe(true);
  });

  it.each([
    [
      'in answer mode',
      () => (db.tables.ai_configs[0].auto_reply_mode = 'answer'),
    ],
    ['without an AI', () => (db.tables.ai_configs = [])],
    ['while the AI is off', () => (db.tables.ai_configs[0].is_active = false)],
    [
      'while auto-reply is off',
      () => (db.tables.ai_configs[0].auto_reply_enabled = false),
    ],
    [
      'on another account',
      () => (db.tables.conversations[0].account_id = 'other'),
    ],
  ])('changes nothing %s', async (_name, arrange) => {
    arrange();
    await stop();
    expect(paused()).toBe(false);
  });

  it('never fails a message that already left', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(db, 'from').mockImplementation(() => {
      throw new Error('db');
    });
    await expect(stop()).resolves.toBeUndefined();
    log.mockRestore();
  });
});
