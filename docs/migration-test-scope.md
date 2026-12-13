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

## Business inputs required before real-lead testing

- Real form IDs and their segment mapping.
- WhatsApp consent collected by each form.
- Template wording and category for each segment.
- Final pipeline stages and whether `won` means signed or paid.
- Follow-up cadence and quiet hours.
- Repeat-submission policy for an existing phone.

Until those inputs are supplied, all mappings and text remain synthetic test configuration.
