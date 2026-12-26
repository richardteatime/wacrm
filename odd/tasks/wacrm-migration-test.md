# Test migrazione wacrm
Build an isolated, lightweight CRM based on wacrm and verify it with synthetic business data.
Keep the current VendiOra production system unchanged throughout the migration test.

## Specs

S1: "allora voglio fare un test a migrare a wacrm per vedere se funziona tanto possiamo modificarlo e integrare con ciò che ci serve"

S2: "quindi un crm completmente nuovo ma voglio che sia leggero e che funzioni bene fa niente se ora ci mettiamo tanto tempo a settarlo ma deve sìfunzionare"

S3: "si allora ti dico gia che poi questa app andrà hostata ufficialmente sul mio ambiente coolify nel mio server hetzner quindi"

S4: "allora supabase non mi serve a niente possiamo usare postgress ufficiale oppure un supabase su coolify ma non so quanto sia utile"

S5: "comunque io ho bisongo di questo crm perchè voglio gestire il mio info business e quinid ho delle campagne meta attive dove arrivano i lead e poi abbiamo bisongo di gestirli sia con risposte automatiche sia poi con il chiudere il cliente quindi automatistmi e pipeline e messaggi automatici in base al tipo di cliente poi su meta ho anche dei form diversi"

S6: "allora per i dati su whatsapp fa niente basta che procediamo troppe domande e troppa perdita di tempo ancora non abbiamo niente di funzionante"

S7: "posso accedere al mio profilo meta solo da un browser con proxy"

S8: "si ma io voglio che sia collegato meta anche per vedere i form che arrivano"

S9: "allora ho lanciato la campagna ma voglio che in questo crm ci siano le automazioni basi con i messaggi che gia avevo nella versione vecchia del crm di vendiora che il progetto è sempre su coolify"

S10: "ma lo sai tu come verrano mandati i messaggi whatsapp abbiamo usato wacrm apposta"

S11: welcome-automation choice: "Benvenuto immediato" (Messaggio appena entra un lead dalla campagna)

S12: "ecco il token analizza bene nel crm vecchio la sezione di vendiora come funzionava il tutto e prendi i messaggi usati ma rifalli molto meglio qui con le automazioni e i flow"

S13: architecture choice: "Sì, benvenuto + qualifica" — approved Meta welcome template (automation on the segment tag) + qualification flow starting on the lead's first inbound reply.

S14: copy choice: "Sì, usa le tue riscritture" — rewritten Italian copy, budget question with buttons; booking link is the {{booking_link}} placeholder for now.

S15: "perfetto venivano mandati anche dei file in pdf puoi recupare anche quelli e rimettere tutto com'era?"

S16: "allora adesso invece sono arrivti dei lead a campagna ma non li vedo sul crm"

S17: "si ora vedo i lead ma se entro in un lead non vedo i campi che ha compilato nel form devo sapere tutte le sue risposte ovviamente prima"

S18: "no è perchè ora non funzionano le mail quindi devo crearel'utente" / "nooooooooooooooo qua non va perchè poi non arriva ala mail figa come te lo devo dire" — direct email+password user creation, immediately active, no invite or confirmation email.

S19: "allora mi dice che c'è giù un user con l'email che ho inserito ma io non lo vedo tra gli user e lui se entra non vede i lead e non vede niente"

S20: "allora ora invece ho bisogno di abilitare le notifiche così quando arriva un lead ci si accorge e poi voglio che si possa fare lapp pwa da smartphone così arrivano anche le notifiche"

## Tasks

T1 | S1,S2 | parent | 02772e0 | done | Verify the imported wacrm baseline, path-safe tests, and migration specification.
T2 | S1,S2,S5 | parent | 9d5e4e1 | done | Map the smallest VendiOra business flows and synthetic data contract needed by the migration test.
T3 | S1,S3,S4 | parent + independent verifier | bb794f0 | done | Provision an isolated self-hosted Supabase and wacrm test environment on Coolify without changing VendiOra.
T4 | S1,S5 | worker + independent verifier | aa6bb18 | done | Implement Meta multi-form lead intake with idempotency, deduplication, source mapping, and form-specific routing.
T4A | S1,S5 | parent | n/a | dropped | Connect Make to the deployed test intake and run a controlled real Meta lead test without WhatsApp sends.
T4B | S1,S5 | worker + independent verifier | 68e793f | done | Implement a direct signed Meta leadgen webhook and Graph API lead retrieval without WhatsApp sends.
T4C | S1,S5,S7 | parent | n/a | dropped | Configure the Meta app/page, real webhook credentials, and a controlled Lead Ads test without WhatsApp sends.
T4D | S1,S5,S8 | worker + independent verifier | 370bf69 | done | Add an in-CRM Meta Lead Ads connection UI, connection test, forms list, and received-submissions view.
T4E | S1,S5,S8 | parent | n/a | blocked | Enter real Meta credentials in the new CRM UI and run a controlled Meta forms/lead test.
T5 | S1,S2,S5,S6 | parent | commit pending | blocked | Implement the approved lightweight sales pipeline and segmented WhatsApp automation using official Meta constraints.
T5A | S6 | parent + independent verifier | n/a | dropped | Choose an official WhatsApp number strategy that preserves existing conversations before any Cloud API registration.
T5B | S1,S5,S9,S10 | parent | 8085dac | done | Dispatch segment-tag automations on new lead intake, with idempotent retries and no WhatsApp send for sito.
T5C | S5,S9,S12,S13,S14 | worker + independent verifier | bbf2f2b | pending | Ship the VendiOra qualification flow template (welcome + 4 questions + budget buttons + booking handoff) and the per-segment welcome automation setup (approved Meta templates only). Code verified; Meta activation remains open.
T5D | S1,S5 | parent | commit pending | pending | Block later follow-ups for booked, lost, and STOP.
T5E | S9,S12,S15 | parent | commit pending | blocked | Recover the user-supplied VendiOra PDF assets and restore their WhatsApp delivery in the new flows. Blocked on the actual files; the legacy branch contains no PDF assets or automatic document sends.
T4F | S1,S5,S8,S16 | worker + independent verifier | 66f2c66,a324df9,725fd0f | done | Restore real campaign-lead delivery into wacrm-test, backfill already-submitted Meta leads without sending welcome automations, and verify the received-leads view.
T4G | S5,S8,S17 | worker + independent verifier | 4d57c5a | done | Show every stored Meta form answer and submission attribution on the lead/contact detail before sales contact.
T4H | S18 | worker + independent verifier | 9011e22 | in_progress | Add admin-only direct user creation with email/password and role, immediately active without invite or confirmation email. Migration applied; live UI/user verification remains.
T4I | S19 | parent + independent verifier | commit pending | in_progress | Diagnose an existing Auth user outside the visible CRM account and attach them safely with the intended role so they see leads.
T5F1 | S20 | worker + independent verifier | b3c9095 | done | Add exactly-once lead-arrival in-app notifications for owner/admin with contact links.
T5F2 | S20 | worker + independent verifier | 3053729,b09f38c | done | Add an installable PWA with service worker, push subscriptions and server Web Push delivery; wire it to lead alerts after T5F1. Real Android delivery verified.
T6 | S1,S2,S5 | parent | commit pending | pending | Port only the essential VendiOra playbooks and integrations selected for the test scope.
T7 | S1,S2,S3,S5 | parent + independent verifier | commit pending | pending | Run synthetic end-to-end, reliability, and performance verification and produce a cutover-readiness report.

## Log

L1: allora voglio fare un test a migrare a wacrm per vedere se funziona tanto possiamo modificarlo e integrare con ciò che ci serve quindi un crm completmente nuovo ma voglio che sia leggero e che funzioni bene fa niente se ora ci mettiamo tanto tempo a settarlo ma deve sìfunzionare

L2: si allora ti dico gia che poi questa app andrà hostata ufficialmente sul mio ambiente coolify nel mio server hetzner quindi

L3: allora supabase non mi serve a niente possiamo usare postgress ufficiale oppure un supabase su coolify ma non so quanto sia utile comunque io ho bisongo di questo crm perchè voglio gestire il mio info business e quinid ho delle campagne meta attive dove arrivano i lead e poi abbiamo bisongo di gestirli sia con risposte automatiche sia poi con il chiudere il cliente quindi automatistmi e pipeline e messaggi automatici in base al tipo di cliente poi su meta ho anche dei form diversi allora ti posso far collegare al mio coolify così vedi il progetto attuale a cui sto lavorando ma devo dire che mi trovo malissimo però puoi capire meglio magari

L4: Imported wacrm main at 183b310; Node dependency installation, TypeScript, ESLint with pre-existing warnings, production build with placeholder environment, and 2027 tests passed. Fixed Vitest alias resolution for workspace paths containing spaces.

L5: T2 evidence is recorded in docs/migration-test-scope.md. The first test uses synthetic forms and mocked Meta sends, excludes secondary VendiOra modules, and leaves real form mappings, template wording, final pipeline policy, and repeat-submission behavior for explicit business input.

L6: T3 isolated Coolify resources created without touching VendiOra: project `wacrm-test` (`xttfanoe07xslzvqbtaejvna`), Supabase service (`w20uas9eshogdgbcwosli83v`), and wacrm application (`oka3gvn9cie6henfmueq7uaj`). The app has no deployment yet. Template dry-run is enabled and fresh app secrets were generated directly in Coolify without printing them. Supabase startup and health verification are running before migrations or application deployment.

L7: Supabase is healthy on PostgreSQL 17.6 with HTTPS Auth health HTTP 200. All 68 migrations plus `verify-schema.sql` and `tenant-write-checks.sql` passed against the isolated service. The effective Coolify key aliases `SERVICE_SUPABASEANON_KEY` and `SERVICE_SUPABASESERVICE_KEY` were linked directly to the app without exposing values; legacy aliases were rejected by Kong. Temporary migration tasks were removed. The first wacrm application deployment is running with Meta template dry-run enabled.

L8: T3 complete. Deployment `hzhdowczc7nfnupox0ulrfrx` finished with the Coolify HTTP health check preserved and corrected to IPv4 `127.0.0.1`. Public `/api/health` returned HTTP 200 with database `ok`; the authenticated dashboard loaded with a synthetic account. Enabled `wacrm-automations-cron` and `wacrm-flows-cron`; both manual probes passed using the runtime cron secret without exposing it. Real SMTP, backup/restore, real Meta delivery, and cutover gates remain unverified and are deferred to their scoped tasks. VendiOra was not modified.

L9: allora non trovo il run next e poi hai bisogno di collegarti gia a meta come funziona procediamo però che siamo fermi dai

L10: T4 implemented POST `/api/leads/intake` with fail-closed shared-secret auth, Graph/Make payload compatibility, database-enforced idempotency, account+phone contact dedupe, and deterministic form/segment tags. No deals, messages, external fetches, or `tag_added` dispatches occur. Worker checks: 36 focused tests, TypeScript, lint, full suite (2063 tests), and isolated PG16 migration replay passed. Independent verifier against baseline `bb794f0c127cb38b73e939099da294a97c7e1627`: S1 and S5 met for T4, all authorized probes and 20 additional scratch probes passed, no blockers; dynamic migration replay was not independently rerun. Native review was unavailable (`candidate-owner-preparation-failed`), with no lineage and no retry. Advisory follow-ups: email-only rows return routing labels without contact-tag links (T5 must not use `lead_intakes.tags` for automation); authenticated oversized bodies are read before rejection; invalid Unicode may need explicit handling; default REFERENCES/TRIGGER grants match existing schema patterns.

L11: T4 slice boundary is `aa6bb18` (`feat: add idempotent Meta lead intake`): 1,524 assessed changed lines across 9 files. Keep this high-risk security candidate standalone; do not combine it with later units when choosing the publishing/review shape. Final parent suite: 183 files and 2063 tests passed. Migration 071 is not applied to Coolify and T4 is not deployed or connected to real Meta.

L12: Published `feature/wacrm-migration-test` to `richardteatime/wacrm` with user authorization. Updated only the Coolify test app source, applied migration 071 successfully, configured the synthetic account and a fresh intake secret without exposing it, and finished deployment `sx2vnjtobdao7rmbujhizpjk`. Live HTTPS synthetic intake returned 201; its exact retry returned 200 duplicate with the same intake/contact IDs. Direct service-role readback verified 1 intake, 1 contact, and 2 contact-tag links. No WhatsApp send occurred. T4A waits for the user to sign in to Make in the opened browser; no existing Make scenario or VendiOra configuration has been changed.

L13: ma perchè dobbiamo usare make non si puo fare qualcosa di piu semplice e meglio?
User selected `direct-meta-webhook`: remove Make from the plan and implement a native signed Meta leadgen webhook with Graph API retrieval. T4A is obsolete and dropped; existing intake normalization, idempotency, persistence, and routing are reused.

L14: T4B code implemented `/api/meta/leadgen/webhook` with constant-time hub verification, exact-raw-body HMAC, bounded streaming body reads, Graph Bearer-token retrieval with timeout and lead-id binding, pre-Graph duplicate lookup, and retryable partial-batch handling. No deals, messages, automations, or WhatsApp calls. Worker: 38 new route tests, 74 lead tests, TypeScript/lint clean, 2101 full-suite tests passed with AppleDouble files excluded. Independent verifier against `9e83c12807e42a72df27ea918ef3a84b148ab7dd`: all authorized checks and 14 extra probes passed, no blockers, S1/S5 met for code and commit-ready. Native review unavailable (`candidate-owner-preparation-failed`), no lineage/retry. Advisories deferred: digit-only Graph lead IDs, overall batch deadline, permanent-failure observability, and expected-page allowlisting for production. Real Meta configuration and controlled delivery remain unverified.

L15: T4B commit `68e793f` published and deployed as `rddxpfkcmw9myokqnytmvdki`. App health remains HTTP 200/database ok; deployed GET webhook fails closed with HTTP 503 `webhook_not_configured` until real Meta settings are supplied. T4C waits for the user to sign in to Meta for Business in the opened browser. No Meta app/page settings have been changed yet.

L16: allora perfetto procediamo con il tutto anche con il collegamento di facebook però ti dico gia che o ci connettiamo con un connettore ufficiale oppure mi devi dare istruzioni e link perchè posso accedere al mio profilo meta solo da un browser con proxy e poi anche per whatsapp ho un numero ma non vorrei perdere le conversazioni che ho gia
Only official Meta Leadgen/Graph/Cloud API connectors are approved. The user configures Meta through a proxied browser with guided official links; credentials must not be pasted into chat. The existing WhatsApp number must not be deleted, deregistered, or registered for Cloud API before an approved history-preservation strategy. Use a Meta test or separate number for initial Cloud API tests. VendiOra/Appwrite history export is separate from WhatsApp app history migration.

L17: User selected `whatsapp-messenger`, then `research-same-number`. Research only: determine whether an official Messenger-to-Business-App transition followed by supported Business App/Cloud API coexistence can preserve the existing number and conversations. No account, app, number, or production data changes are authorized by this research selection.

L18: Official-source research completed in docs/whatsapp-number-migration.md. A possible supported chain is Messenger -> Business App -> coexistence through a Solution Partner/Tech Provider. Direct self-hosted Cloud API onboarding is not documented as supporting coexistence. Business App history can be preserved, but API synchronization is limited to one-to-one messages from 180 days, excludes groups, and provides media IDs only for the most recent 14 days. Sync is one-time and must start within 24 hours of onboarding. Full Messenger-originated history eligibility for API sync is not explicitly guaranteed. No number/account changes were made. T5A waits for a human strategy decision.

L19: allora per i dati su whatsapp fa niente basta che procediamo troppe domande e troppa perdita di tempo ancora non abbiamo niente di funzionante
The WhatsApp-history preservation requirement is withdrawn and S6 is replaced accordingly. T5A is obsolete and dropped. Proceed without further optional research/questions. No destructive WhatsApp account deletion or number registration is inferred; implementation continues with pipeline and segmented automation while real Meta credentials are configured separately.

L20: T5 first slice adds optional automatic deal creation for both intake routes using `LEAD_PIPELINE_ID` and `LEAD_PIPELINE_STAGE_NEW_ID`. Migration 072 adds a nullable, database-unique `deals.lead_intake_id` with account and role guards. Retries converge on one deal and self-heal a missing deal; repeat lead IDs on one phone intentionally create one deal per intake. No messages, WhatsApp sends, or tag automation dispatch. Worker: 29 new pipeline tests, 103 lead tests, TypeScript/lint clean, 2130 full-suite tests passed with AppleDouble excluded; worker-reported isolated PG16 replay passed. Independent verifier against `dc070a5eb48994168d0ecff19c59ac053732b192`: S1/S2/S5 met for this slice, all authorized checks and 12 extra probes passed, no blockers, commit-ready; migration replay not independently rerun. Native review unavailable (`candidate-owner-preparation-failed`), no lineage/retry. T5 messaging and segment automation remain incomplete.

L21: T5 pipeline slice commit `b79068f` published; migration 072 applied before pipeline configuration. Reused Sales Pipeline / New Lead and set EUR. Deployment `eeyyz4wu6izcmrlhwifymynu` finished. Live synthetic lead `synthetic-live-pipeline-001` returned 201 with a deal; exact retry returned 200 duplicate with the same deal ID. Service-role readback verified one open EUR 1500 deal in New Lead. Browser readback of `/pipelines` showed Total Deals 1, Pipeline Value EUR 1500, and the Synthetic Pipeline Lead card in New Lead. Pipeline slice is functional. Segmented real WhatsApp messages wait for Meta app/template configuration in the user's proxied browser; no real sends occurred.

L22: si ma io voglio che sia collegato meta anche per vedere i form che arrivano
The WhatsApp settings connector alone is insufficient. Add an in-CRM Meta Lead Ads connector and submissions/forms view. T4C manual environment-only configuration is replaced by T4D; no existing Meta credentials or production forms are modified during implementation.

L23: T4D code adds authenticated `/lead-ads`, encrypted account/page configuration, admin config/test/forms/submissions APIs, Graph forms list, received-leads table, sidebar/locales, and stored-config webhook signing/account/token binding with env fallback. Migration 073 adds RLS and column grants. Worker focused suite 276 tests; full suite after blocker fix 2190 tests. Independent verification found B1: unreadable stored secrets could drop the page binding and fall back to the env account. Worker added unreadable-page tracking and fail-closed 503 behavior plus regressions; independent recheck confirmed B1 closed with 94 focused tests and 3 extra probes, no remaining blocker, commit-ready. Native review unavailable (`candidate-owner-preparation-failed`), no lineage/retry. Real DB replay, browser UI, and real Meta connection still require deployment verification.

L24: T4D commit `370bf69` published; migration 073 applied successfully; deployment `r5xnhtu3sr6e5b042tnakdrp` finished. Browser `/lead-ads` verification passed: sidebar Lead Ads link, App ID/Page ID/App Secret/Page Access Token/Verify Token fields, callback, disabled test action before save, Meta forms section, and Received leads table with both synthetic leads, attribution, contacts, segments, and linked pipeline deal. UI is functional. Real Meta credentials/forms/delivery remain unverified and are split into T4E, waiting for the user to paste credentials directly into the CRM page.


L25: Gap found before T4E: the connector never subscribed the Page to the app (`POST /{page_id}/subscribed_apps?subscribed_fields=leadgen`), so Meta would not deliver real leads. "Test connection" is now "Test and activate": it reads the Page and then subscribes it to `leadgen` with the stored Page token (Bearer header, category-only errors). 4 new route tests; 120 focused tests passed in a clean Linux install, TypeScript and ESLint clean. Not committed or deployed yet. Meta Pages visible via the official Meta connector: VendiOra `1416080518260473`, Vendioraonline `1494272853775018`. Credentials remain user-entered in the CRM page.

L26: allora ho lanciato la campagna ma voglio che in questo crm ci siano le automazioni basi con i messaggi che gia avevo nella versione vecchia del crm di vendiora che il progetto è sempre su coolify
The campaign is live. Port the basic automations with the legacy VendiOra messages into wacrm. Channel question answered by the user: wacrm already sends through the official Meta WhatsApp Cloud API, no channel choice is needed. First-flow choice: immediate welcome only; follow-ups, stop-on-reply, and appointment recovery were not selected. Legacy-text access chosen: Coolify MCP token, not yet supplied.

L27: perfetto venivano mandati anche dei file in pdf puoi recupare anche quelli e rimettere tutto com'era?
Recover the PDF files sent by the legacy VendiOra automation and restore document delivery in the new wacrm flow, keeping the improved official Meta Cloud API architecture and rewritten copy already approved.

L48: Real Android Web Push verification passed through admin-only POST `/api/push/test`: attempted=4, delivered=1, removed=3 stale subscriptions, failed=0. The remaining Android subscription has last_success_at `2026-12-26T16:35:48Z`. No personal payload was sent. T5F2 is complete on Android; iPhone subscription exists but has not been delivery-tested. WhatsApp setup uses the existing Meta app with separate Cloud API credentials and `/api/whatsapp/webhook`.

L47: PWA deployed as `fsnhx4gb2c2vzbtkwlry8m9m`. Manifest returns standalone/display, icons and scope; `/sw.js` is JavaScript with no-store headers and the registration is active at root scope. Settings → Your profile shows PWA install guidance and Push controls. The agent browser reports PushManager=false, so subscription and real device delivery remain unverified on a phone. VAPID keys are set in Coolify build+runtime. T5F1 is deployed with migration 076 applied.

L46: T5F2 independent verification approved: 2405 full tests plus 29 probes, disposable-Postgres 077 twice with RLS/grants/cascades, no blockers. PWA manifest/icons/service worker safe same-origin clicks and no auth caching; subscription API no takeover; VAPID missing config safe; 404/410 cleanup; generic payload and lead push only after successful in-app alert. Added notificationclick navigate/focus fallback. Production `npm run build` passed after supplying placeholder env and clearing a corrupted .next persistence cache. VAPID public/private/subject written directly to Coolify without printing values. Apply 077 before deploy.

L45: T5F1 independent verification approved: 2353 full tests plus focused/probe tests, clean tsc/lint, disposable-Postgres 027+076 twice. Exactly-once owner/admin recipients, no agent/viewer/other account, no duplicate/race alerts, intake isolated from notification failure, cron/backfill alerts with segment automations off, correct contact links, assignment behavior unchanged, no phone/email/answers payload. Apply 076 before app deploy.

L44: T4I root cause observed in production: `email_precheck_duplicate` identified user `72ec90bc-2fb6-4f0f-9615-4567cbf1a2ef`. Its profile email was <REDACTED> while Auth email was <REDACTED>, in a personal account with 0 leads and 0 deals. Deleted that personal account and the incoherent Auth user (DELETE 1 each), preserving the CRM account and all leads. Gmail is now free for a fresh direct Create member; first successful creation/login remains to be confirmed.

L43: Cron deployed as `90df587`; Coolify task `wacrm-lead-reconcile` (`svqk6ytzpdnznw75gdcigpgr`) enabled every_minute with POST `{}` and x-cron-secret from the app environment. Manual execution `qirleshpeof8qphzydyhh9n0` returned success. Current Received leads table has 6 real leads, all ecommerce with deals. T4I user cleanup for <REDACTED> deleted 0 auth users, 0 identities and 0 profiles: no such account exists in this Supabase; the next real Create member attempt must be checked through the new duplicate-source logs.

L42: Cron reconciliation verification approved with no blockers: 2339 tests/probes, wrong/missing secrets fail before DB/Graph/body, admin behavior unchanged, valid cron uses only the env account, reruns duplicate-only, no automations or secret leaks. Advisory: scheduled ensureLeadDeal recreates a manually deleted deal within a minute; close/move deals instead of deleting. Scheduling remains.

L41: Live lead delivery follow-up: backfill found Meta received=6 vs CRM 4 and recovered 2 new leads. Page subscribed_apps alone is insufficient. Test-and-activate now also ensures the app-level `page`/`leadgen` subscription with the stored verify token and NEXT_PUBLIC_SITE_URL callback. Independent verification approved: 2325 tests/probes, no blockers. Added read-only sanitized GET `/api/meta/lead-ads/app-subscription` to inspect any existing callback before mutation, per verifier advisory. Live inspect then activate remains. Account duplicate investigation is separate T4I.

L40: Deployment `nd6jyahkswyvcsjo4tiqjuoa` finished. Settings → Team members now shows Create member beside Invite member. Live dialog verified with email, password, optional full name and Admin selected; copy explicitly says no invitation/confirmation email and immediate login. No real account was created by the agent because the user supplies the new credentials. T4H remains open only for the user's first real creation/login confirmation.

L39: Applied 074 to wacrm-test with synchronized per-UUID task execution: CREATE FUNCTION/ALTER FUNCTION/REVOKE/GRANT and prosecdef=true. Committed and pushed 9011e22, queued deployment `nd6jyahkswyvcsjo4tiqjuoa`. Native review START unavailable (`candidate-owner-preparation-failed`, no lineage/retry); independent code and disposable-DB verification passed. Temporary migration task removed after application.

L38: T4H code verification found no blockers: 2299 tests, clean typecheck/lint, admin guard/rate limit/validation, no existing-user attach, password-safe logs, atomic RPC and ordered compensation. Disposable-Postgres 074 probe then passed: fresh user attached as admin, profile moved, personal account deleted, authenticated EXECUTE denied, stale user rejected, owner rejected, repeat attach rejected. Live migration/deploy remains.

L37: T4F live closure: 075 application initially reported success but the function was unchanged because chunked writes raced. Reapplied synchronously; psql returned CREATE FUNCTION/ALTER FUNCTION/REVOKE and prosrc contains current_user. Backfill then returned duplicates=4 failed=0 twice. Received leads UI shows all four real contacts as ecommerce, each with its `Lead ecommerce · <name>` deal. No automation is configured and no WhatsApp send occurred. T4G live answer readback also passed for every contact.

L36: Migration 075 disposable-Postgres probe passed with LC_ALL=C: baseline 071 rejected the service_role repair; after 075 service_role changed segment/tags successfully, authenticated update failed, service_role form_id and answers changes failed, and an invalid segment failed the CHECK. Independent static review found no blockers; database behavior is now observed. 074/T4H remains a separate candidate.

L35: T4G live readback passed on all four real contacts: `/contacts/<id>` opens the detail and every stored form answer is visible. All four answer `voglio_partire_da_zero`, so ecommerce is correct for all current leads. Second backfill returned received=4 failed=4 and no repair. Root cause: 071 `prevent_lead_intake_identity_change` also blocks segment/tags changes. New migration 075 permits only service_role segment/tags route repair while keeping identity, attribution, answers, raw payload and timestamps immutable; focused migration tests RED then GREEN. Live application and rerun pending independent verification.

L34: T4G independent verification: S17 met, no blockers. Deep link works, all answers render with labels and attribution, account/contact filters and RLS preserved, no raw_payload values or raw-only keys requested. Focused 26 tests plus 6 probes; full suite 2260 tests; tsc clean; eslint has only baseline warnings plus ignored AppleDouble files. Approved for deploy and live browser readback. Advisories: Meta field keys may need humanization; nonexistent contact spinner is pre-existing; null lead_created_at sorting edge.

L33: Independent repair verification found no blockers: 2238 tests, focused 42 tests plus 8 probes, clean typecheck/lint. Approved second live backfill with duplicates=4, failed=0, all segments routed, four deals, no sends, and an idempotent rerun. It also found the same stored-config account issue for future webhook leads; parent added a RED test proving the matching stored account gets a deal without META_* env credentials, then fixed webhook pipelineFor by comparing LEAD_INTAKE_ACCOUNT_ID directly. Focused webhook suites: 64 tests passed. Real answer keys still need inspection before treating any lead as scale; default is ecommerce.

L32: Live backfill on form `1215680477458510`: first run received=4 ingested=4 rejected=0 failed=0; exact rerun received=4 duplicates=4 failed=0. Received-leads UI shows all four real contacts. Two gaps remain: every real lead is `unrouted` with no deal. The real form is absent from LEAD_FORM_ROUTES, and backfill derives the env account through readMetaLeadgenConfig, which returns null when credentials exist only in stored UI config (no META_PAGE_ACCESS_TOKEN env). Repair routing and deal creation for these existing intakes without any automation sends.

L31: T4F backfill implemented: admin-only POST `/api/meta/lead-ads/backfill` reads ACTIVE forms through the stored Page token, follows bounded cursor pagination, ingests through the standard idempotent path, and suppresses segment automation dispatch only for backfilled leads. Worker: 19 new tests, 2223 full-suite tests, TypeScript and ESLint clean. Independent verifier: S16/S5/S1 met in code, no blockers, 303 focused tests plus 17 scratch probes and 2223 full-suite tests passed. Approved for live `{}` run with failed=0, received<1000 per form, a duplicate-only rerun, and no automation or outbound-message creation. Live execution and UI readback remain.

L30: Coolify deployment `2g1ikhioha5epk3byrove11m` finished. The Lead Ads UI now shows "Test and activate". Authenticated `POST /api/meta/lead-ads/test` returned HTTP 200 `{"ok":true,"page":{"id":"1494272853775018","name":"Vendioraonline"},"subscribed":true}`. Future leadgen delivery is enabled. Historical leads still require backfill; no backfill has run yet. Native review START for bbf2f2b failed with `candidate-owner-preparation-failed`, lineage_created false, no retry; the independent verifier passed and nativeReviewOutcome=unavailable was recorded for the exact candidate.

L29: allora adesso invece sono arrivti dei lead a campagna ma non li vedo sul crm
Live diagnosis on wacrm-test: `/lead-ads` is connected to Page Vendioraonline and lists the real ACTIVE form `VENDIORA – Lead Qualification – V1` (`1215680477458510`), but Received leads contains only the two synthetic leads. The deployed UI still says "Test connection", proving the Page `subscribed_apps` fix from `78a36c9` is not deployed. Published `8085dac`, `78a36c9`, `1d192d5`, and `bbf2f2b` to the fork; queued Coolify deployment `2g1ikhioha5epk3byrove11m`. Logs also contained historical Supabase DNS failures and Meta graph_error entries; current health is HTTP 200.

L28: Legacy PDF investigation on `/tmp/crm-wa` at `1b3140b`: `wa-gateway/server.mjs` exposes `/send-document`, but no CRM code calls it; no `.pdf` assets exist in the branch. Contracts and quotes are print-ready HTML opened manually, not WhatsApp attachments. The user answered "te li do dopo": T5E waits for the real PDF files; no legacy send position can be inferred.
