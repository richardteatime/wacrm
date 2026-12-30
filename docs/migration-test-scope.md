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

## Meta Lead Ads in the CRM (T4D, recommended setup)

Open **Lead Ads** in the sidebar (`/lead-ads`, signed-in members only).

- **Meta connection** (admins and owners edit; other members see only the App ID and Page ID): App ID, Page ID, App Secret, Page Access Token, and Webhook Verify Token (at least 16 characters). The page shows the callback URL `https://<test-host>/api/meta/leadgen/webhook` to enter in the Meta app with the same verify token.
- **Save** encrypts the three secrets with the wacrm AES keys (`ENCRYPTION_KEYS`/`ENCRYPTION_KEY`) and stores them in `meta_lead_ads_configs`. No API ever returns a saved secret. Secret inputs are empty after saving; leaving one blank on a later save keeps the stored value.
- **Test connection** reads `GET /{page_id}?fields=id,name` from Graph with the stored page token (Bearer header, 10-second timeout) and shows the Page name.
- **Lead forms on Meta** (admins) lists `GET /{page_id}/leadgen_forms?fields=id,name,status`.
- **Received leads** (all members) lists the latest 100 `lead_intakes`: submitted time, form and campaign, contact, segment, and the linked deal. Answers and raw payloads are not shown.
- Meta errors appear as categories (`not_configured`, `graph_error`, `graph_timeout`, `graph_invalid`) and never include tokens.

Apply `supabase/migrations/073_meta_lead_ads.sql` **before** deploying this version. It adds `meta_lead_ads_configs` with one configuration per account and per Page (a Page delivers to exactly one account). Its RLS lets members read it and only admins insert or update. Column grants keep the `*_encrypted` columns unreadable to browser roles. The webhook and the Graph APIs read secrets only with the service role.

Webhook behaviour with saved configurations:

- `GET` verification accepts any saved verify token or `META_LEAD_VERIFY_TOKEN`.
- `POST` signatures are checked against every saved App Secret and `META_APP_SECRET` before parsing. Each `leadgen` change is then bound by `page_id`. A saved Page uses its account and page token and must be signed with its own App Secret. Any other Page uses the env fallback below and must be signed with an env secret. Anything else is acknowledged as `rejected` without a Graph call.
- If the saved configurations cannot be read, `POST` returns `503 retry_later` so a lead is never sent to the wrong account. `GET` falls back to the env token.
- `LEAD_PIPELINE_ID`/`LEAD_PIPELINE_STAGE_NEW_ID` apply only to leads of the `LEAD_INTAKE_ACCOUNT_ID` account. Leads of other saved accounts get no automatic deal and never fail because of those ids.
- Limits: one Page per account. A rotated `ENCRYPTION_KEY` that no longer decrypts a saved configuration makes the webhook ignore it until the admin saves it again.

## Meta Lead Ads webhook (T4B, env fallback)

Meta calls wacrm directly. Make is not part of the plan. The environment variables below remain a fallback for a single account when no configuration is saved in the CRM.

Callback URL: `https://<test-host>/api/meta/leadgen/webhook`, subscribed to the Page `leadgen` field of the Meta app.

Environment variable names (values are never stored in the repository or logged):

- `META_LEAD_VERIFY_TOKEN` — hub verify token entered in the Meta webhook setup, at least 16 characters.
- `META_PAGE_ACCESS_TOKEN` — page access token with permission to read the Page's leads (`leads_retrieval`).
- `META_APP_SECRET` — the existing wacrm app secret, used to verify `x-hub-signature-256`.
- `META_API_VERSION` — optional Graph version (`vNN.N`), shared with the rest of wacrm.
- `LEAD_INTAKE_ACCOUNT_ID` — UUID of the single wacrm test account that receives every lead.
- The service-role Supabase variables wacrm already uses (`NEXT_PUBLIC_SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`).

If any of these is missing or invalid and no configuration is saved in the CRM, both methods return `503 {"ok":false,"error":"webhook_not_configured"}` and nothing is called or recorded.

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
- Intake does not send messages or start tag automations. Deals are created only in pipeline mode (see "Automatic pipeline deal (T5, first slice)").

Response body: `{ "ok": true, "duplicate": <bool>, "intake_id": "...", "contact_id": "..." | null, "segment": "...", "tags": ["..."] }`. In pipeline mode it also contains `"deal_id": "..." | null`. Errors are `{ "ok": false, "error": "unauthorized" | "invalid_body" | "payload_too_large" | "missing_contact" | "invalid_phone" | "server_error" }`, using status 401, 400, 413, 422, or 500. Bodies are limited to 64 KB. A caller can retry a `5xx` safely.

## Automatic pipeline deal (T5, first slice)

Optional environment variable names (values are never stored in the repository or logged):

- `LEAD_PIPELINE_ID` — UUID of the test pipeline in the `LEAD_INTAKE_ACCOUNT_ID` account.
- `LEAD_PIPELINE_STAGE_NEW_ID` — UUID of that pipeline's `Nuovo` stage.

Apply migration `supabase/migrations/072_lead_pipeline.sql` before setting them. It adds a nullable `deals.lead_intake_id` with a partial unique index (one deal per intake), an account check, and a trigger that lets only the service role set or change the link. It has no backfill and changes no existing rows.

Behavior on both `POST /api/leads/intake` and `POST /api/meta/leadgen/webhook`:

- Both variables absent: pipeline mode is off and intake behaves exactly as T4 (no deal, no `deal_id`).
- Only one variable set, or a value that is not a UUID: the endpoint fails closed before any write or Graph call (`503 intake_not_configured` / `503 webhook_not_configured`). The webhook `GET` verification is not affected.
- A stage that is not in the pipeline, or a pipeline outside the account: `500 server_error` / `503 retry_later` before any write.
- Each recorded intake with a contact gets exactly one deal: configured pipeline and stage, the intake's contact, status `open`, currency `EUR`, title `Lead <segment> · <name>` (the `+<phone>` when there is no name), value from a plain numeric `budget` answer (`1500`, `1250,50`, `€ 800`) and otherwise `0`. Set the test account's default currency to EUR so manual deals match.
- Exact retries and concurrent duplicates converge on the same single deal; the database unique index decides races. A retry of a lead whose intake was stored but whose deal write failed creates the missing deal (self-healing) and returns the duplicate result; the webhook does this without a new Graph call.
- Repeat-lead policy for this test: one deal per intake. A new lead id for a phone that already exists links to the same contact, adds a second intake, and adds a second deal on that contact. The contact's name, email, and tags behave as in T4. An email-only lead has no contact and no deal.
- No WhatsApp API call is made by the intake routes themselves. On the first intake that attaches a `segment:*` tag to a contact, `tag_added` is dispatched for that tag only (`form:*` never dispatches). Segment welcome automations hang off that trigger; a segment without a configured automation (e.g. `sito`) sends nothing. Exact retries and a second lead id on an already-tagged phone dispatch nothing. Follow-ups are later T5 slices.
- Known limit: if a user deletes an automatic deal and the same lead is delivered again, the deal is recreated.

## Website form

`POST /api/leads/site` takes the form of a website straight from the visitor's browser. No secret can be kept in a page, so it answers only the sites in `LEAD_SITE_ORIGINS` (exact origins, comma separated, e.g. `https://acme.it`). Without it, every request gets `403`. The account and the pipeline are those of `LEAD_INTAKE_ACCOUNT_ID` and `LEAD_PIPELINE_*`; a wrong value gives `503` before any write.

```json
{
  "form": "Landing name",
  "name": "...", "phone": "...", "email": "...",
  "answers": [{ "question": "Da dove parti?", "answer": "..." }],
  "campaign": "...", "adset": "...", "ad": "...",
  "consent": true,
  "website": ""
}
```

- Only these fields are read; the whole body (20 KB at most) is stored as received. The form id is the host name of the site, and its segments are in `src/lib/leads/routing.ts`.
- `consent` must be `true`. `website` is a field people do not see: when it is filled in, the answer is a normal `201` and nothing is recorded.
- Ten forms in ten minutes from one address, then `429`.
- A new form returns `201`, the same one again on the same day `200` with `"duplicate":true`. Errors are `{ "ok": false, "error": "..." }`.
- Somebody already in the CRM, by phone or else by email, stays one lead: while they have an open deal in the pipeline, the form is added to their card and there is no second deal, segment tag, welcome or (on the same day) alert. The one-deal-per-intake rule above still holds for Meta leads.

## Calls booked from the link

The calendar webhook (Settings, Calendar) records the call of whoever booked it, found by phone or else by email. In the `LEAD_INTAKE_ACCOUNT_ID` account it also keeps what they wrote on the booking page as one more form on their card, with the number they gave. Somebody who is not in the CRM becomes a contact with a deal (`form:call`, `segment:call`); the segment welcome does not start, and the only alert is that of the call. Without a usable number they are left out.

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

## Updating the test server

This branch carries upstream 0.8.2. Its migrations 071 to 074 are here as 089 to 092, unchanged, because our own already had those numbers. Do the same with the next ones that clash.

1. Back up the database.
2. Apply 078 to 088, in order.
3. Deploy the code and wait until it answers.
4. Apply 089 to 092, in order. If 092 goes first, the version still running can no longer read its keys and stops sending. 090 changes nothing and says why when a conversation points to a contact of another account.

To go back to an older version, first give `authenticated` its access to the columns hidden by 092.

088 brings offers and clients. What is sold, the prices, who sells and the contract are typed in Settings, Offers and contract, and stay in the database: none of it belongs in this repository, which is public.

## Business inputs required before real-lead testing

- Real form IDs and their segment mapping.
- WhatsApp consent collected by each form.
- Template wording and category for each segment.
- Final pipeline stages and whether `won` means signed or paid.
- Follow-up cadence and quiet hours.
- Repeat-submission policy for an existing phone.

Until those inputs are supplied, all mappings and text remain synthetic test configuration.
