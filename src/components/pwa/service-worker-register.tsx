'use client';

import { useEffect } from 'react';

import { syncExistingSubscription } from './push-client';

/**
 * Registers /sw.js once per page load and re-syncs an existing push
 * subscription with the server. Renders nothing. The worker has no
 * fetch handler, so registering it never changes how pages load.
 */
export function ServiceWorkerRegister() {
  useEffect(() => {
    void syncExistingSubscription();
  }, []);
  return null;
}
