# wacrm migration test scope

## Goal

Build an isolated wacrm instance that proves the complete synthetic flow:

Meta lead form -> intake -> contact deduplication -> segment -> approved WhatsApp template -> deal -> follow-up stop -> won customer.

The test must not write to VendiOra, call its APIs, or send messages to real leads.

## Architecture for the test

- Host wacrm and self-hosted Supabase as isolated resources on Coolify.
- Add a `lead_intakes` table with a unique `meta_lead_id`, form/campaign attribution, segment, raw answers, and the linked contact.
- Reuse wacrm contacts as the person record. A phone remains unique within an account.
- Use segment tags to start the appropriate wacrm automation.
- Use approved Meta templates for business-initiated WhatsApp messages.
- Create deals in a dedicated test pipeline and use EUR for synthetic values.
- Represent follow-up stop reasons explicitly with tags such as `stop`, `booked`, and `lost`.
- Mock Meta sending in the automated migration tests. A real Meta test number is a separate later check.

## Meta Lead Ads webhook (T4B, recommended path)

Meta calls wacrm directly. Make is not part of the plan.

Callback URL: `https://<test-host>/api/meta/leadgen/webhook`, subscribed to the Page `leadgen` field of the Meta app.

Environment variable names (values are never stored in the repository or logged):

- `META_LEAD_VERIFY_TOKEN` — hub verify token entered in the Meta webhook setup, at least 16 characters.
- `META_PAGE_ACCESS_TOKEN` — page access token with permission to read the Page's leads (`leads_retrieval`).
- `META_APP_SECRET` — the existing wacrm app secret, used to verify `x-hub-signature-256`.
- `META_API_VERSION` — optional Graph version (`vNN.N`), shared with the rest of wacrm.
- `LEAD_INTAKE_ACCOUNT_ID` — UUID of the single wacrm test account that receives every lead.
- The service-role Supabase variables wacrm already uses (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).

If any of these is missing or invalid, both methods return `503 {"ok":false,"error":"webhook_not_configured"}` and nothing is called or recorded.

Apply migration `supabase/migrations/071_lead_intakes.sql` before subscribing the Page.

`GET` verification: with `hub.mode=subscribe` and a matching `hub.verify_token`, the endpoint returns `hub.challenge` as plain text. A wrong token returns `403 forbidden`; missing or malformed parameters return `400 invalid_verification`.

`POST` delivery:

- The raw body is limited to 256 KB (`413 payload_too_large`) and must carry a valid `x-hub-signature-256` over the exact bytes (`401 invalid_signature`). Only then is it parsed.
- The body must be a `page` object with `entry[].changes[]`. A malformed envelope or a `leadgen` change without `leadgen_id` returns `400 invalid_body`. Changes for other fields are ignored and counted.
- Each distinct `leadgen_id` is first checked against recorded intakes. A recorded lead is a duplicate and is not fetched again. Otherwise the lead is retrieved once from Graph with the page token in the `Authorization: Bearer` header and a 10-second timeout, requesting `id`, `created_time`, `field_data`, form, ad, ad set, campaign, `platform`, and `is_organic`.
- Graph values win. The change's `form_id`, `page_id`, `ad_id`, `adgroup_id` (stored as `adset_id`), and `created_time` fill fields that Graph omits. The merged lead then goes through the same normalization, routing, contact deduplication, and idempotent ingest as T4.
- A lead without a usable phone or email is acknowledged as `rejected` and not recorded, because a retry cannot fix it.
- If any Graph retrieval or ingest in the delivery fails, the response is `503 {"ok":false,"error":"retry_later", ...counts, "failed": n}` so Meta retries. Leads already recorded in that delivery come back as duplicates on the retry.
- Success is `200 {"ok":true,"received":n,"ingested":n,"duplicates":n,"rejected":n,"ignored":n}`.
- Logs contain error categories only: no tokens, signatures, lead data, or Graph URLs.

## Compatibility intake (T4)

`POST /api/leads/intake` remains for compatibility and synthetic tests. It is not the recommended path for real leads.

It uses `LEAD_INTAKE_SECRET` (at least 32 characters, sent as `X-Lead-Secret` or `Authorization: Bearer <secret>`, compared in constant time) and `LEAD_INTAKE_ACCOUNT_ID`. If either is missing or invalid, it returns `503 {"ok":false,"error":"intake_not_configured"}` and records nothing.

The endpoint accepts three JSON body shapes:

- Graph: `field_data: [{ "name": "...", "values": ["..."] }]`;
- answers list: `answers: [{ "question": "...", "answer": "..." }]`;
- flat fields: form fields as top-level keys.

Top-level `leadgen_id` (or `lead_id`, `id`), `form_id`, `form_name`, `page_id`, `campaign_id`, `campaign_name`, `adset_id`, `adset_name`, `ad_id`, `ad_name`, `platform`, and `created_time` are stored as attribution. Every answer is stored by its normalized field name, and the full body is stored as received.

Behavior:

- A national phone number without a country code is read as Italian (`+39`). A lead needs a usable phone or an email; otherwise the endpoint returns `422` with `missing_contact` or `invalid_phone`.
- The lead key is the Meta lead id. Without one, the key is a deterministic SHA-256 of form, phone, email, and answers. The database enforces one intake per account and key.
- A new lead returns `201`. A retry of the same lead returns `200` with `"duplicate":true` and the stored result, and writes nothing.
- The person is the wacrm contact for that account and phone. A new lead for an existing phone adds a second intake linked to the same contact and does not change the contact's name or email. An email-only lead is recorded without a contact or tags.
- Routing tags are `form:<key>` and `segment:<segment>`. The synthetic mapping is in `src/lib/leads/routing.ts`: `synthetic-form-ecommerce` → `ecommerce`; `synthetic-form-scale` → `scale` when `punto_di_partenza` is `negozio_esistente_poche_vendite`, otherwise `ecommerce`; `synthetic-form-sito` → `sito`. Any other form gets only `segment:unrouted`.
- Intake does not create deals, send messages, or start tag automations. Those belong to T5.

Response body: `{ "ok": true, "duplicate": <bool>, "intake_id": "...", "contact_id": "..." | null, "segment": "...", "tags": ["..."] }`. Errors are `{ "ok": false, "error": "unauthorized" | "invalid_body" | "payload_too_large" | "missing_contact" | "invalid_phone" | "server_error" }`, using status 401, 400, 413, 422, or 500. Bodies are limited to 64 KB. A caller can retry a `5xx` safely.

## Synthetic lead contract

Each payload contains:

- `leadgen_id`, `form_id`, `form_name`, `page_id`, and `created_time`;
- `campaign_name`, `adset_name`, `ad_name`, and `platform`;
- `field_data`, containing `full_name`, `phone_number`, `email`, `obiettivo`, and `punto_di_partenza`;
- optional `budget` and UTM values.

Use fictional names and reserved/fake phone numbers. Never use production lead exports as fixtures.

## Required scenarios

### 1. New e-commerce lead and idempotent retry

A form A submission maps to the `ecommerce` segment, creates one contact, creates one deal in `Nuovo`, and records one base-template send.

Posting the same `leadgen_id` again returns a duplicate result. It must leave the intake, contact, deal, and outbound-message counts unchanged.

### 2. Different form and segment

A form B submission containing the synthetic answer equivalent to "existing store with low sales" maps to `scale`, applies the correct tag, and selects only the scale template.

### 3. Non-WhatsApp segment

A website-form submission maps to `sito`, creates the contact and deal, and records no automatic WhatsApp send.

### 4. Same person, second form

A new `leadgen_id` with an existing phone creates a second intake linked to the same contact. The test must explicitly assert whether a second deal or welcome is allowed once that business policy is decided.

### 5. Stop conditions and close

A booked lead and a lead that writes `STOP` receive no later follow-up. A won deal has a synthetic EUR value and the correct terminal stage.

Run scheduled jobs with a simulated clock or short test intervals; do not wait 48 hours.

## Acceptance checks

- At least three synthetic form IDs map to their configured segments.
- Intake retries are idempotent across all observable writes.
- Campaign, ad set, ad, and form attribution remain visible.
- Segment-specific automation selects only the expected approved template.
- A synthetic outbound message records its Meta identifier when real sending is enabled.
- `booked`, `lost`, and `STOP` prevent later follow-ups.
- No automatic WhatsApp message is recorded for the `sito` scenario.
- A deal can move from `Nuovo` to `vinto` with a EUR value.
- No VendiOra database or endpoint is touched.

## Excluded from the first test

VendiOra packages, contracts, offers, health score, upsell, referrals, Cal.com slot proposals, PDF guide delivery, qualification bot, Fathom, Hermes, finance, quotes, projects, push/email notifications, AI auto-reply, broadcasts, Baileys, and production lead migration.

These exclusions keep the test focused on acquisition and sales reliability. They are not permanent product decisions.

## Meta access and WhatsApp number safety

Use only official Meta connectors: the direct Leadgen webhook and Graph API for leads, and WhatsApp Business Cloud API for messaging. Make and Baileys are not part of the target architecture.

The user performs Meta dashboard operations in their own proxied browser with guided official links. Access tokens, app secrets, and verify tokens must be entered directly into the isolated Coolify environment, never pasted into chat or committed to the repository.

The existing WhatsApp number must not be deleted, deregistered, or registered for Cloud API before a history-preservation strategy is explicitly approved. Initial Cloud API tests use a Meta test number or a separate number.

Meta's standard migration documentation warns that deleting a WhatsApp Business app account and registering that number for Cloud API loses existing messaging history. Business App + Cloud API coexistence requires a supported business-app onboarding flow through a solution provider; installing self-hosted wacrm does not enable it automatically.

VendiOra/Appwrite conversation export is a separate migration concern from preserving chat history inside the WhatsApp Business app. Neither migration is considered complete without a dedicated verification.

Official references:

- https://developers.facebook.com/docs/whatsapp/cloud-api/get-started/migrate-existing-whatsapp-number-to-a-business-account/
- https://developers.facebook.com/docs/whatsapp/cloud-api/get-started
- https://developers.facebook.com/docs/whatsapp/embedded-signup/onboarding-business-app-users
- https://developers.facebook.com/docs/marketing-api/guides/lead-ads/webhooks-for-leadgen

## Business inputs required before real-lead testing

- Real form IDs and their segment mapping.
- WhatsApp consent collected by each form.
- Template wording and category for each segment.
- Final pipeline stages and whether `won` means signed or paid.
- Follow-up cadence and quiet hours.
- Repeat-submission policy for an existing phone.

Until those inputs are supplied, all mappings and text remain synthetic test configuration.
