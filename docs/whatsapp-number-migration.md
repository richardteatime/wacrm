# Official same-number WhatsApp migration assessment

## Current constraint

The existing number is registered in personal WhatsApp Messenger. Existing conversations must not be lost. No account deletion, number registration, deregistration, or onboarding is allowed before an explicit approved strategy.

## Officially documented path

A possible official path exists:

1. Migrate Messenger to WhatsApp Business App on the same phone and number.
2. Onboard the Business App number through a Solution Partner or Tech Provider that supports Business App number onboarding.
3. Use Business App + Cloud API coexistence and explicitly request history synchronization.

Meta documents Messenger-to-Business-App migration with chat history and media. It recommends backing up first. WhatsApp-only contacts should be saved to the phone address book before migration.

The direct self-hosted Cloud API setup is not documented as enabling coexistence. The official Business App onboarding flow requires a Solution Partner or Tech Provider and Embedded Signup.

## History limitations

Preserved in the Business App does not mean fully copied to wacrm.

Official coexistence documentation limits history synchronization to:

- one-to-one messages from the most recent 180 days;
- no groups;
- media IDs only for messages from the most recent 14 days;
- a one-time contacts/history synchronization started within 24 hours of onboarding;
- user consent in the Business App and the app remaining available during synchronization.

Older messages and groups may remain in the Business App but are not delivered into wacrm. VendiOra/Appwrite history requires a separate export/import plan.

Official documentation does not explicitly prove that every message originally created in Messenger becomes eligible for API history synchronization after the Business App migration. That remains an assumption to validate with the selected partner before onboarding.

## Safety requirements before any change

- Create and verify a Messenger backup.
- Export critical conversations separately where appropriate.
- Save WhatsApp-only contacts to the phone address book.
- Select a partner that officially supports Business App number onboarding.
- Confirm eligibility and history behavior with the partner/Meta in writing.
- Keep the existing number out of all test Cloud API registrations.
- Prepare and verify webhook receivers before starting the one-time 24-hour synchronization window.
- Do not delete the WhatsApp account or use the standard Cloud API number-registration path.

## Official sources

- Messenger to Business App migration: https://faq.whatsapp.com/665643701880397/?cms_platform=android
- Business App setup and migration steps: https://faq.whatsapp.com/3059780464322392/?cms_platform=android
- Business App onboarding and coexistence: https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users
- Existing-number migration through a supported partner: https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/migrate-existing-whatsapp-number-to-a-business-account
- Tech Provider requirements: https://developers.facebook.com/documentation/business-messaging/whatsapp/solution-providers/get-started-for-tech-providers
- Standard Cloud API migration warning: https://developers.facebook.com/docs/whatsapp/cloud-api/get-started/migrate-existing-whatsapp-number-to-a-business-account/

## Decision gate

Approved operation requires either:

- a supported coexistence partner and acceptance of the API history limits; or
- a separate Cloud API number while the existing Messenger number remains untouched.

Until one option is explicitly selected, no WhatsApp number changes are authorized.
