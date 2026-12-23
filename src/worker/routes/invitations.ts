import { Hono } from 'hono'

import { INVITABLE_ROLES, INVITATION_EXPIRY_HOURS, type InvitableRole, type InvitationStatus } from '../../shared/types'
import { appOrigin, createSession, hashPassword, newToken, requireAuth, requireRoles, sha256Hex, userFromRequest, verifyPassword } from '../auth'
import { id, now } from '../db'
import { invitationEmailConfigured, sendInvitationEmail } from '../email'
import type { AppContext, Env } from '../env'
import { ApiError, clientAddress, enforceRateLimit, isEmail, logActivity, notifyUsers, readBody, text } from '../lib'

const INVITE_TTL_MS = INVITATION_EXPIRY_HOURS * 60 * 60 * 1000
const ROLE_LABEL: Record<InvitableRole, string> = { MANAGER: 'Manager', TECHNICIAN: 'Technician' }

interface InvitationRow {
  id: string
  business_id: string
  email: string
  full_name: string | null
  role: InvitableRole
  inviter_user_id: string
  token_hash: string
  message: string | null
  status: InvitationStatus
  expires_at: number
  accepted_at: number | null
  accepted_user_id: string | null
  resend_count: number
  last_sent_at: number | null
  created_at: number
  updated_at: number
}

interface InvitationViewRow extends InvitationRow {
  inviter_name: string | null
  business_name?: string
  business_email?: string | null
}

function effectiveStatus(row: Pick<InvitationRow, 'status' | 'expires_at'>, at: number = now()): InvitationStatus {
  if (row.status === 'Pending' && Number(row.expires_at) <= at) return 'Expired'
  return row.status
}

function mapInvitation(row: InvitationViewRow) {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    role: row.role,
    status: effectiveStatus(row),
    message: row.message,
    createdAt: Number(row.created_at),
    expiresAt: Number(row.expires_at),
    acceptedAt: row.accepted_at === null ? null : Number(row.accepted_at),
    resentCount: Number(row.resend_count),
    lastSentAt: row.last_sent_at === null ? null : Number(row.last_sent_at),
    inviterName: row.inviter_name ?? null,
  }
}

async function expireOldInvitations(db: D1Database, businessId: string, email?: string): Promise<void> {
  const t = now()
  if (email) {
    await db
      .prepare(`UPDATE team_invitations SET status = 'Expired', updated_at = ? WHERE business_id = ? AND email = ? AND status = 'Pending' AND expires_at <= ?`)
      .bind(t, businessId, email, t)
      .run()
  } else {
    await db
      .prepare(`UPDATE team_invitations SET status = 'Expired', updated_at = ? WHERE business_id = ? AND status = 'Pending' AND expires_at <= ?`)
      .bind(t, businessId, t)
      .run()
  }
}

function requireInviteConfig(env: Env): void {
  if (!invitationEmailConfigured(env)) {
    throw new ApiError(
      503,
      'Invitation email is not set up yet. Add RESEND_API_KEY and a verified sender in INVITE_FROM_EMAIL (or RESET_FROM_EMAIL) to the server environment, then try again.',
      { code: 'email_not_configured' },
    )
  }
}

function emailSendFailure(): ApiError {
  return new ApiError(
    502,
    'The invitation email could not be sent through Resend. No invitation was sent or changed. Check the email configuration and try again.',
    { code: 'email_send_failed' },
  )
}

function inviteLink(env: Env, request: Request, token: string): string {
  return `${appOrigin(env, request)}/invite?token=${encodeURIComponent(token)}`
}

/* ---------- owner invitation management ---------- */

export const invitations = new Hono<AppContext>()
invitations.use('*', requireAuth, requireRoles('OWNER'))

invitations.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  await expireOldInvitations(db, bid)
  const rows = await db
    .prepare(
      `SELECT i.*, u.name AS inviter_name
       FROM team_invitations i LEFT JOIN users u ON u.id = i.inviter_user_id AND u.business_id = i.business_id
       WHERE i.business_id = ?
       ORDER BY i.created_at DESC LIMIT 100`,
    )
    .bind(bid)
    .all<InvitationViewRow>()
  return c.json({ items: rows.results.map(mapInvitation), emailConfigured: invitationEmailConfigured(c.env) })
})

invitations.post('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const email = text(body.email, 254).toLowerCase()
  const fullName = text(body.fullName, 100)
  const message = text(body.message, 500)
  const role = text(body.role, 20).toUpperCase()
  const fields: Record<string, string> = {}
  if (!isEmail(email)) fields.email = 'Enter a valid email address.'
  if (!INVITABLE_ROLES.includes(role as InvitableRole)) fields.role = 'Choose Manager or Technician. Invitations cannot grant Owner access.'
  if (fullName && fullName.length < 2) fields.fullName = 'Enter the full name or leave it blank.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })

  requireInviteConfig(c.env)
  await enforceRateLimit(db, `invite_create:${bid}`, 50, 60 * 60_000, 'Too many invitations were sent from this workspace. Try again later.')

  const inviter = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, b.name AS business_name, b.email AS business_email
       FROM users u JOIN businesses b ON b.id = u.business_id
       WHERE u.id = ? AND u.business_id = ? AND u.role = 'OWNER' AND u.active = 1`,
    )
    .bind(auth.user.id, bid)
    .first<{ id: string; name: string; email: string; role: string; business_name: string; business_email: string | null }>()
  if (!inviter) throw new ApiError(403, 'Only an active owner of this business can send invitations.')

  const existingUser = await db
    .prepare(`SELECT id, business_id, active FROM users WHERE email = ? COLLATE NOCASE`)
    .bind(email)
    .first<{ id: string; business_id: string; active: number }>()
  if (existingUser) {
    if (existingUser.business_id !== bid) {
      throw new ApiError(409, 'This email already has a CrewFlow account for another business. Invite a different email address.', {
        code: 'email_in_use',
        fields: { email: 'This email is already used by another business account.' },
      })
    }
    if (existingUser.active) {
      throw new ApiError(409, 'This person is already a member of your team.', {
        code: 'already_member',
        fields: { email: 'This email already belongs to a team member.' },
      })
    }
  }

  await expireOldInvitations(db, bid, email)
  const pending = await db
    .prepare(`SELECT id, expires_at FROM team_invitations WHERE business_id = ? AND email = ? AND status = 'Pending'`)
    .bind(bid, email)
    .first<{ id: string; expires_at: number }>()
  if (pending && Number(pending.expires_at) > now()) {
    throw new ApiError(409, 'An active invitation already exists for this email. Resend or cancel the existing invitation first.', {
      code: 'invitation_active',
      fields: { email: 'This email already has a pending invitation.' },
    })
  }

  const token = newToken()
  const tokenHash = await sha256Hex(token)
  const t = now()
  const expiresAt = t + INVITE_TTL_MS
  const link = inviteLink(c.env, c.req.raw, token)
  const sent = await sendInvitationEmail(c.env, {
    to: email,
    businessName: inviter.business_name,
    inviterName: inviter.name,
    roleLabel: ROLE_LABEL[role as InvitableRole],
    fullName: fullName || null,
    message: message || null,
    link,
    expiresAt,
    replyTo: inviter.email || inviter.business_email || null,
  })
  if (!sent.ok) {
    if (sent.reason === 'not_configured') {
      throw new ApiError(503, 'Invitation email is not set up yet. Add RESEND_API_KEY and a verified sender in INVITE_FROM_EMAIL (or RESET_FROM_EMAIL) to the server environment, then try again.', { code: 'email_not_configured' })
    }
    throw emailSendFailure()
  }

  const inviteId = id()
  try {
    await db
      .prepare(
        `INSERT INTO team_invitations (id, business_id, email, full_name, role, inviter_user_id, token_hash, message, status, expires_at, resend_count, last_sent_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Pending', ?, 0, ?, ?, ?)`,
      )
      .bind(inviteId, bid, email, fullName || null, role, auth.user.id, tokenHash, message || null, expiresAt, t, t, t)
      .run()
  } catch (error) {
    const again = await db.prepare(`SELECT id FROM team_invitations WHERE business_id = ? AND email = ? AND status = 'Pending'`).bind(bid, email).first()
    if (again) {
      throw new ApiError(409, 'An active invitation already exists for this email. Resend or cancel the existing invitation first.', { code: 'invitation_active' })
    }
    throw error
  }

  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'team_invitation_sent',
    entityType: 'team_invitation',
    entityId: inviteId,
    summary: `Invitation sent to ${email} as ${ROLE_LABEL[role as InvitableRole]}.`,
  })

  const row = await db
    .prepare(
      `SELECT i.*, u.name AS inviter_name FROM team_invitations i LEFT JOIN users u ON u.id = i.inviter_user_id WHERE i.id = ? AND i.business_id = ?`,
    )
    .bind(inviteId, bid)
    .first<InvitationViewRow>()
  return c.json({ invitation: row ? mapInvitation(row) : null }, 201)
})

invitations.post('/:id/resend', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const inviteId = c.req.param('id')
  requireInviteConfig(c.env)
  await enforceRateLimit(db, `invite_resend:${bid}`, 50, 60 * 60_000, 'Too many invitations were sent from this workspace. Try again later.')

  const row = await db.prepare(`SELECT * FROM team_invitations WHERE id = ? AND business_id = ?`).bind(inviteId, bid).first<InvitationRow>()
  if (!row) throw new ApiError(404, 'Invitation not found.')
  if (row.status === 'Accepted') throw new ApiError(409, 'This invitation was already accepted and cannot be resent.', { code: 'invitation_accepted' })

  await expireOldInvitations(db, bid, row.email)
  const fresh = await db.prepare(`SELECT * FROM team_invitations WHERE id = ? AND business_id = ?`).bind(inviteId, bid).first<InvitationRow>()
  if (!fresh) throw new ApiError(404, 'Invitation not found.')
  if (fresh.status === 'Accepted') throw new ApiError(409, 'This invitation was already accepted and cannot be resent.', { code: 'invitation_accepted' })

  const clash = await db
    .prepare(`SELECT id FROM team_invitations WHERE business_id = ? AND email = ? AND status = 'Pending' AND id != ?`)
    .bind(bid, fresh.email, inviteId)
    .first<{ id: string }>()
  if (clash) {
    throw new ApiError(409, 'Another active invitation already exists for this email. Cancel it before resending this one.', { code: 'invitation_active' })
  }

  const inviter = await db
    .prepare(`SELECT u.id, u.name, u.email, b.name AS business_name, b.email AS business_email FROM users u JOIN businesses b ON b.id = u.business_id WHERE u.id = ? AND u.business_id = ?`)
    .bind(fresh.inviter_user_id, bid)
    .first<{ id: string; name: string; email: string; business_name: string; business_email: string | null }>()
  const owner = inviter ?? (await db.prepare(`SELECT u.id, u.name, u.email, b.name AS business_name, b.email AS business_email FROM users u JOIN businesses b ON b.id = u.business_id WHERE u.id = ? AND u.business_id = ? AND u.role = 'OWNER'`).bind(auth.user.id, bid).first<{ id: string; name: string; email: string; business_name: string; business_email: string | null }>())
  if (!owner) throw new ApiError(404, 'Business not found.')

  const token = newToken()
  const tokenHash = await sha256Hex(token)
  const t = now()
  const expiresAt = t + INVITE_TTL_MS
  const link = inviteLink(c.env, c.req.raw, token)
  const sent = await sendInvitationEmail(c.env, {
    to: fresh.email,
    businessName: owner.business_name,
    inviterName: owner.name,
    roleLabel: ROLE_LABEL[fresh.role],
    fullName: fresh.full_name,
    message: fresh.message,
    link,
    expiresAt,
    replyTo: owner.email || owner.business_email || null,
  })
  if (!sent.ok) {
    if (sent.reason === 'not_configured') {
      throw new ApiError(503, 'Invitation email is not set up yet. Add RESEND_API_KEY and a verified sender in INVITE_FROM_EMAIL (or RESET_FROM_EMAIL) to the server environment, then try again.', { code: 'email_not_configured' })
    }
    throw emailSendFailure()
  }

  const updated = await db
    .prepare(
      `UPDATE team_invitations
       SET token_hash = ?, expires_at = ?, status = 'Pending', resend_count = resend_count + 1, last_sent_at = ?, updated_at = ?
       WHERE id = ? AND business_id = ? AND status != 'Accepted'`,
    )
    .bind(tokenHash, expiresAt, t, t, inviteId, bid)
    .run()
  if (!updated.meta.changes) throw new ApiError(409, 'This invitation was already accepted and cannot be resent.', { code: 'invitation_accepted' })

  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'team_invitation_resent',
    entityType: 'team_invitation',
    entityId: inviteId,
    summary: `Invitation to ${fresh.email} was resent with a new 72-hour link.`,
  })

  const result = await db
    .prepare(`SELECT i.*, u.name AS inviter_name FROM team_invitations i LEFT JOIN users u ON u.id = i.inviter_user_id WHERE i.id = ? AND i.business_id = ?`)
    .bind(inviteId, bid)
    .first<InvitationViewRow>()
  return c.json({ invitation: result ? mapInvitation(result) : null })
})

invitations.post('/:id/revoke', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const inviteId = c.req.param('id')
  const row = await db.prepare(`SELECT * FROM team_invitations WHERE id = ? AND business_id = ?`).bind(inviteId, bid).first<InvitationRow>()
  if (!row) throw new ApiError(404, 'Invitation not found.')
  if (row.status === 'Accepted') throw new ApiError(409, 'This invitation was already accepted and cannot be cancelled.', { code: 'invitation_accepted' })
  if (row.status !== 'Revoked') {
    await db.prepare(`UPDATE team_invitations SET status = 'Revoked', updated_at = ? WHERE id = ? AND business_id = ? AND status != 'Accepted'`).bind(now(), inviteId, bid).run()
    await logActivity(db, {
      businessId: bid,
      userId: auth.user.id,
      action: 'team_invitation_revoked',
      entityType: 'team_invitation',
      entityId: inviteId,
      summary: `Invitation to ${row.email} was cancelled.`,
    })
  }
  const result = await db
    .prepare(`SELECT i.*, u.name AS inviter_name FROM team_invitations i LEFT JOIN users u ON u.id = i.inviter_user_id WHERE i.id = ? AND i.business_id = ?`)
    .bind(inviteId, bid)
    .first<InvitationViewRow>()
  return c.json({ invitation: result ? mapInvitation(result) : null })
})

/* ---------- public invitation acceptance ---------- */

export const publicInvitations = new Hono<AppContext>()

async function loadInvitationByToken(db: D1Database, token: string): Promise<InvitationViewRow> {
  if (!token || token.length > 300) throw new ApiError(404, 'This invitation link is not valid.', { code: 'invitation_invalid' })
  const tokenHash = await sha256Hex(token)
  const row = await db
    .prepare(
      `SELECT i.*, u.name AS inviter_name, b.name AS business_name, b.email AS business_email
       FROM team_invitations i
       JOIN businesses b ON b.id = i.business_id
       LEFT JOIN users u ON u.id = i.inviter_user_id
       WHERE i.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<InvitationViewRow>()
  if (!row) throw new ApiError(404, 'This invitation link is not valid.', { code: 'invitation_invalid' })
  const t = now()
  const status = effectiveStatus(row, t)
  if (status === 'Pending' && row.status === 'Pending' && Number(row.expires_at) <= t) {
    await db.prepare(`UPDATE team_invitations SET status = 'Expired', updated_at = ? WHERE id = ? AND status = 'Pending' AND expires_at <= ?`).bind(t, row.id, t).run()
    row.status = 'Expired'
  }
  if (status === 'Accepted') throw new ApiError(410, 'This invitation has already been accepted. Sign in with your account instead.', { code: 'invitation_accepted' })
  if (status === 'Revoked') throw new ApiError(410, 'This invitation was cancelled by the business owner.', { code: 'invitation_revoked' })
  if (status === 'Expired') throw new ApiError(410, 'This invitation has expired. Ask the business owner to send a new invitation.', { code: 'invitation_expired' })
  if (row.status === 'Pending' && Number(row.expires_at) <= t) {
    await db.prepare(`UPDATE team_invitations SET status = 'Expired', updated_at = ? WHERE id = ? AND status = 'Pending'`).bind(t, row.id).run()
    throw new ApiError(410, 'This invitation has expired. Ask the business owner to send a new invitation.', { code: 'invitation_expired' })
  }
  return row
}

async function accountStateForInvitation(db: D1Database, invitation: InvitationViewRow) {
  const user = await db
    .prepare(`SELECT id, business_id, name, email, role, active FROM users WHERE email = ? COLLATE NOCASE`)
    .bind(invitation.email)
    .first<{ id: string; business_id: string; name: string; email: string; role: string; active: number }>()
  if (!user) return { existingAccount: false, crossBusiness: false }
  if (user.business_id !== invitation.business_id) return { existingAccount: false, crossBusiness: true }
  return { existingAccount: true, crossBusiness: false }
}

publicInvitations.get('/:token', async (c) => {
  const db = c.get('db')
  await enforceRateLimit(db, `invite_view:${clientAddress(c.req.raw)}`, 240, 10 * 60_000, 'Too many invitation checks. Try again in a few minutes.')
  const row = await loadInvitationByToken(db, c.req.param('token'))
  const account = await accountStateForInvitation(db, row)
  if (account.crossBusiness) {
    throw new ApiError(409, 'This email already has a CrewFlow account for another business. It cannot accept an invitation to a different business.', { code: 'cross_business_account' })
  }
  return c.json({
    businessName: row.business_name ?? '',
    role: row.role,
    roleLabel: ROLE_LABEL[row.role],
    email: row.email,
    fullName: row.full_name,
    inviterName: row.inviter_name ?? null,
    message: row.message,
    expiresAt: Number(row.expires_at),
    existingAccount: account.existingAccount,
  })
})

publicInvitations.post('/:token/accept', async (c) => {
  const db = c.get('db')
  await enforceRateLimit(db, `invite_accept:${clientAddress(c.req.raw)}`, 60, 15 * 60_000, 'Too many invitation attempts. Try again later.')

  const token = c.req.param('token')
  const body = await readBody(c)
  const row = await loadInvitationByToken(db, token)

  const suppliedEmail = text(body.email, 254).toLowerCase()
  if (suppliedEmail && suppliedEmail !== row.email) {
    throw new ApiError(422, 'Use the invited email address to accept this invitation.', {
      code: 'email_mismatch',
      fields: { email: 'This does not match the invited email address.' },
    })
  }

  const account = await accountStateForInvitation(db, row)
  if (account.crossBusiness) {
    throw new ApiError(409, 'This email already has a CrewFlow account for another business. It cannot accept an invitation to a different business.', { code: 'cross_business_account' })
  }

  const existing = account.existingAccount
    ? await db
        .prepare(`SELECT id, business_id, name, email, role, active FROM users WHERE email = ? COLLATE NOCASE AND business_id = ?`)
        .bind(row.email, row.business_id)
        .first<{ id: string; business_id: string; name: string; email: string; role: string; active: number }>()
    : null

  const t = now()
  const role: InvitableRole = row.role
  let userId: string
  let displayName: string
  const statements: D1PreparedStatement[] = []

  if (existing) {
    const session = await userFromRequest(db, c.req.raw).catch(() => null)
    const sessionMatches = Boolean(session && session.user.id === existing.id && session.user.businessId === row.business_id)
    const password = typeof body.password === 'string' ? body.password : ''
    if (!sessionMatches) {
      if (!password) {
        throw new ApiError(422, 'Enter your existing account password to accept this invitation.', { code: 'existing_account', fields: { password: 'Enter your existing password.' } })
      }
      const ok = await verifyPassword(password, await db.prepare(`SELECT password_hash FROM users WHERE id = ?`).bind(existing.id).first<{ password_hash: string }>().then((r) => r?.password_hash ?? ''))
      if (!ok) throw new ApiError(401, 'Email or password is incorrect.', { code: 'invalid_credentials', fields: { password: 'The password is incorrect.' } })
    }
    userId = existing.id
    displayName = existing.name
    if (role === 'TECHNICIAN') {
      const tech = await db.prepare(`SELECT id FROM technicians WHERE business_id = ? AND (user_id = ? OR id = (SELECT technician_id FROM users WHERE id = ?))`).bind(row.business_id, existing.id, existing.id).first<{ id: string }>()
      const techId = tech?.id ?? id()
      if (tech) {
        statements.push(db.prepare(`UPDATE technicians SET full_name = ?, email = ?, employment_status = 'Active', updated_at = ? WHERE business_id = ? AND id = ?`).bind(displayName, row.email, t, row.business_id, techId))
      } else {
        statements.push(
          db
            .prepare(`INSERT INTO technicians (id, business_id, user_id, full_name, email, phone, skills, availability, employment_status, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, '[]', NULL, 'Active', 0, ?, ?)`)
            .bind(techId, row.business_id, userId, displayName, row.email, t, t),
        )
      }
      statements.push(db.prepare(`UPDATE users SET role = 'TECHNICIAN', technician_id = ?, active = 1, updated_at = ? WHERE id = ? AND business_id = ?`).bind(techId, t, userId, row.business_id))
    } else {
      statements.push(db.prepare(`UPDATE technicians SET user_id = NULL, updated_at = ? WHERE business_id = ? AND user_id = ?`).bind(t, row.business_id, userId))
      statements.push(db.prepare(`UPDATE users SET role = 'MANAGER', technician_id = NULL, active = 1, updated_at = ? WHERE id = ? AND business_id = ?`).bind(t, userId, row.business_id))
    }
  } else {
    const password = typeof body.password === 'string' ? body.password : ''
    const fields: Record<string, string> = {}
    if (password.length < 8) fields.password = 'Password must be at least 8 characters.'
    if (password.length > 128) fields.password = 'Password must be 128 characters or fewer.'
    const requestedName = text(body.fullName, 100) || text(row.full_name, 100) || row.email.split('@')[0]
    if (requestedName.length < 2) fields.fullName = 'Enter your full name.'
    if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
    displayName = requestedName
    userId = id()
    const passwordHash = await hashPassword(password)
    if (role === 'TECHNICIAN') {
      const techId = id()
      statements.push(
        db
          .prepare(`INSERT INTO users (id, business_id, name, email, password_hash, role, technician_id, active, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'TECHNICIAN', ?, 1, 0, ?, ?)`)
          .bind(userId, row.business_id, displayName, row.email, passwordHash, techId, t, t),
      )
      statements.push(
        db
          .prepare(`INSERT INTO technicians (id, business_id, user_id, full_name, email, phone, skills, availability, employment_status, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, NULL, '[]', NULL, 'Active', 0, ?, ?)`)
          .bind(techId, row.business_id, userId, displayName, row.email, t, t),
      )
    } else {
      statements.push(
        db
          .prepare(`INSERT INTO users (id, business_id, name, email, password_hash, role, active, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'MANAGER', 1, 0, ?, ?)`)
          .bind(userId, row.business_id, displayName, row.email, passwordHash, t, t),
      )
    }
  }

  // Claim the token first so a link can be accepted only once.
  const claim = await db
    .prepare(
      `UPDATE team_invitations SET status = 'Accepted', accepted_at = ?, accepted_user_id = ?, updated_at = ?
       WHERE id = ? AND token_hash = ? AND status = 'Pending' AND expires_at > ?`,
    )
    .bind(t, userId, t, row.id, row.token_hash, t)
    .run()
  if (!claim.meta.changes) {
    throw new ApiError(410, 'This invitation has already been used or is no longer valid.', { code: 'invitation_used' })
  }

  try {
    await db.batch(statements)
  } catch (error) {
    await db
      .prepare(`UPDATE team_invitations SET status = 'Pending', accepted_at = NULL, accepted_user_id = NULL, updated_at = ? WHERE id = ? AND status = 'Accepted' AND accepted_user_id = ?`)
      .bind(now(), row.id, userId)
      .run()
    const clash = await db.prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE`).bind(row.email).first()
    if (clash) throw new ApiError(409, 'An account with this email already exists. Try again to accept with your existing account.', { code: 'email_in_use' })
    throw error
  }

  await createSession(c, userId, row.business_id)

  // Notify the owner(s) once, only after the claim succeeded.
  const ownerRows = await db
    .prepare(`SELECT id FROM users WHERE business_id = ? AND role = 'OWNER' AND active = 1`)
    .bind(row.business_id)
    .all<{ id: string }>()
  const ownerIds = ownerRows.results.map((r) => r.id)
  if (row.inviter_user_id && !ownerIds.includes(row.inviter_user_id)) {
    const inviterStillHere = await db.prepare(`SELECT id FROM users WHERE id = ? AND business_id = ? AND active = 1`).bind(row.inviter_user_id, row.business_id).first()
    if (inviterStillHere) ownerIds.push(row.inviter_user_id)
  }
  await notifyUsers(db, {
    businessId: row.business_id,
    userIds: ownerIds,
    type: 'team_invitation_accepted',
    title: `${displayName} joined the team`,
    body: `${displayName} accepted the invitation and joined ${row.business_name ?? 'your business'} as a ${ROLE_LABEL[role]}.`,
    link: '/app/settings?tab=team',
  })
  await logActivity(db, {
    businessId: row.business_id,
    userId,
    action: 'team_invitation_accepted',
    entityType: 'user',
    entityId: userId,
    summary: `${displayName} (${row.email}) accepted the invitation and joined as ${ROLE_LABEL[role]}.`,
  })

  return c.json({
    ok: true,
    role,
    businessId: row.business_id,
    redirect: role === 'TECHNICIAN' ? '/app/jobs' : '/app',
    user: { id: userId, name: displayName, email: row.email, role },
  })
})
