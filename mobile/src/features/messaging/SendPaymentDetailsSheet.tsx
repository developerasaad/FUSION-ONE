// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * SendPaymentDetailsSheet — the owner's manual "Send payment details" flow
 * on the messaging surface (the mobile counterpart of the web target's
 * SendPaymentDetailsButton, lifted into a party picker sheet because the
 * web button renders on per-party surfaces the mobile app reaches from the
 * party detail; here the ONE manual-send entry targets a party chosen from
 * the ranked search).
 *
 * The backend is the sole authority: it resolves the party's CURRENT phone,
 * applies the 24-hour duplicate rule and the WhatsApp customer-service-
 * window policy. The sheet reports the truthful outcome of the REQUEST:
 * `created` only means the durable intent was queued (neutral feedback,
 * never a delivery claim — the terminal outcome arrives asynchronously
 * through the manual-send layer's observation); `suppressed` is an
 * immediate informational answer: nothing was queued.
 */
import { useState } from 'react'
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'

import { useDebouncedValue } from '@/features/use-debounced-value'
import { usePartySearch } from '@/features/parties/api'
import { alertDialog } from '@/platform/confirm'
import { Field, ModalSheet, Skeleton } from '@/ui'
import { withAlpha } from '@/ui/color'
import { BORDER, FONT, RADIUS, SPACE, SURFACE_BACKGROUND, TEXT_PRIMARY, TEXT_SECONDARY, TEXT_DISABLED } from '@/theme/tokens'
import { useManualMessageSend, friendlySendFailure } from './use-manual-send'
import { useSendPaymentDetails } from './queries'

export interface SendPaymentDetailsSheetProps {
  visible: boolean
  onClose: () => void
}

export function SendPaymentDetailsSheet({ visible, onClose }: SendPaymentDetailsSheetProps) {
  const [search, setSearch] = useState('')
  const debounced = useDebouncedValue(search, 250)
  const searchQuery = usePartySearch(debounced, visible && debounced.trim().length > 0)
  const sendMutation = useSendPaymentDetails()
  const detailsSend = useManualMessageSend('Payment details')
  const [sending, setSending] = useState(false)

  const options = searchQuery.data ?? []

  const send = async (partyId: string, partyName: string) => {
    if (sending) return
    setSending(true)
    try {
      // created → jobId: the observation layer owns the truthful terminal
      // outcome; suppressed → nothing was queued, answered immediately
      // with the last-sent time (the web button's exact copy).
      const result = await detailsSend.send(() => sendMutation.mutateAsync(partyId))
      if (result.outcome === 'suppressed') {
        alertDialog({
          title: 'Already sent within 24 hours',
          message:
            result.lastSentAt != null
              ? `Payment details were last sent ${new Date(result.lastSentAt).toLocaleString()}. (${partyName})`
              : `Payment details were already sent to ${partyName} within the last 24 hours.`,
        })
      }
      onClose()
    } catch (cause) {
      // Product-level feedback only (mandate §35): known messaging codes
      // get their friendly text; anything else uses the safe wording.
      alertDialog({
        title: 'Payment details not sent',
        message: friendlySendFailure(cause, 'Unable to send payment details.'),
      })
    } finally {
      setSending(false)
    }
  }

  return (
    <ModalSheet visible={visible} onClose={onClose}>
      <Text accessibilityRole="header" style={styles.title}>
        Send payment details
      </Text>
      <Text style={styles.subtitle}>
        The party receives one WhatsApp message with the payment QR, the UPI ID and their
        outstanding invoices. The backend applies the 24-hour duplicate rule.
      </Text>

      <Field
        label="Find a party"
        value={search}
        onChangeText={setSearch}
        placeholder="Search by name or phone"
        keyboardType="default"
        autoCapitalize="none"
        autoCorrect={false}
        hint="Type at least one character to search."
      />

      <View style={styles.listBlock}>
        {search.trim().length === 0 ? (
          <Text style={styles.stateLine}>Start typing to find the party to send to.</Text>
        ) : searchQuery.isPending ? (
          <View style={styles.skeletonRows} accessibilityLabel="Searching parties">
            <Skeleton height={44} />
            <Skeleton height={44} />
          </View>
        ) : searchQuery.isError ? (
          <Text style={styles.stateLine}>Couldn&apos;t search parties. Try again.</Text>
        ) : options.length === 0 ? (
          <Text style={styles.stateLine}>No parties match this search.</Text>
        ) : (
          <ScrollView style={styles.list} contentContainerStyle={styles.listContent}>
            {options.map((party) => (
              <Pressable
                key={party.id}
                accessibilityRole="button"
                accessibilityLabel={`Send payment details to ${party.name}`}
                disabled={sending}
                onPress={() => void send(party.id, party.name)}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              >
                <View style={styles.rowText}>
                  <Text numberOfLines={1} style={styles.rowTitle}>
                    {party.name}
                  </Text>
                  {party.number != null && party.number.length > 0 ? (
                    <Text numberOfLines={1} style={styles.rowNumber}>
                      {party.number}
                    </Text>
                  ) : null}
                </View>
              </Pressable>
            ))}
          </ScrollView>
        )}
      </View>
      {sending ? <Text style={styles.sending}>Sending…</Text> : null}
    </ModalSheet>
  )
}

const styles = StyleSheet.create({
  title: {
    fontSize: FONT.heading,
    fontWeight: '700',
    color: TEXT_PRIMARY,
  },
  subtitle: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    lineHeight: 18,
  },
  listBlock: {
    minHeight: 120,
  },
  stateLine: {
    fontSize: FONT.caption,
    color: TEXT_DISABLED,
    paddingVertical: SPACE.md,
    textAlign: 'center',
  },
  skeletonRows: {
    gap: SPACE.sm,
    paddingVertical: SPACE.xs,
  },
  list: {
    maxHeight: 260,
  },
  listContent: {
    gap: SPACE.xs,
  },
  row: {
    minHeight: 48,
    justifyContent: 'center',
    borderWidth: 1,
    borderColor: BORDER,
    borderRadius: RADIUS.sm,
    backgroundColor: SURFACE_BACKGROUND,
    paddingHorizontal: SPACE.md,
    paddingVertical: SPACE.sm,
  },
  rowPressed: {
    backgroundColor: withAlpha(TEXT_PRIMARY, 0.04),
  },
  rowText: {
    gap: 2,
  },
  rowTitle: {
    fontSize: FONT.body,
    fontWeight: '500',
    color: TEXT_PRIMARY,
  },
  rowNumber: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
  },
  sending: {
    fontSize: FONT.caption,
    color: TEXT_SECONDARY,
    textAlign: 'center',
  },
})
