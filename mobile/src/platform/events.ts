// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * The mobile platform's event bus — the target-agnostic replacement for the
 * web's window CustomEvents. The session-expiry notification and the
 * login-handover notification travel through this tiny emitter on BOTH
 * mobile targets (native Android and the Expo web verification target);
 * nothing here touches window/document, so the same module serves every
 * runtime.
 */

type Handler = (detail?: unknown) => void

const handlers = new Map<string, Set<Handler>>()

export function subscribeEvent(name: string, handler: Handler): () => void {
  let set = handlers.get(name)
  if (!set) {
    set = new Set()
    handlers.set(name, set)
  }
  set.add(handler)
  return () => {
    set!.delete(handler)
  }
}

export function publishEvent(name: string, detail?: unknown): void {
  const set = handlers.get(name)
  if (!set) return
  for (const handler of set) {
    handler(detail)
  }
}
