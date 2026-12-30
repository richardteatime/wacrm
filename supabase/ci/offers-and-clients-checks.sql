-- Who can touch offers and clients, and what is left of them when something
-- they hang off is deleted (migration 088), run by
-- `.github/workflows/migrations.yml` against the freshly migrated database.
BEGIN;

INSERT INTO auth.users (id, email) VALUES
  ('a0000000-0000-4000-8000-000000000001', 'owner-a@ci.test'),
  ('b0000000-0000-4000-8000-000000000002', 'owner-b@ci.test');

DO $$
DECLARE
  v_owner UUID := 'a0000000-0000-4000-8000-000000000001';
  v_a     UUID;
BEGIN
  SELECT account_id INTO v_a FROM profiles WHERE user_id = v_owner;
  PERFORM set_config('ci.account_a', v_a::text, true);
  PERFORM set_config('ci.account_b', account_id::text, true)
  FROM profiles WHERE user_id = 'b0000000-0000-4000-8000-000000000002';

  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES ('c0000000-0000-4000-8000-000000000001', v_owner, v_a, '15550000001');
  INSERT INTO packages (account_id, content, price_cents) VALUES (v_a, '{"name": "Shop"}', 150000);
  INSERT INTO sales_settings (account_id, contract) VALUES (v_a, 'We build a shop.');
  INSERT INTO offers (id, account_id, contact_id, number, token, package, currency, price_cents,
                      vat_rate, valid_until, buyer)
  SELECT id, v_a, 'c0000000-0000-4000-8000-000000000001', number, number, '{"name": "Shop"}',
         'EUR', 150000, 22, current_date, '{"name": "Ada"}'
  FROM (VALUES ('0ff00000-0000-4000-8000-000000000001'::uuid, '2026-001'),
               ('0ff00000-0000-4000-8000-000000000002'::uuid, '2026-002')) AS o(id, number);

  INSERT INTO pipelines (id, user_id, account_id, name)
  VALUES ('d0000000-0000-4000-8000-000000000001', v_owner, v_a, 'Sales');
  INSERT INTO pipeline_stages (id, pipeline_id, name, position)
  VALUES ('e0000000-0000-4000-8000-000000000001', 'd0000000-0000-4000-8000-000000000001', 'New', 0),
         ('e0000000-0000-4000-8000-000000000002', 'd0000000-0000-4000-8000-000000000001', 'Won', 1);
  INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title)
  VALUES (v_owner, v_a, 'd0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001',
          'c0000000-0000-4000-8000-000000000001', 'Ada');
END;
$$;

-- What `start_client` is told: when the offer was last changed.
CREATE FUNCTION pg_temp.changed(p_offer uuid) RETURNS timestamptz LANGUAGE sql AS
$$ SELECT updated_at FROM offers WHERE id = p_offer $$;

-- Signed once, and for good.
DO $$
DECLARE
  v_offer UUID := '0ff00000-0000-4000-8000-000000000001';
BEGIN
  BEGIN
    UPDATE offers SET signed_at = now() WHERE id = v_offer;
    RAISE EXCEPTION 'an offer was signed by nobody';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE offers SET signed_at = now(), signature = '{"name": "Ada"}' WHERE id = v_offer;
  BEGIN
    UPDATE offers SET price_cents = 1 WHERE id = v_offer;
    RAISE EXCEPTION 'the price of a signed offer changed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE offers SET signed_at = NULL, signature = NULL WHERE id = v_offer;
    RAISE EXCEPTION 'a signature was taken back';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM offers WHERE id = v_offer;
    RAISE EXCEPTION 'a signed offer was deleted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE offers SET payment_url = 'https://pay.test', updated_at = now() WHERE id = v_offer;
  BEGIN
    DELETE FROM contacts WHERE id = 'c0000000-0000-4000-8000-000000000001';
    RAISE EXCEPTION 'whoever signed was deleted, and nobody can find the offer any more';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

-- The agent leaves alone whoever has an offer, from their first message.
DO $$
DECLARE
  v_owner   UUID := 'a0000000-0000-4000-8000-000000000001';
  v_contact UUID := 'c0000000-0000-4000-8000-000000000001';
  v_a       UUID := current_setting('ci.account_a')::uuid;
  v_off     BOOLEAN;
BEGIN
  INSERT INTO conversations (user_id, account_id, contact_id) VALUES (v_owner, v_a, v_contact)
  RETURNING ai_autoreply_disabled INTO v_off;
  IF v_off THEN
    RAISE EXCEPTION 'a draft keeps the agent out of the chat';
  END IF;
  DELETE FROM conversations WHERE contact_id = v_contact;
  UPDATE offers SET sent_at = now() WHERE number = '2026-002';
  INSERT INTO conversations (user_id, account_id, contact_id) VALUES (v_owner, v_a, v_contact)
  RETURNING ai_autoreply_disabled INTO v_off;
  IF NOT v_off THEN
    RAISE EXCEPTION 'the agent answers somebody who has an offer';
  END IF;
END;
$$;

-- And whoever was won without an offer, now and when they come back.
DO $$
DECLARE
  v_owner   UUID := 'a0000000-0000-4000-8000-000000000001';
  v_contact UUID := 'c0000000-0000-4000-8000-000000000009';
  v_a       UUID := current_setting('ci.account_a')::uuid;
  v_off     BOOLEAN;
BEGIN
  INSERT INTO contacts (id, user_id, account_id, phone) VALUES (v_contact, v_owner, v_a, '15550000009');
  INSERT INTO deals (user_id, account_id, pipeline_id, stage_id, contact_id, title)
  VALUES (v_owner, v_a, 'd0000000-0000-4000-8000-000000000001', 'e0000000-0000-4000-8000-000000000001',
          v_contact, 'Bea');
  INSERT INTO conversations (user_id, account_id, contact_id) VALUES (v_owner, v_a, v_contact)
  RETURNING ai_autoreply_disabled INTO v_off;
  IF v_off THEN
    RAISE EXCEPTION 'an open deal keeps the agent out of the chat';
  END IF;
  UPDATE deals SET status = 'won' WHERE contact_id = v_contact;
  IF NOT (SELECT ai_autoreply_disabled FROM conversations WHERE contact_id = v_contact) THEN
    RAISE EXCEPTION 'the agent answers somebody who has bought';
  END IF;
  -- Somebody gave the chat back to it: that lasts, whatever else changes.
  UPDATE conversations SET ai_autoreply_disabled = false WHERE contact_id = v_contact;
  UPDATE deals SET status = 'won', value = 10 WHERE contact_id = v_contact;
  IF (SELECT ai_autoreply_disabled FROM conversations WHERE contact_id = v_contact) THEN
    RAISE EXCEPTION 'the agent was sent away again from a chat it was given back';
  END IF;
  DELETE FROM conversations WHERE contact_id = v_contact;
  INSERT INTO conversations (user_id, account_id, contact_id) VALUES (v_owner, v_a, v_contact)
  RETURNING ai_autoreply_disabled INTO v_off;
  IF NOT v_off THEN
    RAISE EXCEPTION 'the agent answers a client who writes for the first time';
  END IF;
  DELETE FROM contacts WHERE id = v_contact;
END;
$$;

-- One client for each offer, of the account that made it.
DO $$
DECLARE
  v_a        UUID := current_setting('ci.account_a')::uuid;
  v_offer    UUID := '0ff00000-0000-4000-8000-000000000001';
  v_payments JSONB := '[{"number": 1, "amount_cents": 75000, "due_on": "2026-01-02", "paid_on": "2026-01-02"},
                        {"number": 2, "amount_cents": 75000, "due_on": "2026-02-01", "paid_on": null}]';
  v_client   UUID;
BEGIN
  IF start_client(current_setting('ci.account_b')::uuid, v_offer, '2026-01-02', v_payments,
                  pg_temp.changed(v_offer)) IS NOT NULL THEN
    RAISE EXCEPTION 'another account took the client';
  END IF;
  IF start_client(v_a, v_offer, '2026-01-02', v_payments, now() - interval '1 hour') IS NOT NULL THEN
    RAISE EXCEPTION 'the instalments of an offer that has changed were taken';
  END IF;
  v_client := start_client(v_a, v_offer, '2026-01-02', v_payments, pg_temp.changed(v_offer));
  IF start_client(v_a, v_offer, '2026-01-03', v_payments, pg_temp.changed(v_offer)) IS DISTINCT FROM v_client THEN
    RAISE EXCEPTION 'the same offer made two clients';
  END IF;
  IF (SELECT count(*) FROM clients WHERE name = 'Ada' AND started_on = '2026-01-02') <> 1
     OR (SELECT string_agg(number || ':' || amount_cents || ':' || COALESCE(paid_on::text, 'due'), ' ' ORDER BY number)
         FROM client_payments WHERE client_id = v_client) <> '1:75000:2026-01-02 2:75000:due' THEN
    RAISE EXCEPTION 'the client is not as paid';
  END IF;
  IF (SELECT string_agg(title || ':' || value || ':' || status, ' ') FROM deals
      WHERE id = (SELECT deal_id FROM clients WHERE id = v_client))
     IS DISTINCT FROM 'Ada:1500.00:won' THEN
    RAISE EXCEPTION 'their open deal was not won';
  END IF;
  INSERT INTO client_calls (client_id, account_id, number, notes) VALUES (v_client, v_a, 1, 'x');
  BEGIN
    UPDATE client_calls SET status = 'held';
    RAISE EXCEPTION 'a call was held on no day';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    DELETE FROM offers WHERE id = v_offer;
    RAISE EXCEPTION 'the offer of a client was deleted';
  EXCEPTION WHEN check_violation OR foreign_key_violation THEN NULL;
  END;
END;
$$;

-- The client withdraws from what they signed: once, for good, and with
-- nothing left to wait for.
DO $$
DECLARE
  v_offer UUID := '0ff00000-0000-4000-8000-000000000001';
BEGIN
  BEGIN
    UPDATE offers SET cancelled_at = now(), cancellation = '{}' WHERE number = '2026-002';
    RAISE EXCEPTION 'somebody withdrew from what they never signed';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    UPDATE offers SET cancelled_at = now() WHERE id = v_offer;
    RAISE EXCEPTION 'somebody withdrew without a word';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE offers SET cancelled_at = now(), cancellation = '{"statement": "I withdraw"}' WHERE id = v_offer;
  IF (SELECT status FROM clients WHERE offer_id = v_offer) <> 'cancelled' THEN
    RAISE EXCEPTION 'whoever withdrew is still an active client';
  END IF;
  IF (SELECT status FROM deals WHERE id = (SELECT deal_id FROM clients WHERE offer_id = v_offer)) <> 'lost' THEN
    RAISE EXCEPTION 'the deal of whoever withdrew is still won';
  END IF;
  UPDATE offers SET receipt_sent_at = now() WHERE id = v_offer;
  BEGIN
    UPDATE offers SET cancelled_at = NULL, cancellation = NULL, receipt_sent_at = NULL WHERE id = v_offer;
    RAISE EXCEPTION 'a withdrawal was taken back';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$$;

-- With no open deal left, the next one is made where the pipeline ends. One
-- won by hand is the same sale. A client who had not paid after all leaves
-- the offer as it was.
DO $$
DECLARE
  v_a      UUID := current_setting('ci.account_a')::uuid;
  v_offer  UUID := '0ff00000-0000-4000-8000-000000000002';
  v_client UUID;
BEGIN
  UPDATE offers SET withdrawn_at = now() WHERE id = v_offer;
  IF start_client(v_a, v_offer, '2026-01-02', '[]', pg_temp.changed(v_offer)) IS NOT NULL THEN
    RAISE EXCEPTION 'an offer we had taken back made a client';
  END IF;
  UPDATE offers SET withdrawn_at = NULL WHERE id = v_offer;
  v_client := start_client(v_a, v_offer, '2026-01-02', '[]', pg_temp.changed(v_offer));
  IF (SELECT d.title || ':' || s.name || ':' || d.status
      FROM clients c JOIN deals d ON d.id = c.deal_id JOIN pipeline_stages s ON s.id = d.stage_id
      WHERE c.id = v_client) IS DISTINCT FROM 'Ada · Shop:Won:won' THEN
    RAISE EXCEPTION 'the client has no deal of their own';
  END IF;
  DELETE FROM clients WHERE id = v_client;
  v_client := start_client(v_a, v_offer, '2026-01-02', '[]', pg_temp.changed(v_offer));
  IF (SELECT count(*) FROM deals WHERE contact_id = 'c0000000-0000-4000-8000-000000000001' AND status = 'won') <> 1
     OR (SELECT deal_id FROM clients WHERE id = v_client) IS NULL THEN
    RAISE EXCEPTION 'the same sale was won twice';
  END IF;
  DELETE FROM clients WHERE id = v_client;
  IF NOT EXISTS (SELECT 1 FROM offers WHERE number = '2026-002' AND signed_at IS NULL) THEN
    RAISE EXCEPTION 'the offer went with the client';
  END IF;
END;
$$;

-- Whoever withdrew stays until they have the receipt, also when we had taken
-- the offer back.
DO $$
DECLARE
  v_contact UUID := 'c0000000-0000-4000-8000-000000000008';
  v_a       UUID := current_setting('ci.account_a')::uuid;
BEGIN
  INSERT INTO contacts (id, user_id, account_id, phone)
  VALUES (v_contact, 'a0000000-0000-4000-8000-000000000001', v_a, '15550000008');
  INSERT INTO offers (account_id, contact_id, number, token, package, currency, price_cents, vat_rate, valid_until,
                      buyer, signed_at, signature, withdrawn_at, cancelled_at, cancellation)
  VALUES (v_a, v_contact, '2026-003', '2026-003', '{"name": "Shop"}', 'EUR', 150000, 22, current_date,
          '{"name": "Eve"}', now(), '{"name": "Eve"}', now(), now(), '{"statement": "I withdraw"}');
  BEGIN
    DELETE FROM contacts WHERE id = v_contact;
    RAISE EXCEPTION 'whoever is owed a receipt was deleted';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE offers SET receipt_sent_at = now() WHERE contact_id = v_contact;
  DELETE FROM contacts WHERE id = v_contact;
END;
$$;

-- Members read, and no more; the others see nothing.
CREATE FUNCTION pg_temp.expect_rows(p_case text, p_wanted integer) RETURNS void LANGUAGE plpgsql AS $$
DECLARE
  v_table text;
  v_found integer;
BEGIN
  FOREACH v_table IN ARRAY ARRAY['packages', 'sales_settings', 'offers', 'clients', 'client_payments', 'client_calls'] LOOP
    EXECUTE format('SELECT LEAST(count(*), 1) FROM %I', v_table) INTO v_found;
    IF v_found <> p_wanted THEN
      RAISE EXCEPTION '%: % rows of %', p_case, v_found, v_table;
    END IF;
    BEGIN
      EXECUTE format('DELETE FROM %I', v_table);
      RAISE EXCEPTION '%: % can be written', p_case, v_table;
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
END;
$$;
GRANT EXECUTE ON FUNCTION pg_temp.expect_rows(text, integer) TO authenticated;

SELECT set_config('request.jwt.claims', '{"sub":"a0000000-0000-4000-8000-000000000001","role":"authenticated"}', true);
SET LOCAL ROLE authenticated;
SELECT pg_temp.expect_rows('a member', 1);
SELECT set_config('request.jwt.claims', '{"sub":"b0000000-0000-4000-8000-000000000002","role":"authenticated"}', true);
SELECT pg_temp.expect_rows('another account', 0);
DO $$
BEGIN
  PERFORM start_client(gen_random_uuid(), gen_random_uuid(), current_date, '[]', now());
  RAISE EXCEPTION 'a member can make a client by hand';
EXCEPTION WHEN insufficient_privilege THEN NULL;
END;
$$;
RESET ROLE;

-- The contact goes, and with them what they never signed.
DO $$
BEGIN
  DELETE FROM contacts WHERE id = 'c0000000-0000-4000-8000-000000000001';
  IF (SELECT string_agg(number || COALESCE(contact_id::text, ''), ' ' ORDER BY number) FROM offers) <> '2026-001 2026-003' THEN
    RAISE EXCEPTION 'wrong offers left after deleting the contact';
  END IF;
  IF (SELECT count(*) FROM clients WHERE contact_id IS NULL) <> 1 THEN
    RAISE EXCEPTION 'the client went with the contact';
  END IF;

  -- The account goes, and everything with it.
  DELETE FROM accounts WHERE id = current_setting('ci.account_a')::uuid;
  IF EXISTS (SELECT 1 FROM offers) OR EXISTS (SELECT 1 FROM clients) OR EXISTS (SELECT 1 FROM client_payments) THEN
    RAISE EXCEPTION 'something is left of a deleted account';
  END IF;
  RAISE NOTICE 'offer and client checks passed';
END;
$$;

ROLLBACK;
