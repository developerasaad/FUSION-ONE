// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * Messaging cache identities — the MOBILE mirror of the web target's
 * key families (web/src/features/messaging/queries.ts), spelled EXACTLY the
 * same so the cache-identity contract is identical across targets.
 *
 * The ['messaging'] family covers the backend-driven reads (overview /
 * settings / jobs / payment-details / reminder); the per-job detail and the
 * per-business-object jobs-ref rows live under ['messaging','job',…] and
 * ['message','jobs-ref',…] respectively — the same split spelling the web
 * module established. The family prefixes (MESSAGING_FAMILY_KEY /
 * MESSAGE_FAMILY_KEY) are the invalidation + protected-cache targets.
 */

/** The messaging family prefix (every backend-driven messaging read). */
export const MESSAGING_FAMILY_KEY = ['messaging'] as const

/** The per-object jobs-ref family prefix (the durable status strips). */
export const MESSAGE_FAMILY_KEY = ['message'] as const

export const messagingKeys = {
  overview: [...MESSAGING_FAMILY_KEY, 'overview'] as const,
  settings: [...MESSAGING_FAMILY_KEY, 'settings'] as const,
  jobs: (filter: { statuses?: readonly string[] }) =>
    [...MESSAGING_FAMILY_KEY, 'jobs', filter] as const,
  paymentDetails: [...MESSAGING_FAMILY_KEY, 'payment-details'] as const,
  reminder: (saleId: string) => [...MESSAGING_FAMILY_KEY, 'reminder', saleId] as const,
}

export const messageKeys = {
  job: (jobId: string) => [...MESSAGING_FAMILY_KEY, 'job', jobId] as const,
  /** Per-business-object job rows (durable status strips). */
  jobsForRef: (refType: string, refId: string) =>
    [...MESSAGE_FAMILY_KEY, 'jobs-ref', refType, refId] as const,
}
