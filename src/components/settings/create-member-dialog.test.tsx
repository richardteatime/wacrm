import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import messages from '@app-messages'

import {
  CreateMemberForm,
  validateCreateMemberInput,
  type CreateMemberFormState,
} from './create-member-dialog'

const base: CreateMemberFormState = {
  email: '',
  password: '',
  fullName: '',
  role: 'agent',
}

function render(props: Partial<Parameters<typeof CreateMemberForm>[0]> = {}) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <CreateMemberForm
        value={base}
        onChange={() => {}}
        submitting={false}
        error={null}
        {...props}
      />
    </NextIntlClientProvider>,
  )
}

const copy = messages.Settings.createMember

describe('CreateMemberForm', () => {
  it('renders email, password, name and role fields with the no-email notice', () => {
    const html = render()
    expect(html).toContain(copy.emailLabel)
    expect(html).toContain(copy.passwordLabel)
    expect(html).toContain(copy.fullNameLabel)
    expect(html).toContain(copy.roleLabel)
    expect(html).toContain(copy.noEmailNotice)
    expect(html).toContain('type="email"')
    expect(html).toContain('type="password"')
    expect(html).toContain('autoComplete="new-password"')
  })

  it('shows an inline error and disables inputs while submitting', () => {
    const html = render({ error: 'Email already in use', submitting: true })
    expect(html).toContain('role="alert"')
    expect(html).toContain('Email already in use')
    const inputs = html.match(/<input[^>]*>/g) ?? []
    const emailInput = inputs.find((tag) => tag.includes('type="email"'))
    const passwordInput = inputs.find((tag) => tag.includes('type="password"'))
    expect(emailInput).toContain('disabled=""')
    expect(passwordInput).toContain('disabled=""')
    expect(passwordInput).toContain('value=""')
  })
})

describe('validateCreateMemberInput', () => {
  it('accepts a valid input and normalizes the email and name', () => {
    expect(
      validateCreateMemberInput({
        email: '  New@Example.COM ',
        password: 'long-enough-pass',
        fullName: '  Mario ',
        role: 'viewer',
      }),
    ).toEqual({
      ok: true,
      payload: {
        email: 'new@example.com',
        password: 'long-enough-pass',
        fullName: 'Mario',
        role: 'viewer',
      },
    })
  })

  it.each([
    [{ ...base, email: 'nope', password: 'long-enough-pass' }, 'emailInvalid'],
    [{ ...base, email: 'a@b.co', password: 'short' }, 'passwordTooShort'],
    [{ ...base, email: 'a@b.co', password: 'long-enough-pass', fullName: 'x'.repeat(121) }, 'fullNameTooLong'],
  ])('rejects invalid input with a translation key', (input, key) => {
    expect(validateCreateMemberInput(input)).toEqual({ ok: false, errorKey: key })
  })
})
