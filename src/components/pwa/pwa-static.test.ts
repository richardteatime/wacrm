import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { describe, expect, it, vi } from 'vitest'

import manifest from '@/app/manifest'

const root = process.cwd()

function pngSize(path: string): { width: number; height: number } {
  const buf = readFileSync(path)
  expect(buf.subarray(1, 4).toString('ascii')).toBe('PNG')
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

describe('web app manifest', () => {
  it('is installable: standalone, root start_url/scope, 192 and 512 PNG icons on disk', () => {
    const m = manifest()
    expect(m.name).toBeTruthy()
    expect(m.short_name).toBeTruthy()
    expect(m.display).toBe('standalone')
    expect(m.start_url).toBe('/dashboard')
    expect(m.scope).toBe('/')
    const icons = m.icons ?? []
    for (const size of [192, 512]) {
      const icon = icons.find((i) => i.sizes === `${size}x${size}` && i.purpose !== 'maskable')
      expect(icon, `${size} icon`).toBeDefined()
      expect(icon!.type).toBe('image/png')
      const file = join(root, 'public', icon!.src)
      expect(existsSync(file)).toBe(true)
      expect(pngSize(file)).toEqual({ width: size, height: size })
    }
  })
})

type Listener = (event: Record<string, unknown>) => void

function loadServiceWorker() {
  const source = readFileSync(join(root, 'public', 'sw.js'), 'utf8')
  const listeners = new Map<string, Listener>()
  const showNotification = vi.fn(async () => {})
  const openWindow = vi.fn(async () => null)
  const focus = vi.fn(async () => undefined)
  const navigate = vi.fn(async () => undefined)
  const windows: Array<{ url: string; focus: typeof focus; navigate: typeof navigate }> = []
  const self = {
    location: { origin: 'https://crm.example' },
    registration: { showNotification },
    clients: { matchAll: vi.fn(async () => windows), openWindow },
    addEventListener: (type: string, fn: Listener) => listeners.set(type, fn),
    skipWaiting: vi.fn(),
  }
  runInNewContext(source, { self, URL, console })
  const dispatch = async (type: string, event: Record<string, unknown>) => {
    const pending: Promise<unknown>[] = []
    listeners.get(type)!({ ...event, waitUntil: (p: Promise<unknown>) => pending.push(p) })
    await Promise.all(pending)
  }
  return { source, listeners, showNotification, openWindow, focus, navigate, windows, dispatch }
}

describe('public/sw.js', () => {
  it('registers push and notificationclick handlers and never caches (no fetch handler, no Cache API)', () => {
    const sw = loadServiceWorker()
    expect(sw.listeners.has('push')).toBe(true)
    expect(sw.listeners.has('notificationclick')).toBe(true)
    expect(sw.listeners.has('fetch')).toBe(false)
    expect(sw.source).not.toMatch(/\bcaches\b/)
  })

  it('shows a notification from the push payload with a relative URL in data', async () => {
    const sw = loadServiceWorker()
    await sw.dispatch('push', {
      data: { json: () => ({ title: 'New lead received', body: 'Open wacrm', url: '/notifications', tag: 't' }) },
    })
    expect(sw.showNotification).toHaveBeenCalledTimes(1)
    const [title, options] = sw.showNotification.mock.calls[0] as unknown as [string, { body: string; data: { url: string } }]
    expect(title).toBe('New lead received')
    expect(options.body).toBe('Open wacrm')
    expect(options.data.url).toBe('/notifications')
  })

  it('falls back to a generic notification when the payload is missing or not JSON', async () => {
    const sw = loadServiceWorker()
    await sw.dispatch('push', { data: { json: () => { throw new Error('bad') } } })
    await sw.dispatch('push', {})
    expect(sw.showNotification).toHaveBeenCalledTimes(2)
    const [title, options] = sw.showNotification.mock.calls[0] as unknown as [string, { data: { url: string } }]
    expect(title).toBe('wacrm')
    expect(options.data.url).toBe('/notifications')
  })

  it.each([
    ['https://evil.example/phish'],
    ['//evil.example/phish'],
    ['/\\evil.example'],
    ['javascript:alert(1)'],
    [''],
  ])('opens only same-origin relative URLs on click (rejects %s)', async (url) => {
    const sw = loadServiceWorker()
    const close = vi.fn()
    await sw.dispatch('notificationclick', { notification: { close, data: { url } } })
    expect(close).toHaveBeenCalled()
    expect(sw.openWindow).toHaveBeenCalledWith('https://crm.example/notifications')
  })

  it('opens the relative URL from the notification', async () => {
    const sw = loadServiceWorker()
    await sw.dispatch('notificationclick', {
      notification: { close: vi.fn(), data: { url: '/contacts/abc?tab=1' } },
    })
    expect(sw.openWindow).toHaveBeenCalledWith('https://crm.example/contacts/abc?tab=1')
  })

  it('focuses and navigates an existing app window instead of opening a new one', async () => {
    const sw = loadServiceWorker()
    sw.windows.push({ url: 'https://crm.example/dashboard', focus: sw.focus, navigate: sw.navigate })
    await sw.dispatch('notificationclick', {
      notification: { close: vi.fn(), data: { url: '/notifications' } },
    })
    expect(sw.navigate).toHaveBeenCalledWith('https://crm.example/notifications')
    expect(sw.focus).toHaveBeenCalled()
    expect(sw.openWindow).not.toHaveBeenCalled()
  })
})

describe('serving rules', () => {
  it('serves /sw.js as JavaScript with no-cache headers', async () => {
    const { default: config } = await import('../../../next.config')
    const rules = await config.headers!()
    const swRules = rules.filter((r) => r.source === '/sw.js')
    expect(swRules).toHaveLength(1)
    const headers = Object.fromEntries(swRules[0].headers.map((h) => [h.key, h.value]))
    expect(headers['Content-Type']).toBe('application/javascript; charset=utf-8')
    expect(headers['Cache-Control']).toBe('no-cache, no-store, must-revalidate')
    // The sw rule must come after the generic cache rule so it wins.
    const generic = rules.findIndex((r) => r.headers.some((h) => h.key === 'Cache-Control' && h.value === 'private, no-store'))
    expect(rules.indexOf(swRules[0])).toBeGreaterThan(generic)
  })

  it('excludes the service worker, manifest and icons from the auth middleware', async () => {
    const { config } = await import('@/middleware')
    const matcher = new RegExp(`^${config.matcher[0]}$`)
    for (const path of ['/sw.js', '/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon', '/apple-icon']) {
      expect(matcher.test(path), path).toBe(false)
    }
    for (const path of ['/dashboard', '/settings', '/api/push/subscribe', '/iconography']) {
      expect(matcher.test(path), path).toBe(true)
    }
  })
})
