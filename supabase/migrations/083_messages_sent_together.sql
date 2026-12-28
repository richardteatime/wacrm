-- ============================================================
-- 083 — MESSAGES SENT TOGETHER STAY IN ORDER
-- ============================================================
-- WhatsApp gives the time of a message in whole seconds. Two sent together
-- (forwarded, or held back until the phone had a signal) got the same
-- `created_at`, and which one came first was up to where Postgres keeps the
-- rows: writing what a voice note says (082) moves its row. Now each one is
-- a millisecond after the one before it, in the order they reached us.

CREATE OR REPLACE FUNCTION public.keep_message_order()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- When two arrive at the same moment, the second waits here for the first.
  PERFORM 1 FROM conversations WHERE id = NEW.conversation_id FOR NO KEY UPDATE;
  NEW.created_at := COALESCE(
    (
      SELECT max(m.created_at) + interval '1 millisecond'
      FROM messages m
      WHERE m.conversation_id = NEW.conversation_id
        AND m.created_at >= NEW.created_at
        AND m.created_at < NEW.created_at + interval '1 second'
    ),
    NEW.created_at
  );
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION public.keep_message_order() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS messages_keep_order ON messages;
CREATE TRIGGER messages_keep_order
  BEFORE INSERT ON messages
  FOR EACH ROW WHEN (NEW.sender_type = 'customer')
  EXECUTE FUNCTION public.keep_message_order();
