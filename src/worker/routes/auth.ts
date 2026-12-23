import { Hono } from 'hono'

import { BUSINESS_TYPES, CURRENCIES, type Business, type MeResponse, type Role, type SessionUser } from '../../shared/types'
import {
  appOrigin,
  createSession,
  destroySession,
  hashPassword,
  isLoopback,
  newToken,
  requireAuth,
  sha256Hex,
  verifyPassword,
} from '../auth'
import { id, now, todayInTz } from '../db'
import type { AppContext, Env } from '../env'
import { ApiError, readBody, assert, isEmail, mapSettings, text } from '../lib'
import { DEMO_PASSWORD, seedDemoData } from '../seed'

export const authRoutes = new Hono<AppContext>()

function mapBusiness(row: Record<string, unknown>): Business {
  return {
    id: String(row.id),
    name: String(row.name),
    businessType: String(row.business_type),
    country: String(row.country),
    currency: String(row.currency),
    timezone: String(row.timezone),
    email: (row.email as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    address: (row.address as string | null) ?? null,
    website: (row.website as string | null) ?? null,
    hasLogo: Boolean(row.logo_key),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

export function validTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz }).format()
    return true
  } catch {
    return false
  }
}

async function sendResetEmail(env: Env, to: string, link: string): Promise<boolean> {
  if (!env.RESEND_API_KEY) return false
  try {
    const base = (env.RESEND_API_BASE_URL || 'https://api.resend.com').replace(/\/+$/, '')
    const response = await fetch(`${base}/emails`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from: env.RESET_FROM_EMAIL || 'CrewFlow <onboarding@resend.dev>',
        to: [to],
        subject: 'Reset your CrewFlow password',
        text: `Use this link to reset your CrewFlow password. It expires in 30 minutes:\n\n${link}\n\nIf you did not ask for this, you can ignore this email.`,
      }),
    })
    if (!response.ok) {
      console.error('Reset email failed', response.status)
      return false
    }
    return true
  } catch (error) {
    console.error('Reset email error', error)
    return false
  }
}

authRoutes.get('/status', (c) => {
  return c.json({
    mode: 'password',
    emailConfigured: Boolean(c.env.RESEND_API_KEY),
    localResetLink: !c.env.RESEND_API_KEY && isLoopback(c.req.raw),
    auth: 'password',
  })
})

authRoutes.post('/signup', async (c) => {
  const db = c.get('db')
  const body = await readBody(c)
  const businessName = text(body.businessName, 100)
  const ownerName = text(body.ownerName, 100)
  const email = text(body.email, 254).toLowerCase()
  const password = typeof body.password === 'string' ? body.password : ''
  const businessType = text(body.businessType, 60)
  const country = text(body.country, 60)
  const currency = text(body.currency, 3).toUpperCase()
  const timezone = text(body.timezone, 80)

  const fields: Record<string, string> = {}
  if (businessName.length < 2) fields.businessName = 'Enter your business name.'
  if (ownerName.length < 2) fields.ownerName = 'Enter your full name.'
  if (!isEmail(email)) fields.email = 'Enter a valid email address.'
  if (password.length < 8) fields.password = 'Password must be at least 8 characters.'
  if (password.length > 128) fields.password = 'Password must be 128 characters or fewer.'
  if (!BUSINESS_TYPES.includes(businessType)) fields.businessType = 'Choose a business type.'
  if (!country) fields.country = 'Choose your country.'
  if (!CURRENCIES.includes(currency)) fields.currency = 'Choose a currency.'
  if (!timezone || !validTimezone(timezone)) fields.timezone = 'Choose a valid time zone.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })

  const existing = await db.prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE`).bind(email).first()
  if (existing) throw new ApiError(409, 'An account already exists for this email address.', { fields: { email: 'This email is already registered. Try signing in instead.' } })

  const businessId = id()
  const userId = id()
  const t = now()
  const passwordHash = await hashPassword(password)
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO businesses (id, name, business_type, country, currency, timezone, email, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(businessId, businessName, businessType, country, currency, timezone, email, t, t),
      db
        .prepare(
          `INSERT INTO users (id, business_id, name, email, password_hash, role, active, is_demo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 'OWNER', 1, 0, ?, ?)`,
        )
        .bind(userId, businessId, ownerName, email, passwordHash, t, t),
      db
        .prepare(
          `INSERT INTO business_settings (business_id, default_job_duration_minutes, default_priority, job_prefix, estimate_prefix, invoice_prefix, next_job_number, next_estimate_number, next_invoice_number, payment_terms_days, tax_rate_percent, tax_label, updated_at)
           VALUES (?, 60, 'Medium', 'JOB', 'EST', 'INV', 1, 1, 1, 14, 0, 'Tax', ?)`,
        )
        .bind(businessId, t),
    ])
  } catch (error) {
    console.error('Signup failed', error)
    throw new ApiError(409, 'Could not create the workspace. The email may already be in use.')
  }

  await seedDemoData(db, businessId, timezone)
  await createSession(c, userId, businessId)
  return c.json({ ok: true }, 201)
})

authRoutes.post('/login', async (c) => {
  const db = c.get('db')
  const body = await readBody(c)
  const email = text(body.email, 254).toLowerCase()
  const password = typeof body.password === 'string' ? body.password : ''
  if (!email || !password) throw new ApiError(422, 'Enter your email and password.', { fields: { ...(email ? {} : { email: 'Email is required.' }), ...(password ? {} : { password: 'Password is required.' }) } })
  const row = await db.prepare(`SELECT * FROM users WHERE email = ? COLLATE NOCASE`).bind(email).first<Record<string, unknown>>()
  if (!row) throw new ApiError(401, 'Email or password is incorrect.')
  const ok = await verifyPassword(password, String(row.password_hash))
  if (!ok) throw new ApiError(401, 'Email or password is incorrect.')
  if (!row.active) throw new ApiError(403, 'This account has been deactivated. Contact your business owner.')
  await db.prepare(`UPDATE users SET last_login_at = ? WHERE id = ?`).bind(now(), String(row.id)).run()
  await createSession(c, String(row.id), String(row.business_id))
  return c.json({ ok: true })
})

authRoutes.post('/logout', async (c) => {
  await destroySession(c)
  return c.json({ ok: true })
})

authRoutes.post('/forgot-password', async (c) => {
  const db = c.get('db')
  const body = await readBody(c)
  const email = text(body.email, 254).toLowerCase()
  if (!isEmail(email)) throw new ApiError(422, 'Enter a valid email address.', { fields: { email: 'Enter a valid email address.' } })
  const emailConfigured = Boolean(c.env.RESEND_API_KEY)
  const local = isLoopback(c.req.raw)
  if (!emailConfigured && !local) {
    throw new ApiError(503, 'Password reset email is not set up yet. Ask your business owner to reset your password from Settings → Team & permissions.')
  }
  const row = await db.prepare(`SELECT id, business_id, active FROM users WHERE email = ? COLLATE NOCASE`).bind(email).first<{ id: string; business_id: string; active: number }>()
  let resetUrl: string | undefined
  if (row && row.active) {
    const token = newToken()
    const tokenHash = await sha256Hex(token)
    const t = now()
    await db.batch([
      db.prepare(`DELETE FROM password_reset_tokens WHERE user_id = ?`).bind(row.id),
      db
        .prepare(`INSERT INTO password_reset_tokens (id, user_id, business_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`)
        .bind(tokenHash, row.id, row.business_id, t + 30 * 60_000, t),
    ])
    const link = `${appOrigin(c.env, c.req.raw)}/reset-password?token=${encodeURIComponent(token)}`
    if (emailConfigured) await sendResetEmail(c.env, email, link)
    else resetUrl = link
  }
  return c.json({
    ok: true,
    message: 'If an active account matches that email, a password reset link has been created.',
    ...(resetUrl ? { resetUrl } : {}),
  })
})

authRoutes.post('/reset-password', async (c) => {
  const db = c.get('db')
  const body = await readBody(c)
  const token = text(body.token, 300)
  const password = typeof body.password === 'string' ? body.password : ''
  const fields: Record<string, string> = {}
  if (!token) fields.token = 'The reset link is missing its token.'
  if (password.length < 8) fields.password = 'Password must be at least 8 characters.'
  if (password.length > 128) fields.password = 'Password must be 128 characters or fewer.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const tokenHash = await sha256Hex(token)
  const row = await db
    .prepare(`SELECT id, user_id, business_id, expires_at, used_at FROM password_reset_tokens WHERE id = ?`)
    .bind(tokenHash)
    .first<{ id: string; user_id: string; business_id: string; expires_at: number; used_at: number | null }>()
  assert(row && !row.used_at && row.expires_at > now(), 400, 'This reset link is invalid or has expired. Request a new one.')
  const passwordHash = await hashPassword(password)
  const t = now()
  await db.batch([
    db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?`).bind(passwordHash, t, row.user_id),
    db.prepare(`UPDATE password_reset_tokens SET used_at = ? WHERE id = ?`).bind(t, row.id),
    db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(row.user_id),
  ])
  return c.json({ ok: true })
})

authRoutes.get('/me', requireAuth, async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const userRow = await db.prepare(`SELECT created_at, updated_at, last_login_at FROM users WHERE id = ? AND business_id = ?`).bind(auth.user.id, auth.user.businessId).first()
  if (!userRow) throw new ApiError(401, 'Sign in required.')
  const businessRow = await db.prepare(`SELECT * FROM businesses WHERE id = ?`).bind(auth.user.businessId).first<Record<string, unknown>>()
  assert(businessRow, 404, 'Business not found.')
  const business = mapBusiness(businessRow)
  const settingsRow = auth.user.role === 'TECHNICIAN' ? null : await db.prepare(`SELECT * FROM business_settings WHERE business_id = ?`).bind(business.id).first<Record<string, unknown>>()
  const demoRows = await db
    .prepare(`SELECT name, email, role FROM users WHERE business_id = ? AND is_demo = 1 AND active = 1 ORDER BY CASE role WHEN 'MANAGER' THEN 0 ELSE 1 END, name`)
    .bind(business.id)
    .all<{ name: string; email: string; role: Role }>()
  const demoRow = await db
    .prepare(
      `SELECT (
        EXISTS(SELECT 1 FROM customers WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM technicians WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM jobs WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM estimates WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM invoices WHERE business_id = ? AND is_demo = 1)
      ) AS has_demo`,
    )
    .bind(business.id, business.id, business.id, business.id, business.id)
    .first<{ has_demo: number }>()
  const user: SessionUser = auth.user
  const body: MeResponse = {
    user,
    business,
    settings: settingsRow ? mapSettings(settingsRow) : null,
    today: todayInTz(business.timezone),
    demo: {
      hasDemo: Boolean(demoRow?.has_demo),
      accounts: demoRows.results.map((r) => ({
        name: r.name,
        email: r.email,
        role: r.role === 'MANAGER' ? 'Manager' : 'Technician',
        password: DEMO_PASSWORD,
      })),
    },
    capabilities: { files: Boolean(c.env.FILES), email: Boolean(c.env.RESEND_API_KEY), auth: 'password' },
  }
  return c.json(body)
})

