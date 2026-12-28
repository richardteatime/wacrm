-- ============================================================
-- 085 — MATERIALS THE LEAD AGENT SENDS
-- ============================================================
-- Links, pictures, videos and documents worth showing to a lead. Next to each
-- one the owner writes when to send it, and the agent picks.

ALTER TABLE ai_configs
  -- [{ "kind": "link", "title": "...", "when": "...", "url": "https://..." }]
  -- The url of a file is where we keep it: /api/media/<bucket>/<path>.
  ADD COLUMN IF NOT EXISTS materials jsonb NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE ai_configs DROP CONSTRAINT IF EXISTS ai_configs_materials_shape;
ALTER TABLE ai_configs
  ADD CONSTRAINT ai_configs_materials_shape
  CHECK (jsonb_typeof(materials) = 'array' AND jsonb_array_length(materials) <= 20);
