-- ============================================================
-- 088 — OFFERS AND CLIENTS
-- ============================================================
-- What comes after the sales call. An offer is a page of ours that the
-- contact reads and signs; whoever pays it becomes a client, with something
-- to deliver by a date, calls and instalments.
--
-- What is sold, who sells it and the contract are data of the account,
-- typed in Settings. Everything here is written by the server only.

-- ------------------------------------------------------------
-- What the account sells
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS packages (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id  uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- What it is made of: see `PackageContent` in src/lib/sales/packages.ts.
  content     jsonb NOT NULL,
  -- Without VAT.
  price_cents integer NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  position    integer NOT NULL DEFAULT 0,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT packages_content_shape CHECK (jsonb_typeof(content) = 'object'),
  CONSTRAINT packages_price_check CHECK (price_cents >= 0)
);

CREATE INDEX IF NOT EXISTS idx_packages_account
  ON packages (account_id, position);

CREATE TABLE IF NOT EXISTS sales_settings (
  account_id  uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  -- Who sells, as the contract names them: see `Seller` in settings.ts.
  seller      jsonb NOT NULL DEFAULT '{}'::jsonb,
  vat_rate    numeric(5,2) NOT NULL DEFAULT 0,
  -- How many days an offer stays open.
  offer_days  integer NOT NULL DEFAULT 7,
  -- Within how many days whoever signs as a private person may withdraw from
  -- the contract, on the page they signed it on. 0 for never.
  withdrawal_days integer NOT NULL DEFAULT 14,
  -- Where people pay once they have signed.
  payment_url text,
  -- The contract, with {{placeholders}}. Without one, the offer alone is
  -- accepted.
  contract    text,
  -- The clauses that have to be approved one by one, with a second signature.
  clauses     text,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT sales_settings_seller_shape CHECK (jsonb_typeof(seller) = 'object'),
  CONSTRAINT sales_settings_vat_check CHECK (vat_rate BETWEEN 0 AND 100),
  CONSTRAINT sales_settings_days_check CHECK (offer_days BETWEEN 1 AND 365),
  CONSTRAINT sales_settings_withdrawal_check CHECK (withdrawal_days BETWEEN 0 AND 365)
);

-- ------------------------------------------------------------
-- Offers
-- ------------------------------------------------------------

-- For the links to a contact of the same account. 090 makes it too.
CREATE UNIQUE INDEX IF NOT EXISTS idx_contacts_id_account
  ON contacts (id, account_id);

CREATE TABLE IF NOT EXISTS offers (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id   uuid,
  created_by   uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  -- Such as 2026-014.
  number       text NOT NULL,
  -- The link: whoever has it can read the offer, and sign it.
  token        text NOT NULL,
  -- The package as it was then, whatever happens to it later.
  package      jsonb NOT NULL,
  currency     text NOT NULL,
  -- Without VAT.
  price_cents  integer NOT NULL,
  vat_rate     numeric(5,2) NOT NULL,
  installments integer NOT NULL DEFAULT 1,
  -- A few words of our own, above the offer.
  message      text,
  payment_url  text,
  -- The last day, on the account's calendar.
  valid_until  date NOT NULL,
  -- Who buys, as the contract names them: see `Buyer` in offers.ts.
  buyer        jsonb NOT NULL,
  sent_at      timestamptz,
  viewed_at    timestamptz,
  declined_at  timestamptz,
  -- When we took it back.
  withdrawn_at timestamptz,
  signed_at    timestamptz,
  -- Who signed, from where, and the text they signed: see `Signature`.
  signature    jsonb,
  -- When the client withdrew from what they had signed, and what they told
  -- us: see `Cancellation`. They are owed a receipt of it.
  cancelled_at    timestamptz,
  cancellation    jsonb,
  receipt_sent_at timestamptz,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offers_contact_id_fkey
    FOREIGN KEY (contact_id, account_id)
    REFERENCES contacts(id, account_id) ON DELETE SET NULL (contact_id),
  CONSTRAINT offers_number_key UNIQUE (account_id, number),
  CONSTRAINT offers_token_key UNIQUE (token),
  CONSTRAINT offers_price_check CHECK (price_cents >= 0),
  CONSTRAINT offers_vat_check CHECK (vat_rate BETWEEN 0 AND 100),
  CONSTRAINT offers_installments_check CHECK (installments BETWEEN 1 AND 12),
  CONSTRAINT offers_signature_check CHECK ((signed_at IS NULL) = (signature IS NULL)),
  CONSTRAINT offers_cancellation_check CHECK (
    (cancelled_at IS NULL) = (cancellation IS NULL)
    AND (cancelled_at IS NULL OR signed_at IS NOT NULL)
    AND (receipt_sent_at IS NULL OR cancelled_at IS NOT NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_offers_account
  ON offers (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_offers_contact
  ON offers (contact_id, created_at DESC);

-- What was signed stays as it was signed. The client can withdraw from it,
-- once, and that stays as well.
CREATE OR REPLACE FUNCTION public.keep_signed_offer()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_free text[] := ARRAY['contact_id', 'created_by', 'payment_url', 'withdrawn_at', 'updated_at',
                         'receipt_sent_at'];
BEGIN
  IF OLD.cancelled_at IS NULL THEN
    v_free := v_free || ARRAY['cancelled_at', 'cancellation'];
  END IF;
  IF TG_OP = 'DELETE' THEN
    -- A signed one goes only together with the whole account.
    IF OLD.signed_at IS NULL OR NOT EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) THEN
      RETURN OLD;
    END IF;
  ELSIF OLD.signed_at IS NULL OR to_jsonb(NEW) - v_free = to_jsonb(OLD) - v_free THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'offer % is signed', OLD.number USING ERRCODE = 'check_violation';
END;
$$;

REVOKE ALL ON FUNCTION public.keep_signed_offer() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_signed_offer ON offers;
CREATE TRIGGER keep_signed_offer
  BEFORE UPDATE OR DELETE ON offers
  FOR EACH ROW EXECUTE FUNCTION public.keep_signed_offer();

-- Of a contact who is deleted, only what they signed is left: on the page of
-- the client. So whoever has signed is there to stay until they have paid, or
-- until the offer is taken back. Whoever withdrew from the contract, until
-- they have the receipt we owe them.
CREATE OR REPLACE FUNCTION public.drop_unsigned_offers()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM offers o
    WHERE o.contact_id = OLD.id AND o.signed_at IS NOT NULL
      AND CASE WHEN o.cancelled_at IS NULL THEN o.withdrawn_at IS NULL ELSE o.receipt_sent_at IS NULL END
      AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.offer_id = o.id)
  ) AND EXISTS (SELECT 1 FROM accounts WHERE id = OLD.account_id) THEN
    RAISE EXCEPTION 'contact % has signed an offer', OLD.id USING ERRCODE = 'check_violation';
  END IF;
  DELETE FROM offers o
  WHERE o.contact_id = OLD.id AND o.signed_at IS NULL
    AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.offer_id = o.id);
  RETURN OLD;
END;
$$;

ALTER FUNCTION public.drop_unsigned_offers() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.drop_unsigned_offers() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS drop_unsigned_offers ON contacts;
CREATE TRIGGER drop_unsigned_offers
  BEFORE DELETE ON contacts
  FOR EACH ROW EXECUTE FUNCTION public.drop_unsigned_offers();

-- ------------------------------------------------------------
-- Clients
-- ------------------------------------------------------------
-- Days are days on the account's calendar: a deadline is not an instant.
CREATE TABLE IF NOT EXISTS clients (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  contact_id   uuid,
  offer_id     uuid NOT NULL REFERENCES offers(id),
  -- Won with that offer, and open again if they had not paid after all.
  deal_id      uuid REFERENCES deals(id) ON DELETE SET NULL,
  name         text NOT NULL,
  package      jsonb NOT NULL,
  -- When they paid.
  started_on   date NOT NULL,
  -- { "Shopify": "2026-12-29" }: what they have handed over, and when.
  accesses     jsonb NOT NULL DEFAULT '{}'::jsonb,
  -- Days they made us lose since: the deadline moves by as many.
  delay_days   integer NOT NULL DEFAULT 0,
  delivered_on date,
  delivery_url text,
  -- The launch some of the calls are counted from.
  launched_on  date,
  status       text NOT NULL DEFAULT 'active',
  notes        text,
  -- What the team has already been told: see src/lib/sales/alerts.ts.
  alerts       text[] NOT NULL DEFAULT '{}',
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT clients_contact_id_fkey
    FOREIGN KEY (contact_id, account_id)
    REFERENCES contacts(id, account_id) ON DELETE SET NULL (contact_id),
  -- Paid twice is still one client.
  CONSTRAINT clients_offer_id_key UNIQUE (offer_id),
  CONSTRAINT clients_accesses_shape CHECK (jsonb_typeof(accesses) = 'object'),
  CONSTRAINT clients_delay_check CHECK (delay_days BETWEEN 0 AND 365),
  CONSTRAINT clients_status_check CHECK (status IN ('active', 'paused', 'cancelled', 'refunded'))
);

CREATE INDEX IF NOT EXISTS idx_clients_account
  ON clients (account_id, started_on DESC);
CREATE INDEX IF NOT EXISTS idx_clients_contact ON clients (contact_id);

CREATE TABLE IF NOT EXISTS client_payments (
  client_id    uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  number       integer NOT NULL,
  account_id   uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  -- Without VAT.
  amount_cents integer NOT NULL,
  due_on       date NOT NULL,
  paid_on      date,
  PRIMARY KEY (client_id, number),
  CONSTRAINT client_payments_amount_check CHECK (amount_cents >= 0)
);

-- The calls themselves are in the client's package, in this order. A row
-- appears here when there is something to say about one.
CREATE TABLE IF NOT EXISTS client_calls (
  client_id  uuid NOT NULL REFERENCES clients(id) ON DELETE CASCADE,
  number     integer NOT NULL,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  starts_at  timestamptz,
  status     text NOT NULL DEFAULT 'open',
  -- The day it was held, or missed.
  closed_on  date,
  notes      text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (client_id, number),
  CONSTRAINT client_calls_status_check CHECK (status IN ('open', 'held', 'missed')),
  CONSTRAINT client_calls_closed_check CHECK ((status = 'open') = (closed_on IS NULL))
);

-- Whoever withdraws from the contract has nothing more to receive or to pay,
-- and is not a deal we have won.
CREATE OR REPLACE FUNCTION public.stop_cancelled_client()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  UPDATE clients SET status = 'cancelled', updated_at = now()
  WHERE offer_id = NEW.id AND status <> 'refunded';
  UPDATE deals SET status = 'lost'
  WHERE id = (SELECT deal_id FROM clients WHERE offer_id = NEW.id);
  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.stop_cancelled_client() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS stop_cancelled_client ON offers;
CREATE TRIGGER stop_cancelled_client
  AFTER UPDATE OF cancelled_at ON offers
  FOR EACH ROW WHEN (OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL)
  EXECUTE FUNCTION public.stop_cancelled_client();

-- Whoever has an offer, or has bought, may still have to write to us for the
-- first time. The agent stays out of that chat as well: see `retireLeadAgent`.
CREATE OR REPLACE FUNCTION public.keep_agent_from_sold_contact()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM offers
    WHERE contact_id = NEW.contact_id AND sent_at IS NOT NULL AND withdrawn_at IS NULL
  ) OR EXISTS (SELECT 1 FROM clients WHERE contact_id = NEW.contact_id)
    OR EXISTS (SELECT 1 FROM deals WHERE contact_id = NEW.contact_id AND status = 'won') THEN
    NEW.ai_autoreply_disabled := true;
  END IF;
  RETURN NEW;
END;
$$;

ALTER FUNCTION public.keep_agent_from_sold_contact() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.keep_agent_from_sold_contact() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS keep_agent_from_sold_contact ON conversations;
CREATE TRIGGER keep_agent_from_sold_contact
  BEFORE INSERT ON conversations
  FOR EACH ROW EXECUTE FUNCTION public.keep_agent_from_sold_contact();

-- The same for whoever is marked as won by hand, without an offer.
CREATE OR REPLACE FUNCTION public.retire_agent_from_won_deal()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE conversations SET ai_autoreply_disabled = true
  WHERE contact_id = NEW.contact_id AND account_id = NEW.account_id;
  RETURN NULL;
END;
$$;

ALTER FUNCTION public.retire_agent_from_won_deal() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.retire_agent_from_won_deal() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS retire_agent_from_won_deal ON deals;
CREATE TRIGGER retire_agent_from_won_deal
  AFTER UPDATE OF status ON deals
  FOR EACH ROW WHEN (NEW.status = 'won' AND OLD.status IS DISTINCT FROM 'won')
  EXECUTE FUNCTION public.retire_agent_from_won_deal();

-- The client of a paid offer, with the instalments to come and the deal that
-- is won with it. Again on the same offer, it returns the client there
-- already is. NULL when the offer does not belong to the account, is no longer
-- there, or has changed since `p_updated_at`.
CREATE OR REPLACE FUNCTION public.start_client(
  p_account_id uuid,
  p_offer_id   uuid,
  p_started_on date,
  -- [{ number, amount_cents, due_on, paid_on }]
  p_payments   jsonb,
  p_updated_at timestamptz
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_offer  offers%ROWTYPE;
  v_client uuid;
  v_deal   uuid;
  v_name   text;
BEGIN
  SELECT * INTO v_offer FROM offers
  WHERE id = p_offer_id AND account_id = p_account_id AND updated_at = p_updated_at
    AND cancelled_at IS NULL AND withdrawn_at IS NULL
  FOR UPDATE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  SELECT id INTO v_client FROM clients WHERE offer_id = p_offer_id;
  IF FOUND THEN
    RETURN v_client;
  END IF;

  v_name := COALESCE(
    NULLIF(v_offer.buyer ->> 'name', ''),
    (SELECT COALESCE(NULLIF(name, ''), phone) FROM contacts WHERE id = v_offer.contact_id),
    v_offer.number
  );

  -- The deal that is open. Or the one somebody has just moved to won by hand,
  -- which no client has come from: the same sale is not won twice.
  UPDATE deals
  SET status = 'won', value = v_offer.price_cents / 100.0, currency = v_offer.currency
  WHERE id = (
    SELECT d.id FROM deals d
    WHERE d.account_id = p_account_id AND d.contact_id = v_offer.contact_id
      AND (d.status = 'open' OR (
        d.status = 'won' AND d.closed_at > v_offer.created_at - interval '30 days'
        AND NOT EXISTS (SELECT 1 FROM clients c WHERE c.deal_id = d.id)
      ))
    ORDER BY d.status = 'open' DESC, d.created_at DESC
    LIMIT 1
  )
  RETURNING id INTO v_deal;

  -- Without one, a new deal at the end of the first pipeline.
  IF v_deal IS NULL AND v_offer.contact_id IS NOT NULL THEN
    INSERT INTO deals (account_id, user_id, pipeline_id, stage_id, contact_id,
                       title, value, currency, status)
    SELECT a.id, COALESCE(v_offer.created_by, a.owner_user_id), p.id, s.id, v_offer.contact_id,
           left(concat_ws(' · ', v_name, v_offer.package ->> 'name'), 200),
           v_offer.price_cents / 100.0, v_offer.currency, 'won'
    FROM accounts a
    JOIN pipelines p ON p.account_id = a.id
    JOIN pipeline_stages s ON s.pipeline_id = p.id
    WHERE a.id = p_account_id
    ORDER BY p.created_at, p.id, s.position DESC
    LIMIT 1
    RETURNING id INTO v_deal;
  END IF;

  INSERT INTO clients (account_id, contact_id, offer_id, deal_id, name, package, started_on)
  VALUES (p_account_id, v_offer.contact_id, p_offer_id, v_deal, v_name, v_offer.package, p_started_on)
  RETURNING id INTO v_client;

  INSERT INTO client_payments (client_id, account_id, number, amount_cents, due_on, paid_on)
  SELECT v_client, p_account_id, p.number, p.amount_cents, p.due_on, p.paid_on
  FROM jsonb_to_recordset(p_payments)
    AS p(number integer, amount_cents integer, due_on date, paid_on date);

  RETURN v_client;
END;
$$;

ALTER FUNCTION public.start_client(uuid, uuid, date, jsonb, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_client(uuid, uuid, date, jsonb, timestamptz) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.start_client(uuid, uuid, date, jsonb, timestamptz) TO service_role;

-- ------------------------------------------------------------
-- Who reads what
-- ------------------------------------------------------------
DO $$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'packages', 'sales_settings', 'offers', 'clients', 'client_payments', 'client_calls'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', v_table);
    EXECUTE format('DROP POLICY IF EXISTS %I ON %I', v_table || '_select', v_table);
    EXECUTE format(
      'CREATE POLICY %I ON %I FOR SELECT USING (is_account_member(account_id))',
      v_table || '_select', v_table
    );
    EXECUTE format('REVOKE ALL ON TABLE %I FROM anon, authenticated', v_table);
    EXECUTE format('GRANT SELECT ON TABLE %I TO authenticated', v_table);
    EXECUTE format('GRANT ALL ON TABLE %I TO service_role', v_table);
  END LOOP;
END;
$$;

-- ------------------------------------------------------------
-- Telling the team
-- ------------------------------------------------------------
ALTER TABLE notifications
  ADD COLUMN IF NOT EXISTS client_id uuid REFERENCES clients(id) ON DELETE CASCADE;

ALTER TABLE notifications DROP CONSTRAINT IF EXISTS notifications_type_check;
ALTER TABLE notifications
  ADD CONSTRAINT notifications_type_check
  CHECK (type IN ('conversation_assigned', 'lead_received', 'lead_qualified', 'lead_needs_human',
                  'lead_wrote_again', 'opted_out_wrote_again', 'ai_stopped', 'daily_limit_reached',
                  'appointment_booked', 'appointment_cancelled',
                  'offer_viewed', 'offer_signed', 'offer_declined', 'offer_cancelled',
                  'delivery_due', 'delivery_late', 'payment_late'));

-- ------------------------------------------------------------
-- Joining another account: as in 073, and these are data to keep too
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_has_data BOOLEAN;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_id = v_inv.account_id THEN
    RAISE EXCEPTION 'You are already a member of this account'
      USING ERRCODE = '23505';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  SELECT EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM lead_intakes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM meta_lead_ads_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM packages WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM sales_settings WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM offers WHERE account_id = v_old_account_id
    LIMIT 1
  ) INTO v_has_data;

  IF v_has_data THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_inv.account_id,
      account_role = v_inv.role
  WHERE user_id = v_caller_id;

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  DELETE FROM accounts WHERE id = v_old_account_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.redeem_invitation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.redeem_invitation(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.redeem_invitation(TEXT) TO authenticated;
