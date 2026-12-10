// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * /more — the More workspace tab (§41): the grouped navigation of every
 * non-tab workspace of the application.
 *
 *   Business   — Purchases, Parties, Payments, Exchange, Accounts, Proforma
 *   Management — Analytics, Financial Year, Settings
 *   Account    — Profile, Sign out
 *
 * The business rows navigate to their REAL surface routes (the registers,
 * editors and detail screens their batches landed); the analytics and
 * financial-year rows navigate to their REAL workspaces (this batch); the
 * remaining management and profile rows keep their honest
 * /more/<workspace> placeholders until their batches. The icons mirror
 * the web sidebar's lucide set. Sign out is the session sign-out contract
 * (logout-all + routing to /login — the same product contract as the web
 * sidebar's sign out).
 */
import { StyleSheet, ScrollView, View } from 'react-native'
import { useRouter } from 'expo-router'
import type { LucideIcon } from 'lucide-react-native'
import {
  BarChart3,
  Calendar,
  FileText,
  Landmark,
  LogOut,
  Package,
  RefreshCcw,
  Settings,
  UserCircle,
  Users,
  Wallet,
} from 'lucide-react-native'

import { useSession } from '@/platform/session'
import { useShellContentInsets } from '@/components/shell'
import { ListRow } from '@/ui/ListRow'
import { SectionHeading } from '@/ui/SectionHeading'
import { SPACE, SURFACE_BACKGROUND } from '@/theme/tokens'

/** One navigable workspace row. */
interface WorkspaceRow {
  key: string
  label: string
  icon: LucideIcon
  /** The workspace slug under /more/. */
  slug: string
  /**
   * The REAL surface route when the workspace's business batch has landed
   * (e.g. /purchases, /payments); omitted rows keep their honest
   * /more/<slug> placeholder until their batch.
   */
  href?: string
}

const BUSINESS: readonly WorkspaceRow[] = [
  { key: 'purchases', label: 'Purchases', icon: Package, slug: 'purchases', href: '/purchases' },
  { key: 'parties', label: 'Parties', icon: Users, slug: 'parties', href: '/parties' },
  { key: 'payments', label: 'Payments', icon: Wallet, slug: 'payments', href: '/payments' },
  { key: 'exchange', label: 'Exchange', icon: RefreshCcw, slug: 'exchange', href: '/exchange' },
  { key: 'accounts', label: 'Accounts', icon: Landmark, slug: 'accounts', href: '/accounts' },
  { key: 'proforma', label: 'Proforma', icon: FileText, slug: 'proforma', href: '/proformas' },
] as const

const MANAGEMENT: readonly WorkspaceRow[] = [
  { key: 'analytics', label: 'Analytics', icon: BarChart3, slug: 'analytics', href: '/analytics' },
  { key: 'financial-year', label: 'Financial Year', icon: Calendar, slug: 'financial-year', href: '/financial-year' },
  { key: 'settings', label: 'Settings', icon: Settings, slug: 'settings' },
] as const

export default function MoreScreen() {
  const router = useRouter()
  const { signOut } = useSession()
  const contentInsets = useShellContentInsets()

  const openWorkspace = (row: WorkspaceRow) => {
    // The rows whose business batch has landed navigate to their REAL
    // surface route; the rest keep the honest /more/<slug> placeholder.
    router.push(row.href ?? `/more/${row.slug}`)
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={[
        styles.content,
        { paddingTop: contentInsets.top + SPACE.lg, paddingBottom: contentInsets.bottom + SPACE.xl },
      ]}
    >
      <SectionHeading title="Business" />
      <View style={styles.group}>
        {BUSINESS.map((row) => (
          <ListRow
            key={row.key}
            title={row.label}
            icon={row.icon}
            onPress={() => openWorkspace(row)}
          />
        ))}
      </View>

      <SectionHeading title="Management" />
      <View style={styles.group}>
        {MANAGEMENT.map((row) => (
          <ListRow
            key={row.key}
            title={row.label}
            icon={row.icon}
            onPress={() => openWorkspace(row)}
          />
        ))}
      </View>

      <SectionHeading title="Account" />
      <View style={styles.group}>
        <ListRow
          title="Profile"
          icon={UserCircle}
          onPress={() => openWorkspace({ key: 'profile', label: 'Profile', icon: UserCircle, slug: 'profile' })}
        />
        <ListRow
          title="Sign out"
          icon={LogOut}
          danger
          hideChevron
          accessibilityHint="Signs out of every device"
          onPress={() => void signOut()}
        />
      </View>
    </ScrollView>
  )
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: SURFACE_BACKGROUND,
  },
  content: {
    paddingHorizontal: SPACE.lg,
    gap: SPACE.md,
  },
  group: {
    gap: SPACE.sm,
  },
})
