import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ingestLead } from '@/lib/leads/ingest';
import type { NormalizedLead } from '@/lib/leads/intake';
import { FakeLeadDb } from '@/lib/leads/testing/fake-lead-db';

import { notifyLeadReceived } from './lead-received';

// T5F1 (S20): one in-app `lead_received` notification per owner/admin of
// the account, exactly once per new lead intake, observed through the
// database effects of `ingestLead` and `notifyLeadReceived`.

const ACCOUNT_ID = '6f1c2d4e-8a3b-4c5d-9e7f-0a1b2c3d4e5f';
const OTHER_ACCOUNT_ID = '0b1c2d3e-4f5a-4b6c-8d7e-9f0a1b2c3d4e';
const OWNER_ID = '7a2b3c4d-5e6f-4a1b-8c2d-3e4f5a6b7c8d';
const ADMIN_ID = '8b3c4d5e-6f7a-4b2c-9d3e-4f5a6b7c8d9e';
const AGENT_ID = '9c4d5e6f-7a8b-4c3d-8e4f-5a6b7c8d9e0f';
const VIEWER_ID = 'ad5e6f7a-8b9c-4d4e-9f5a-6b7c8d9e0f1a';
const FOREIGN_ADMIN_ID = 'be6f7a8b-9c0d-4e5f-8a6b-7c8d9e0f1a2b';
const PIPELINE_ID = '1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d';
const STAGE_NEW_ID = '2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e';

const h = vi.hoisted(() => ({ runAutomations: vi.fn(), sendPush: vi.fn() }));

vi.mock('@/lib/automations/engine', () => ({
  runAutomationsForTrigger: h.runAutomations,
  resumeAwaitingReply: h.runAutomations,
}));
vi.mock('@/lib/push/send', () => ({ sendPushToUsers: h.sendPush }));

let db: FakeLeadDb;

function client(): SupabaseClient {
  return db as unknown as SupabaseClient;
}

function seedProfiles() {
  db.tables.profiles.push(
    { user_id: OWNER_ID, account_id: ACCOUNT_ID, account_role: 'owner', full_name: 'Owner' },
    { user_id: ADMIN_ID, account_id: ACCOUNT_ID, account_role: 'admin', full_name: 'Admin' },
    { user_id: AGENT_ID, account_id: ACCOUNT_ID, account_role: 'agent', full_name: 'Agent' },
    { user_id: VIEWER_ID, account_id: ACCOUNT_ID, account_role: 'viewer', full_name: 'Viewer' },
    {
      user_id: FOREIGN_ADMIN_ID,
      account_id: OTHER_ACCOUNT_ID,
      account_role: 'admin',
      full_name: 'Foreign',
    }
  );
}

function lead(externalId: string, overrides: Partial<NormalizedLead> = {}): NormalizedLead {
  return {
    externalId,
    externalIdKind: 'meta_lead_id',
    attribution: { form_id: 'synthetic-form-ecommerce' },
    leadCreatedAt: '2026-07-10T08:15:42Z',
    answers: { full_name: 'Giulia Bianchi', phone_number: '+393331234567' },
    name: 'Giulia Bianchi',
    phone: '393331234567',
    phoneInvalid: false,
    email: 'giulia@example.test',
    rawPayload: { secret_marker: 'raw-payload-should-not-leak' },
    ...overrides,
  };
}

function loggedText(): string {
  const spies = [console.error, console.warn, console.log] as unknown as ReturnType<typeof vi.fn>[];
  return JSON.stringify(spies.flatMap((s) => s.mock.calls));
}

function leadNotifications() {
  return db.tables.notifications.filter((n) => n.type === 'lead_received');
}

beforeEach(() => {
  h.sendPush.mockReset().mockResolvedValue({ status: 'sent', attempted: 0, delivered: 0, removed: 0, failed: 0 });
  db = new FakeLeadDb({ accountId: ACCOUNT_ID, ownerId: OWNER_ID });
  seedProfiles();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('notifyLeadReceived', () => {
  const intake = {
    id: '',
    contact_id: null as string | null,
    segment: 'ecommerce',
    name: 'Giulia Bianchi',
  };

  function seedIntake(): typeof intake {
    const row = db.rawInsert('lead_intakes', {
      account_id: ACCOUNT_ID,
      external_id: 'seeded-1',
      segment: 'ecommerce',
      name: 'Giulia Bianchi',
    });
    const contact = db.rawInsert('contacts', { account_id: ACCOUNT_ID, phone: '+393331234567' });
    row.contact_id = contact.id;
    return { ...intake, id: String(row.id), contact_id: String(contact.id) };
  }

  it('creates one lead_received row per owner/admin of the account only', async () => {
    const row = seedIntake();
    await notifyLeadReceived(client(), ACCOUNT_ID, row);

    const rows = leadNotifications();
    expect(rows.map((n) => n.user_id).sort()).toEqual([ADMIN_ID, OWNER_ID].sort());
    for (const n of rows) {
      expect(n).toMatchObject({
        account_id: ACCOUNT_ID,
        type: 'lead_received',
        lead_intake_id: row.id,
        contact_id: row.contact_id,
        title: 'New lead received',
        body: 'Giulia Bianchi · ecommerce',
      });
      expect(n.conversation_id ?? null).toBeNull();
    }
    const recipients = rows.map((n) => n.user_id);
    expect(recipients).not.toContain(AGENT_ID);
    expect(recipients).not.toContain(VIEWER_ID);
    expect(recipients).not.toContain(FOREIGN_ADMIN_ID);
  });

  it('writes no second row on an exact retry and logs nothing', async () => {
    const row = seedIntake();
    await notifyLeadReceived(client(), ACCOUNT_ID, row);
    await notifyLeadReceived(client(), ACCOUNT_ID, row);
    expect(leadNotifications()).toHaveLength(2);
    expect(loggedText()).toBe('[]');
  });

  it('sends a generic push to the same owner/admin recipients after inserting alerts', async () => {
    db.rawInsert('lead_intakes', {
      id: 'lead-push-1',
      account_id: ACCOUNT_ID,
      external_id: 'lead-push-1',
    });
    await notifyLeadReceived(client(), ACCOUNT_ID, {
      id: 'lead-push-1',
      contact_id: 'contact-1',
      segment: 'ecommerce',
      name: 'Giulia Bianchi',
    });

    expect(h.sendPush).toHaveBeenCalledWith({
      accountId: ACCOUNT_ID,
      userIds: [OWNER_ID, ADMIN_ID],
      kind: 'lead_received',
    });
  });

  it('never throws on an insert failure and logs only a category', async () => {
    const row = seedIntake();
    db.failInserts.notifications = 1;
    await expect(notifyLeadReceived(client(), ACCOUNT_ID, row)).resolves.toBeUndefined();
    expect(leadNotifications()).toHaveLength(0);
    const logged = loggedText();
    expect(logged).toContain('lead_received_notification_failed');
    expect(logged).not.toContain('Giulia');
    expect(logged).not.toContain('simulated outage');
  });

  it('never throws when the database client itself throws', async () => {
    const row = seedIntake();
    const broken = {
      from() {
        throw new Error('unexpected table profiles');
      },
    } as unknown as SupabaseClient;
    await expect(notifyLeadReceived(broken, ACCOUNT_ID, row)).resolves.toBeUndefined();
    expect(loggedText()).not.toContain('unexpected table');
  });

  it('uses only the segment when the lead has no name', async () => {
    const row = { ...seedIntake(), name: null };
    await notifyLeadReceived(client(), ACCOUNT_ID, row);
    expect(leadNotifications()[0].body).toBe('ecommerce');
  });
});

describe('ingestLead → lead_received notifications', () => {
  it('notifies owner+admin once for a new intake with its contact', async () => {
    const result = await ingestLead(client(), ACCOUNT_ID, lead('2001'));
    expect(result.duplicate).toBe(false);
    const rows = leadNotifications();
    expect(rows.map((n) => n.user_id).sort()).toEqual([ADMIN_ID, OWNER_ID].sort());
    for (const n of rows) {
      expect(n).toMatchObject({
        lead_intake_id: result.intakeId,
        contact_id: result.contactId,
        body: 'Giulia Bianchi · ecommerce',
      });
    }
    expect(loggedText()).not.toContain('raw-payload-should-not-leak');
  });

  it('adds nothing on a duplicate (exact retry)', async () => {
    await ingestLead(client(), ACCOUNT_ID, lead('2002'));
    const attempts = db.insertAttempts.filter((t) => t === 'notifications').length;
    const again = await ingestLead(client(), ACCOUNT_ID, lead('2002'));
    expect(again.duplicate).toBe(true);
    expect(leadNotifications()).toHaveLength(2);
    expect(db.insertAttempts.filter((t) => t === 'notifications').length).toBe(attempts);
  });

  it('notifies only once when two identical leads race', async () => {
    const [a, b] = await Promise.all([
      ingestLead(client(), ACCOUNT_ID, lead('2003')),
      ingestLead(client(), ACCOUNT_ID, lead('2003')),
    ]);
    expect([a.duplicate, b.duplicate].sort()).toEqual([false, true]);
    expect(db.tables.lead_intakes).toHaveLength(1);
    expect(leadNotifications()).toHaveLength(2);
  });

  it('records the intake even when the notification write fails', async () => {
    db.failInserts.notifications = 1;
    const result = await ingestLead(client(), ACCOUNT_ID, lead('2004'));
    expect(result.duplicate).toBe(false);
    expect(db.tables.lead_intakes).toHaveLength(1);
    expect(leadNotifications()).toHaveLength(0);
  });

  it('notifies before a later deal failure, and the repairing retry adds nothing', async () => {
    db.tables.pipelines.push({ id: PIPELINE_ID, account_id: ACCOUNT_ID, name: 'Lead test' });
    db.tables.pipeline_stages.push({
      id: STAGE_NEW_ID,
      pipeline_id: PIPELINE_ID,
      name: 'Nuovo',
      position: 0,
    });
    const pipeline = { pipelineId: PIPELINE_ID, stageId: STAGE_NEW_ID };
    db.failInserts.deals = 1;
    await expect(ingestLead(client(), ACCOUNT_ID, lead('2005'), pipeline)).rejects.toThrow();
    expect(leadNotifications()).toHaveLength(2);

    const retry = await ingestLead(client(), ACCOUNT_ID, lead('2005'), pipeline);
    expect(retry.duplicate).toBe(true);
    expect(db.tables.deals).toHaveLength(1);
    expect(leadNotifications()).toHaveLength(2);
  });

  it('notifies for an email-only lead without a contact', async () => {
    await ingestLead(
      client(),
      ACCOUNT_ID,
      lead('2006', { phone: null, answers: { email: 'x@example.test' } })
    );
    const rows = leadNotifications();
    expect(rows).toHaveLength(2);
    for (const n of rows) expect(n.contact_id ?? null).toBeNull();
  });

  it('backfill mode suppresses the segment automation but still notifies', async () => {
    await ingestLead(client(), ACCOUNT_ID, lead('2007'), null, {
      dispatchSegmentAutomations: false,
    });
    expect(h.runAutomations).not.toHaveBeenCalled();
    expect(leadNotifications()).toHaveLength(2);
  });

  it('live mode dispatches the segment automation and notifies', async () => {
    await ingestLead(client(), ACCOUNT_ID, lead('2008'));
    expect(h.runAutomations).toHaveBeenCalledTimes(1);
    expect(leadNotifications()).toHaveLength(2);
  });
});

describe('migration 076_lead_received_notifications', () => {
  function migrationCode(): string {
    const sql = readFileSync(
      join(process.cwd(), 'supabase/migrations/076_lead_received_notifications.sql'),
      'utf8'
    );
    return sql.replace(/--.*$/gm, '');
  }

  it('allows both notification types', () => {
    const code = migrationCode();
    expect(code).toMatch(/CHECK\s*\(\s*type\s+IN\s*\(\s*'conversation_assigned'\s*,\s*'lead_received'\s*\)\s*\)/i);
  });

  it('adds a cascading nullable lead_intake_id and the idempotency key', () => {
    const code = migrationCode();
    expect(code).toMatch(
      /ADD COLUMN IF NOT EXISTS lead_intake_id\s+UUID\s+REFERENCES\s+(public\.)?lead_intakes\s*\(\s*id\s*\)\s+ON DELETE CASCADE/i
    );
    expect(code).not.toMatch(/lead_intake_id\s+UUID\s+NOT NULL/i);
    expect(code).toMatch(/UNIQUE\s*\(\s*user_id\s*,\s*lead_intake_id\s*\)/i);
  });

  it('keeps RLS/grants and leaves push subscriptions to 077', () => {
    const code = migrationCode();
    expect(code).not.toMatch(/push_subscriptions/i);
    expect(code).not.toMatch(/DISABLE ROW LEVEL SECURITY/i);
    expect(code).not.toMatch(/GRANT\s+(INSERT|ALL|UPDATE\s+ON)/i);
    expect(code).not.toMatch(/DROP POLICY/i);
  });
});
