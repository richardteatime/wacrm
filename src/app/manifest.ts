import type { MetadataRoute } from 'next'
import { appLocale, getT } from '@/lib/i18n/translate'

// Web app manifest — makes wacrm installable ("Add to Home Screen" /
// "Install app") so Web Push works on phones, including iOS 16.4+ which
// only delivers push to home-screen apps. Served at
// /manifest.webmanifest and linked automatically by Next.js.
//
// Icons live in public/ (full-bleed brand square with the glyph inside
// the maskable safe zone, so the same files serve both purposes).

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: '/',
    name: 'wacrm',
    short_name: 'wacrm',
    description: getT('Metadata')('description'),
    lang: appLocale(),
    start_url: '/dashboard',
    scope: '/',
    display: 'standalone',
    orientation: 'portrait',
    background_color: '#020617',
    theme_color: '#020617',
    icons: [
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'any' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'any' },
      { src: '/icon-192.png', sizes: '192x192', type: 'image/png', purpose: 'maskable' },
      { src: '/icon-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
    ],
  }
}
