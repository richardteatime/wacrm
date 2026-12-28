-- ============================================================
-- 082 — VOICE NOTES AS TEXT
-- ============================================================
-- What a customer says goes into `messages.content_text`, which WhatsApp
-- leaves empty on audio, so whatever reads messages reads voice notes too:
-- the inbox, the bot, automations, the public API. On an `audio` row NULL
-- means not transcribed, and '' that it was tried and gave nothing.

ALTER TABLE ai_configs
  -- The speech-to-text model. NULL leaves voice notes as they are.
  ADD COLUMN IF NOT EXISTS transcription_model text;
ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_transcription_model_filled;
ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_transcription_model_filled
  CHECK (btrim(transcription_model) <> '');

-- Looked at every minute, for those a restart cut short.
CREATE INDEX IF NOT EXISTS idx_messages_voice_notes_without_text
  ON messages(created_at)
  WHERE sender_type = 'customer'
    AND content_type = 'audio'
    AND content_text IS NULL;
