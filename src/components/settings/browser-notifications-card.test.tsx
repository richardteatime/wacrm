import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { NextIntlClientProvider } from 'next-intl'
import messages from '@app-messages'

import { BrowserNotificationsCard, PushControls, type PushControlsProps } from './browser-notifications-card'

const copy = messages.Settings.browserNotifications.push

// renderToStaticMarkup HTML-escapes quotes in text nodes.
const esc = (text: string) => text.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/'/g, '&#x27;')

function wrap(node: React.ReactNode) {
  return renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {node}
    </NextIntlClientProvider>,
  )
}

function renderControls(props: Partial<PushControlsProps> = {}) {
  return wrap(
    <PushControls
      state="unsubscribed"
      busy={false}
      platform={{ isIOS: false, isStandalone: false }}
      onSubscribe={() => {}}
      onUnsubscribe={() => {}}
      {...props}
    />,
  )
}

describe('BrowserNotificationsCard (SSR)', () => {
  it('renders the existing card plus the phone push section', () => {
    const html = wrap(<BrowserNotificationsCard />)
    expect(html).toContain(messages.Settings.browserNotifications.title)
    expect(html).toContain(copy.title)
    expect(html).toContain(copy.privacy)
  })
})

describe('PushControls', () => {
  it('offers an enable button that asks permission only on tap', () => {
    const html = renderControls()
    expect(html).toContain(copy.enable)
    expect(html).toContain(copy.permissionOnTap)
    expect(html).not.toContain(copy.disable)
  })

  it('shows the enabled status and a disable button when subscribed', () => {
    const html = renderControls({ state: 'subscribed' })
    expect(html).toContain(copy.statusSubscribed)
    expect(html).toContain(copy.disable)
    expect(html).not.toContain(copy.enable)
  })

  it('explains iOS 16.4+ Add to Home Screen when not installed on iPhone', () => {
    const html = renderControls({ state: 'unsupported', platform: { isIOS: true, isStandalone: false } })
    expect(html).toContain(esc(copy.iosInstall))
    expect(copy.iosInstall).toContain('16.4')
    expect(copy.iosInstall).toContain('Add to Home Screen')
    expect(html).toContain(copy.iosNeedsInstall)
    expect(html).not.toContain(copy.enable)
  })

  it('hides install guidance once running as an installed app', () => {
    const html = renderControls({ platform: { isIOS: true, isStandalone: true } })
    expect(html).not.toContain(esc(copy.iosInstall))
    expect(html).not.toContain(esc(copy.installHint))
    expect(html).toContain(copy.enable)
  })

  it('shows generic install guidance on other platforms', () => {
    const html = renderControls()
    expect(html).toContain(esc(copy.installHint))
  })

  it('reports missing server configuration without offering subscribe', () => {
    const html = renderControls({ state: 'not_configured' })
    expect(html).toContain(copy.notConfigured)
    expect(html).not.toContain(copy.enable)
  })

  it('reports a blocked permission', () => {
    const html = renderControls({ state: 'denied' })
    expect(html).toContain(copy.denied)
    expect(html).not.toContain(copy.enable)
  })

  it('disables the action while busy', () => {
    const html = renderControls({ busy: true })
    const button = (html.match(/<button[^>]*>/g) ?? [])[0]
    expect(button).toContain('disabled=""')
  })
})
