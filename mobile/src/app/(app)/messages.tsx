// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /messages — the Messages destination of the AppHeader control (§40): the
 * user-facing view over the durable message system (delivery activity,
 * delivery health, the manual payment-details send and the message job
 * history). The screen implementation lives in the messaging feature
 * (features/messaging/MessagingScreen.tsx); this route module is the
 * URL-addressable shell entry.
 */
import { MessagingScreen } from '@/features/messaging/MessagingScreen'

export default function MessagesRoute() {
  return <MessagingScreen />
}
