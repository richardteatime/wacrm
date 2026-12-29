# VendiOra welcome and qualification

This document describes the VendiOra acquisition messages ported to wacrm.
The legacy implementation was read from the `auto-crm` repository, branch
`wa-gateway`, especially `src/lib/vendiora/bot.ts` and
`src/lib/vendiora/types.ts`.

The legacy bot sent a greeting, asked four questions one at a time, saved
free-text answers, sent a booking link, and handed the conversation to a
person. It used a Baileys QR gateway. wacrm uses only the official Meta
WhatsApp Cloud API; the gateway and its code are not ported.

## Message flow

1. A new lead receives a segment tag during intake (`segment:ecommerce` or
   `segment:scale`). The intake dispatches `tag_added` for that tag only.
2. An active automation attached to that tag sends the approved Meta
   welcome template. A segment without such an automation sends nothing;
   in particular, `sito` has no automatic WhatsApp welcome.
3. When the lead replies, the active `vendiora_qualifica` flow starts on
   `first_inbound_message` and asks four questions.
4. The flow stores `prodotto`, `esperienza`, `budget`, and `tempistiche`.
   Budget is selected with buttons; the selected reply id is captured in
   `vars.budget`.
5. The closing message contains the booking link. Replace the literal
   `{{booking_link}}` placeholder in the cloned draft before activation.
6. The handoff node passes the conversation to a person and includes the
   captured answers in its internal note.

The flow is available in the flow template gallery as **VendiOra
qualification**. Clone it as a draft, review the copy, set the real booking
link, then activate it.

## Meta welcome templates

These bodies must be submitted to Meta and approved before the welcome
automations can send them. `{{1}}` is the lead's first name: put
`{{ contact.first_name }}` in it in the automation. The STOP line is part
of the opt-out wording: from then on the CRM writes nothing more to that
contact (see Settings → Automatic messages for an optional goodbye).

### `vendiora_benvenuto_ecommerce`

Suggested category: `UTILITY` if Meta accepts the lead's explicit form
submission as the basis for the message; otherwise use `MARKETING`.
Language: Italian.

```text
Ciao {{1}}! 👋 Sono l'assistente di VendiOra. Ho ricevuto la tua richiesta per il percorso *Store Shopify in 7 giorni + coach per 90 giorni*.

Ti faccio 4 domande veloci, così arriviamo alla call già preparati. Rispondi qui sotto per iniziare. Se non vuoi più messaggi, scrivi STOP.
```

### `vendiora_benvenuto_scale`

Suggested category and language: same as above.

```text
Ciao {{1}}! 👋 Sono l'assistente di VendiOra. Ho ricevuto la tua richiesta: lavoriamo proprio con chi ha già uno store ma vende poco.

Ti faccio 4 domande veloci per capire dove si blocca la crescita. Rispondi qui sotto per iniziare. Se non vuoi più messaggi, scrivi STOP.
```

## Qualification copy

The gallery template uses these customer-facing Italian strings:

1. *Prodotto:* `Ottimo, partiamo. *Cosa vendi o cosa vorresti vendere?* Due righe bastano: prodotto, a chi si rivolge, a che punto sei.`
2. *Esperienza:* `*Hai già venduto online?* Anche solo qualche ordine conta.`
3. *Budget:* `*Quanto puoi investire per partire*, tra percorso e pubblicità?` with buttons `Meno di 2.000 €`, `2.000–5.000 €`, and `Oltre 5.000 €`.
4. *Tempistiche:* `*Entro quando vorresti essere online?*`
5. *Chiusura:* `Perfetto, ho tutto. Il prossimo passo è una *call conoscitiva gratuita* con Leonardo: vediamo se e come possiamo aiutarti, senza impegno. Prenota qui 👉 {{booking_link}}` followed by `Se preferisci, scrivimi quando sei libero e ti ricontattiamo noi.`

## Historical lead recovery

If leads were submitted while the Page was not subscribed to `leadgen`, an
admin can recover them with `POST /api/meta/lead-ads/backfill` and an empty
JSON body `{}`. The endpoint reads every ACTIVE form on the saved Page,
normalizes and ingests each lead through the standard idempotent intake,
and creates the matching tags and pipeline deal. Only a lead who filled
in the form within the last hour gets the segment welcome; older ones are
recorded in silence.

The same endpoint, called every minute with the `x-cron-secret` header,
brings in new leads where Meta does not call the webhook: they are
welcomed as if it had.

After running it, require `failed: 0` and no form with `received: 1000`
(the paging cap). Run it a second time and confirm every lead is a
duplicate and no outbound message or automation run was created.

## Activation checklist

- Submit both welcome templates to Meta and wait for approval.
- Create one `tag_added` automation per segment tag, with one
  `send_template` step selecting that segment's approved template.
- Do not create a welcome automation for `segment:sito`.
- Clone `vendiora_qualifica` from the flow gallery, replace
  `{{booking_link}}`, and activate the flow.
- STOP ends timed follow-ups by itself. In an automation with wait steps,
  guard the ones after a wait with a condition on the tag of a booked call
  (`lead:booked`, or `Chiamata fissata` when the app runs in Italian);
  the follow-ups of the AI agent already stop on a booked call and on a
  closed deal.
- Test with synthetic leads and mocked or test-number Meta sends first.
  Verify that exact intake retries do not send a second welcome.

No legacy VendiOra production endpoint or database is changed by this
setup.
