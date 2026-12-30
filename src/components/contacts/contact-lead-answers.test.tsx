import { describe, it, expect } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import messages from '@app-messages'

import { LEAD_INTAKE_DISPLAY_SELECT, type LeadIntakeDisplay } from '@/lib/leads/intake-display'
import { LeadIntakeAnswersList, fetchContactLeadIntakes } from './contact-lead-answers'

function render(intakes: LeadIntakeDisplay[], error = false) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <LeadIntakeAnswersList intakes={intakes} error={error} />
    </NextIntlClientProvider>,
  )
}

const newest: LeadIntakeDisplay = {
  id: 'intake-2',
  formId: '702',
  formName: 'Ecommerce form',
  campaign: 'Synthetic Campaign',
  adset: 'Synthetic Adset',
  ad: 'Synthetic Ad',
  segment: 'ecommerce',
  submittedAt: '2026-02-20T09:30:00.000Z',
  answers: [
    { key: 'full_name', label: 'full_name', value: 'Mario Finto' },
    { key: 'qual_e_il_tuo_budget', label: 'Qual è il tuo budget?', value: 'Più di 5.000 € <b>' },
    { key: 'quando_vorresti_iniziare', label: 'quando_vorresti_iniziare?', value: 'il_prima_possibile.' },
  ],
}

const older: LeadIntakeDisplay = {
  id: 'intake-1',
  formId: '701',
  formName: null,
  campaign: null,
  adset: null,
  ad: null,
  segment: 'sito',
  submittedAt: '2026-01-15T10:00:00.000Z',
  answers: [],
}

describe('LeadIntakeAnswersList', () => {
  it('shows every submission in the given order with attribution and all answers', () => {
    const html = render([newest, older])

    expect(html).toContain('Lead form answers')
    expect(html).toContain('Ecommerce form')
    expect(html).toContain('Form ID 702')
    expect(html).toContain('Campaign')
    expect(html).toContain('Synthetic Campaign')
    expect(html).toContain('Ad set')
    expect(html).toContain('Synthetic Adset')
    expect(html).toContain('Synthetic Ad')
    expect(html).toContain('Submitted')
    expect(html).toContain('Feb 20, 2026')
    expect(html).toContain('ecommerce')
    expect(html).toMatch(/>Name<\/dt>.*Mario Finto/)
    expect(html).toContain('Quando vorresti iniziare?')
    expect(html).toContain('Il prima possibile.')
    expect(html).not.toMatch(/full_name|il_prima_possibile/)
    expect(html).toContain('Qual è il tuo budget?')
    expect(html).toContain('Più di 5.000 € &lt;b&gt;')
    expect(html.indexOf('Ecommerce form')).toBeLessThan(html.indexOf('Form ID 701'))
  })

  it('shows the form id when there is no form name, omits missing attribution, and an empty state', () => {
    const html = render([older])

    expect(html).toContain('Form ID 701')
    expect(html).toContain('Jan 15, 2026')
    expect(html).toContain('sito')
    expect(html).not.toContain('Campaign')
    expect(html).not.toContain('Ad set')
    expect(html).toContain('This submission has no stored answers.')
  })

  it('shows a load error', () => {
    expect(render([], true)).toContain('Could not load the lead form answers.')
  })

  it('renders nothing for a contact without lead submissions', () => {
    expect(render([])).toBe('')
  })
})

describe('fetchContactLeadIntakes', () => {
  function fakeClient(result: { data: unknown; error: unknown }) {
    const calls: unknown[][] = []
    const builder: Record<string, unknown> = {}
    for (const m of ['select', 'eq', 'order', 'limit']) {
      builder[m] = (...args: unknown[]) => {
        calls.push([m, ...args])
        return builder
      }
    }
    builder.then = (resolve: (v: unknown) => unknown) => resolve(result)
    const client = {
      from: (table: string) => {
        calls.push(['from', table])
        return builder
      },
    }
    return { client, calls }
  }

  it('queries only this contact in this account, newest first, with display columns only', async () => {
    const { client, calls } = fakeClient({
      data: [
        {
          id: 'intake-2',
          form_id: '702',
          form_name: 'Ecommerce form',
          segment: 'ecommerce',
          answers: { budget: '5k' },
          lead_created_at: '2026-02-20T09:30:00.000Z',
          created_at: '2026-02-20T09:30:01.000Z',
          fd_label_0: 'Budget?',
        },
      ],
      error: null,
    })

    const result = await fetchContactLeadIntakes(client as never, 'contact-1', 'account-1')

    expect(calls).toEqual([
      ['from', 'lead_intakes'],
      ['select', LEAD_INTAKE_DISPLAY_SELECT],
      ['eq', 'contact_id', 'contact-1'],
      ['eq', 'account_id', 'account-1'],
      ['order', 'lead_created_at', { ascending: false, nullsFirst: false }],
      ['order', 'created_at', { ascending: false }],
      ['limit', 50],
    ])
    expect(result.error).toBe(false)
    expect(result.intakes).toHaveLength(1)
    expect(result.intakes[0].answers).toEqual([{ key: 'budget', label: 'Budget?', value: '5k' }])
  })

  it('reports an error without rows when the query fails', async () => {
    const { client } = fakeClient({ data: null, error: { message: 'denied' } })
    const result = await fetchContactLeadIntakes(client as never, 'contact-1', 'account-1')
    expect(result).toEqual({ intakes: [], error: true })
  })
})
