import { normalizeLeadPayload, type NormalizedLead } from './intake';

// The form of a website, sent by the visitor's browser. A page can keep no
// secret, so what is trusted is the list of sites allowed to send: anything
// else here is what a stranger typed.

export const MAX_SITE_FORM_BYTES = 20 * 1024;
const MAX_ANSWERS = 30;
const MAX_TEXT = 1000;

/** LEAD_SITE_ORIGINS, comma separated: `https://acme.it, https://acme.com`. */
export function isSiteAllowed(
  origin: string,
  env: Record<string, string | undefined>
): boolean {
  const allowed = (env.LEAD_SITE_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim().replace(/\/$/, ''));
  return origin !== '' && allowed.includes(origin);
}

type Dict = Record<string, unknown>;
const text = (value: unknown) =>
  typeof value === 'string' ? value.trim().slice(0, MAX_TEXT) : undefined;

/**
 * A lead out of what the page sent. Only the fields named here are read, so
 * nobody can pass for another form or bring in a lead id. The questions are
 * the page's own, as `answers: [{ question, answer }]`.
 *
 * The same answers sent twice in a day are a double click. On another day,
 * they are somebody who asks again.
 */
export function parseSiteForm(
  body: Dict,
  origin: string,
  now = new Date()
): NormalizedLead {
  const asked = Array.isArray(body.answers)
    ? body.answers.slice(0, MAX_ANSWERS)
    : [];
  const lead = normalizeLeadPayload({
    form_id: new URL(origin).hostname,
    form_name: text(body.form),
    campaign_name: text(body.campaign),
    adset_name: text(body.adset),
    ad_name: text(body.ad),
    answers: [
      { question: 'full_name', answer: text(body.name) },
      { question: 'phone_number', answer: text(body.phone) },
      { question: 'email', answer: text(body.email) },
      ...asked.map((item) => {
        const { question, answer } = (item ?? {}) as Dict;
        return { question: text(question), answer: text(answer) };
      }),
    ],
  });
  return {
    ...lead,
    externalId: `${lead.externalId}:${now.toISOString().slice(0, 10)}`,
    rawPayload: body,
  };
}
