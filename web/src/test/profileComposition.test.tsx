// Copyright (c) 2026 developerasaad
// All rights reserved.

/**
 * ProfilePage — the divided two-card composition + feature-ownership
 * contract (email-only authentication):
 *
 *   - TWO side-by-side cards, TOP-ALIGNED at NATURAL height: "Account"
 *     (Name — with the role pill at the ROW'S RIGHT EDGE (the trailing
 *     state slot, like the Verified pill), Email, and the ordinary
 *     optional Phone — the email appears exactly ONCE on the page) and
 *     "Security" (Password, Signed-in devices — the Verification-method
 *     row and its preference toggle are GONE). The merged "Account &
 *     security" rectangle is gone; the grid top-aligns the pair and NEVER
 *     stretches a card to its neighbour's height (items-start, no h-full,
 *     no flex-grow rows — stretched cards strand dead space); the Role
 *     NEVER occupies its own row;
 *   - the phone number is ordinary optional profile TEXT: no verification
 *     badge, no OTP dialog, no manage action — it is read/edited/cleared
 *     through the "Edit profile" modal (name + phone), which submits ONLY
 *     the changed fields (phoneNumber:'' clears);
 *   - Team & access is a separate, full-width card below that carries the
 *     user LIST INLINE (count + one row per user, each row with a role
 *     pill and a "Manage" button — no 3-dot icon, NO search). The header
 *     action is "Add user". The dialogs handle the focused actions only
 *     (Add user / per-user details, request-driven and mount-fresh);
 *   - every change stays dialog-based (Edit profile, Change email,
 *     Change password, Manage devices).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, within, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import ProfilePage from '@/pages/profile/ProfilePage'

// ── Mocks ──────────────────────────────────────────────────────────────────

const sessionMock = vi.hoisted(() => ({
  isOwner: true,
  user: { id: 'u1' },
  appUser: { id: 'u1', email: 'owner@example.com', displayName: 'Wamiq', userType: 'owner' },
  refreshAccess: vi.fn(),
}))
const defaultContacts = {
  email: 'owner@example.com',
  emailVerified: true,
  phoneNumber: '+919876543210',
  verificationFresh: true,
}
const contactsMock = vi.hoisted(() => ({
  data: null as unknown,
  isLoading: false,
  refetch: vi.fn(),
}))
const updateOwnProfileMock = vi.hoisted(() => vi.fn())
const usersMock = vi.hoisted(() => ({
  data: [
    {
      id: 'u1',
      email: 'owner@example.com',
      displayName: 'Wamiq',
      userType: 'owner',
      state: 'ready',
      hasPassword: true,
      emailVerified: true,
      lastSignInAt: null,
    },
    {
      id: 'u2',
      email: 'user2@example.com',
      displayName: 'Ravi',
      userType: 'user',
      state: 'email_verification_required',
      hasPassword: false,
      emailVerified: false,
      lastSignInAt: null,
    },
  ],
  isLoading: false,
  isError: false,
  refetch: vi.fn(),
}))

vi.mock('@/components/providers/SessionProvider', () => ({
  useSession: () => sessionMock,
}))

vi.mock('@/components/ui/Toast', () => ({
  useToast: () => ({ toast: vi.fn(), success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn(), remove: vi.fn() }),
}))

vi.mock('@/features/auth/api', () => ({
  fetchContacts: vi.fn(),
}))

vi.mock('@/features/profile/display-name', () => ({
  validateDisplayName: (v: string) => (v.trim() ? { valid: true } : { valid: false, message: 'Required' }),
}))

vi.mock('@/features/profile/api', () => ({
  updateOwnProfile: updateOwnProfileMock,
}))

vi.mock('@/features/users/api', () => ({
  useUsers: () => usersMock,
}))

vi.mock('@/features/users/UsersManagerDialog', () => ({
  UsersManagerDialog: ({ request }: { request: { kind: string } | null }) =>
    request ? <div data-testid="users-dialog" data-request-kind={request.kind} /> : null,
}))

vi.mock('@/features/auth/SecurityDialogs', () => ({
  ChangeEmailDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="email-dialog" /> : null,
  ChangePasswordDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="password-dialog" /> : null,
  SessionsDialog: ({ isOpen }: { isOpen: boolean }) =>
    isOpen ? <div data-testid="sessions-dialog" /> : null,
}))

// Preserve the real QueryClient/QueryClientProvider; only stub useQuery
// (the contacts read) so the Profile page renders in isolation.
vi.mock('@tanstack/react-query', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@tanstack/react-query')>()
  return {
    ...actual,
    useQuery: () => contactsMock,
  }
})

// The real Modal portals to body — render a minimal stand-in so dialog
// content is queryable without the portal.
vi.mock('@/components/ui/Modal', () => ({
  Modal: ({ isOpen, children, title }: { isOpen: boolean; children: React.ReactNode; title: string }) =>
    isOpen ? (
      <div role="dialog" aria-label={title}>
        {children}
      </div>
    ) : null,
}))

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <ProfilePage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
}

function teamCard() {
  return screen.getByText('Team & access').closest('section') as HTMLElement
}

beforeEach(() => {
  vi.clearAllMocks()
  updateOwnProfileMock.mockReset()
  updateOwnProfileMock.mockResolvedValue({ ok: true })
  sessionMock.isOwner = true
  contactsMock.isLoading = false
  contactsMock.data = defaultContacts
})

describe('ProfilePage — divided Account + Security cards', () => {
  it('renders TWO separate cards — Account and Security (the merged "Account & security" card is gone)', () => {
    renderPage()
    expect(screen.getByText('Account')).toBeTruthy()
    expect(screen.getByText('Security')).toBeTruthy()
    // The merged card title is gone — the content lives in two cards.
    expect(screen.queryByText('Account & security')).toBeNull()
    // Three card surfaces total: Account, Security, Team & access —
    // the Account and Security content is NOT inside one section.
    expect(document.querySelectorAll('section')).toHaveLength(3)
  })

  it('the Account card carries Name, Email and the ordinary Phone — the role rides the Name row at its right edge, never its own row', () => {
    renderPage()
    const account = screen.getByText('Account').closest('section') as HTMLElement
    expect(within(account).getByText('Name')).toBeTruthy()
    // THE deduplication contract: one Email row on the whole page (the
    // old Account + Security cards each had one).
    expect(screen.getAllByText('Email').length).toBe(1)
    expect(within(account).getByText('Phone')).toBeTruthy()
    expect(screen.getByText('+919876543210')).toBeTruthy()
    // The phone number is ORDINARY TEXT: the email carries the ONE
    // verification badge on the page; the phone row carries none.
    expect(screen.getAllByText('Verified').length).toBe(1)
    expect(screen.queryByText('Not verified')).toBeNull()
    // The Role ROW is gone — the label no longer exists anywhere.
    expect(screen.queryByText('Role')).toBeNull()
    // The role pill sits in the SAME row as the name — at the row's
    // trailing (right-edge) state slot, like the Verified pill.
    const ownerPill = within(account).getByText('Owner').closest('span') as HTMLElement
    const row = ownerPill.parentElement?.parentElement
    expect(row?.textContent).toContain('Name')
    expect(row?.textContent).toContain('Wamiq')
  })

  it('the Security card carries Password and Signed-in devices — the Verification-method row and its toggle are GONE', () => {
    renderPage()
    expect(screen.getByText('Password')).toBeTruthy()
    expect(screen.getByText('Signed-in devices')).toBeTruthy()
    expect(screen.queryByText('Verification method')).toBeNull()
    expect(screen.queryByTestId('preference-toggle')).toBeNull()
  })

  it('renders the pair side by side, TOP-ALIGNED at natural height (no card stretches)', () => {
    renderPage()
    // The no-stretch contract: the Account and Security cards live in
    // sibling 6-span columns of ONE 12-unit grid row; the grid TOP-ALIGNS
    // its cells (items-start) and neither card stretches to its
    // neighbour's height — every card keeps its content's natural height.
    const accountCard = screen.getByText('Account').closest('section')
    const securityCard = screen.getByText('Security').closest('section')
    expect(accountCard).toBeTruthy()
    expect(securityCard).toBeTruthy()
    expect(accountCard?.className).not.toContain('h-full')
    expect(securityCard?.className).not.toContain('h-full')
    const accountCol = accountCard?.parentElement
    const securityCol = securityCard?.parentElement
    expect(accountCol?.className).toContain('lg:col-span-6')
    expect(securityCol?.className).toContain('lg:col-span-6')
    // Both columns are cells of the SAME grid row, and that grid never
    // stretches its cells.
    expect(accountCol?.parentElement).toBe(securityCol?.parentElement)
    expect(accountCol?.parentElement?.className).toContain('lg:grid-cols-12')
    expect(accountCol?.parentElement?.className).toContain('items-start')
  })

  it('shows the contact values on the identity rows (duplicated into the inline team list)', () => {
    renderPage()
    // 'Wamiq' and the email appear on the Account card AND in the inline
    // team list; the role pill appears on the Name row AND the owner row.
    expect(screen.getAllByText('Wamiq').length).toBe(2)
    expect(screen.getAllByText('owner@example.com').length).toBe(2)
    expect(screen.getByText('+919876543210')).toBeTruthy()
    expect(screen.getAllByText('Owner').length).toBe(2)
  })
})

describe('ProfilePage — Team & access (the list lives in the section)', () => {
  it('renders the user list INLINE in the card: count, per-user rows, role pills, Manage buttons', () => {
    renderPage()
    const card = teamCard()
    expect(within(card).getByText('2 people have access to FUSION ONE.')).toBeTruthy()
    // The list itself renders INLINE — one row per managed user.
    expect(within(card).getAllByTestId('user-row')).toHaveLength(2)
    expect(within(card).getByText('Ravi')).toBeTruthy()
    // A passwordless unverified invite shows "Setup pending" (the whole
    // setup is still owed); the "Email verification needed" wording is
    // reserved for accounts that already have a password.
    expect(within(card).getByText('Setup pending')).toBeTruthy()
    // Each row ends in a "Manage" button — the 3-dot icon is gone.
    expect(within(card).getAllByRole('button', { name: /Manage / })).toHaveLength(2)
    // The header action is "Add user"; "Manage users" is gone (the list
    // replaced it).
    expect(within(card).getByRole('button', { name: /Add user/ })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: /Manage users/ })).toBeNull()
  })

  it('a row Manage button opens the User details dialog for THAT user', () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: 'Manage Ravi' }))
    const dialog = screen.getByTestId('users-dialog')
    expect(dialog.getAttribute('data-request-kind')).toBe('details')
  })

  it('Add user opens the Add user dialog', () => {
    renderPage()
    fireEvent.click(screen.getByRole('button', { name: /Add user/ }))
    const dialog = screen.getByTestId('users-dialog')
    expect(dialog.getAttribute('data-request-kind')).toBe('add')
  })

  it('regular users do not see the Team & access card at all', () => {
    sessionMock.isOwner = false
    renderPage()
    expect(screen.queryByText(/people have access to FUSION ONE/)).toBeNull()
    expect(screen.queryByRole('button', { name: /Add user/ })).toBeNull()
    expect(screen.queryByTestId('users-list')).toBeNull()
  })
})

describe('ProfilePage — dialogs stay dialog-based', () => {
  it('Edit profile opens a focused dialog (no permanent inline edit form)', () => {
    renderPage()
    // The dialog is absent until the action is clicked.
    expect(screen.queryByRole('dialog', { name: 'Edit profile' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /Edit profile/ }))
    expect(screen.getByRole('dialog', { name: 'Edit profile' })).toBeTruthy()
  })

  it('each remaining row action opens its focused dialog (the phone row carries NO dialog action)', () => {
    renderPage()
    // Email / Password / Devices each open their dialog.
    fireEvent.click(screen.getByRole('button', { name: 'Change email' }))
    expect(screen.getByTestId('email-dialog')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Change password' }))
    expect(screen.getByTestId('password-dialog')).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: 'Manage signed-in devices' }))
    expect(screen.getByTestId('sessions-dialog')).toBeTruthy()

    // The ordinary Phone row has no manage/change action and no phone
    // dialog surface anywhere.
    expect(screen.queryByTestId('phone-dialog')).toBeNull()
    expect(screen.queryByRole('button', { name: /Manage WhatsApp/i })).toBeNull()
    expect(screen.queryByRole('button', { name: /Add WhatsApp/i })).toBeNull()
  })
})

describe('ProfilePage — Edit profile (name + ordinary phone)', () => {
  function openEdit() {
    fireEvent.click(screen.getByRole('button', { name: /Edit profile/ }))
    const dialog = screen.getByRole('dialog', { name: 'Edit profile' })
    const name = within(dialog).getByLabelText(/Name/) as HTMLInputElement
    const phone = within(dialog).getByLabelText(/Phone/i) as HTMLInputElement
    return { dialog, name, phone }
  }

  it('carries BOTH fields prefilled (name from the session, phone from contacts)', () => {
    renderPage()
    const { name, phone } = openEdit()
    expect(name.value).toBe('Wamiq')
    expect(phone.value).toBe('+919876543210')
  })

  it('editing ONLY the phone submits only the phone field (omitted fields keep their values)', async () => {
    renderPage()
    const { phone } = openEdit()
    fireEvent.change(phone, { target: { value: '+919111222333' } })
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit profile' })).getByRole('button', { name: 'Save' }))
    })
    await vi.waitFor(() => expect(updateOwnProfileMock).toHaveBeenCalledTimes(1))
    expect(updateOwnProfileMock).toHaveBeenCalledWith({ phoneNumber: '+919111222333' })
  })

  it('clearing the phone submits phoneNumber:"" (the clear semantics)', async () => {
    renderPage()
    const { phone } = openEdit()
    fireEvent.change(phone, { target: { value: '' } })
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit profile' })).getByRole('button', { name: 'Save' }))
    })
    await vi.waitFor(() => expect(updateOwnProfileMock).toHaveBeenCalledTimes(1))
    expect(updateOwnProfileMock).toHaveBeenCalledWith({ phoneNumber: '' })
  })

  it('editing ONLY the name submits only the display name', async () => {
    renderPage()
    const { name } = openEdit()
    fireEvent.change(name, { target: { value: 'Wamiq Khan' } })
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit profile' })).getByRole('button', { name: 'Save' }))
    })
    await vi.waitFor(() => expect(updateOwnProfileMock).toHaveBeenCalledTimes(1))
    expect(updateOwnProfileMock).toHaveBeenCalledWith({ displayName: 'Wamiq Khan' })
  })

  it('editing BOTH fields submits both together', async () => {
    renderPage()
    const { name, phone } = openEdit()
    fireEvent.change(name, { target: { value: 'Wamiq Khan' } })
    fireEvent.change(phone, { target: { value: '+919000111222' } })
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit profile' })).getByRole('button', { name: 'Save' }))
    })
    await vi.waitFor(() => expect(updateOwnProfileMock).toHaveBeenCalledTimes(1))
    expect(updateOwnProfileMock).toHaveBeenCalledWith({
      displayName: 'Wamiq Khan',
      phoneNumber: '+919000111222',
    })
  })

  it('a failed update keeps the dialog open with the mapped message', async () => {
    updateOwnProfileMock.mockResolvedValueOnce({ ok: false, message: 'Phone numbers are limited to 32 characters.' })
    renderPage()
    const { phone } = openEdit()
    fireEvent.change(phone, { target: { value: '+919111222333' } })
    await act(async () => {
      fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit profile' })).getByRole('button', { name: 'Save' }))
    })
    expect(await screen.findByText('Phone numbers are limited to 32 characters.')).toBeTruthy()
    expect(screen.getByRole('dialog', { name: 'Edit profile' })).toBeTruthy()
  })
})

describe('ProfilePage — loading stability (no collapse-then-expand)', () => {
  it('renders all five rows + skeleton atoms while the contacts read pends', () => {
    contactsMock.isLoading = true
    contactsMock.data = null
    renderPage()
    // All five row labels render from frame 1 (static chrome — never a
    // whole-card spinner): Name, Email, Phone in the Account card;
    // Password, Signed-in devices in the Security card. There is no Role
    // row (the role pill rides the Name row) and NO Verification-method
    // row.
    expect(screen.getByText('Name')).toBeTruthy()
    expect(screen.getAllByText('Email').length).toBe(1)
    expect(screen.getByText('Phone')).toBeTruthy()
    expect(screen.getByText('Password')).toBeTruthy()
    expect(screen.queryByText('Verification method')).toBeNull()
    expect(screen.getByText('Signed-in devices')).toBeTruthy()
    // The contact-driven value atoms are skeleton placeholders (they
    // reserve the final space); the preference toggle NEVER renders.
    expect(document.querySelectorAll('.skeleton-bar').length).toBeGreaterThan(0)
    expect(screen.queryByTestId('preference-toggle')).toBeNull()
    // The contact-driven action stays rendered as a REAL disabled button
    // (never hidden, never skeleton-shaped).
    const changeEmail = screen.getByRole('button', { name: 'Change email' }) as HTMLButtonElement
    expect(changeEmail.disabled).toBe(true)
    // The static rows' actions are enabled from frame 1.
    const changePassword = screen.getByRole('button', { name: 'Change password' }) as HTMLButtonElement
    expect(changePassword.disabled).toBe(false)
  })
})
