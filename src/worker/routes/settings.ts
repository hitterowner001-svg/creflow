import { Hono } from 'hono'

import { BUSINESS_TYPES, CURRENCIES, type Business, type Role } from '../../shared/types'
import { hashPassword, requireAuth, requireRoles, verifyPassword } from '../auth'
import { id, now } from '../db'
import type { AppContext } from '../env'
import {
  ApiError,
  readBody,
  assert,
  getSettingsRow,
  isEmail,
  logActivity,
  mapSettings,
  nullableText,
  text,
} from '../lib'
import { clearDemoData, seedDemoData } from '../seed'
import { validTimezone } from './auth'

export const settings = new Hono<AppContext>()
settings.use('*', requireAuth)

const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent']

function mapBusinessRow(row: Record<string, unknown>): Business {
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

async function teamMembers(db: D1Database, businessId: string) {
  const rows = await db
    .prepare(
      `SELECT u.id, u.name, u.email, u.role, u.active, u.is_demo, u.technician_id, u.last_login_at, u.created_at,
              t.employment_status, t.skills
       FROM users u LEFT JOIN technicians t ON t.id = u.technician_id AND t.business_id = u.business_id
       WHERE u.business_id = ?
       ORDER BY CASE u.role WHEN 'OWNER' THEN 0 WHEN 'MANAGER' THEN 1 ELSE 2 END, u.name`,
    )
    .bind(businessId)
    .all<Record<string, unknown>>()
  return rows.results.map((u) => ({
    id: String(u.id),
    name: String(u.name),
    email: String(u.email),
    role: u.role as Role,
    active: Boolean(u.active),
    isDemo: Boolean(u.is_demo),
    technicianId: (u.technician_id as string | null) ?? null,
    employmentStatus: (u.employment_status as string | null) ?? null,
    lastLoginAt: u.last_login_at === null || u.last_login_at === undefined ? null : Number(u.last_login_at),
    createdAt: Number(u.created_at),
    canManage: u.role === 'MANAGER',
  }))
}

async function hasDemo(db: D1Database, businessId: string): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT (
        EXISTS(SELECT 1 FROM customers WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM technicians WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM jobs WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM estimates WHERE business_id = ? AND is_demo = 1) OR
        EXISTS(SELECT 1 FROM invoices WHERE business_id = ? AND is_demo = 1)
      ) AS n`,
    )
    .bind(businessId, businessId, businessId, businessId, businessId)
    .first<{ n: number }>()
  return Boolean(row?.n)
}

settings.get('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const businessRow = await db.prepare(`SELECT * FROM businesses WHERE id = ?`).bind(bid).first<Record<string, unknown>>()
  assert(businessRow, 404, 'Business not found.')
  const staff = auth.user.role !== 'TECHNICIAN'
  const settingsRow = staff ? await getSettingsRow(db, bid) : null
  return c.json({
    business: mapBusinessRow(businessRow!),
    settings: settingsRow ? mapSettings(settingsRow) : null,
    team: auth.user.role === 'OWNER' ? await teamMembers(db, bid) : [],
    capabilities: { files: Boolean(c.env.FILES), email: Boolean(c.env.RESEND_API_KEY), payments: Boolean(c.env.STRIPE_SECRET_KEY) },
    demo: { hasDemo: await hasDemo(db, bid) },
  })
})

settings.patch('/business', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const existing = await db.prepare(`SELECT * FROM businesses WHERE id = ?`).bind(bid).first<Record<string, unknown>>()
  assert(existing, 404, 'Business not found.')
  const body = await readBody(c)
  const fields: Record<string, string> = {}
  const name = text(body.name, 100)
  const businessType = text(body.businessType, 60)
  const email = nullableText(body.email, 254)
  const phone = nullableText(body.phone, 40)
  const address = nullableText(body.address, 300)
  const website = nullableText(body.website, 200)
  const currency = text(body.currency, 3).toUpperCase()
  const timezone = text(body.timezone, 80)
  if (name.length < 2) fields.name = 'Enter your business name.'
  if (!BUSINESS_TYPES.includes(businessType)) fields.businessType = 'Choose a business type.'
  if (email && !isEmail(email)) fields.email = 'Enter a valid email address or leave it blank.'
  if (website && !/^https?:\/\/[^\s]+$/i.test(website)) fields.website = 'Enter a full website address starting with http:// or https://, or leave it blank.'
  if (!CURRENCIES.includes(currency)) fields.currency = 'Choose a currency.'
  if (!validTimezone(timezone)) fields.timezone = 'Choose a valid time zone.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  await db
    .prepare(`UPDATE businesses SET name = ?, business_type = ?, email = ?, phone = ?, address = ?, website = ?, currency = ?, timezone = ?, updated_at = ? WHERE id = ?`)
    .bind(name, businessType, email, phone, address, website, currency, timezone, now(), bid)
    .run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'settings_updated', entityType: 'business', entityId: bid, summary: 'Business profile was updated.' })
  return c.json({ business: mapBusinessRow({ ...existing, name, business_type: businessType, email, phone, address, website, currency, timezone }) })
})

settings.patch('/job', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const fields: Record<string, string> = {}
  const duration = Number(body.defaultJobDurationMinutes)
  const priority = text(body.defaultPriority, 20)
  const jobPrefix = text(body.jobPrefix, 10).toUpperCase()
  const nextJobNumber = Number(body.nextJobNumber)
  if (!Number.isInteger(duration) || duration < 15 || duration > 720) fields.defaultJobDurationMinutes = 'Default duration must be between 15 minutes and 12 hours.'
  if (!PRIORITIES.includes(priority)) fields.defaultPriority = 'Choose a default priority.'
  if (!/^[A-Z0-9]{2,8}$/.test(jobPrefix)) fields.jobPrefix = 'Prefix must be 2–8 letters or numbers.'
  if (!Number.isInteger(nextJobNumber) || nextJobNumber < 1 || nextJobNumber > 9_999_999) fields.nextJobNumber = 'Next job number must be a whole number of 1 or more.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  await getSettingsRow(db, bid)
  await db
    .prepare(`UPDATE business_settings SET default_job_duration_minutes = ?, default_priority = ?, job_prefix = ?, next_job_number = ?, updated_at = ? WHERE business_id = ?`)
    .bind(duration, priority, jobPrefix, nextJobNumber, now(), bid)
    .run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'settings_updated', entityType: 'settings', entityId: bid, summary: 'Job settings were updated.' })
  return c.json({ ok: true })
})

settings.patch('/invoice', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const fields: Record<string, string> = {}
  const invoicePrefix = text(body.invoicePrefix, 10).toUpperCase()
  const estimatePrefix = text(body.estimatePrefix, 10).toUpperCase()
  const nextInvoiceNumber = Number(body.nextInvoiceNumber)
  const nextEstimateNumber = Number(body.nextEstimateNumber)
  const paymentTermsDays = Number(body.paymentTermsDays)
  const taxRatePercent = Number(body.taxRatePercent)
  const taxLabel = text(body.taxLabel, 20)
  if (!/^[A-Z0-9]{2,8}$/.test(invoicePrefix)) fields.invoicePrefix = 'Invoice prefix must be 2–8 letters or numbers.'
  if (!/^[A-Z0-9]{2,8}$/.test(estimatePrefix)) fields.estimatePrefix = 'Estimate prefix must be 2–8 letters or numbers.'
  if (!Number.isInteger(nextInvoiceNumber) || nextInvoiceNumber < 1) fields.nextInvoiceNumber = 'Enter a whole number of 1 or more.'
  if (!Number.isInteger(nextEstimateNumber) || nextEstimateNumber < 1) fields.nextEstimateNumber = 'Enter a whole number of 1 or more.'
  if (!Number.isInteger(paymentTermsDays) || paymentTermsDays < 0 || paymentTermsDays > 180) fields.paymentTermsDays = 'Payment terms must be between 0 and 180 days.'
  if (!Number.isFinite(taxRatePercent) || taxRatePercent < 0 || taxRatePercent > 100) fields.taxRatePercent = 'Tax rate must be between 0 and 100.'
  if (!taxLabel) fields.taxLabel = 'Enter a tax label.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  await getSettingsRow(db, bid)
  await db
    .prepare(
      `UPDATE business_settings SET invoice_prefix = ?, estimate_prefix = ?, next_invoice_number = ?, next_estimate_number = ?, payment_terms_days = ?, tax_rate_percent = ?, tax_label = ?, payment_instructions = ?, invoice_footer = ?, updated_at = ? WHERE business_id = ?`,
    )
    .bind(
      invoicePrefix,
      estimatePrefix,
      nextInvoiceNumber,
      nextEstimateNumber,
      paymentTermsDays,
      taxRatePercent,
      taxLabel,
      nullableText(body.paymentInstructions, 2000),
      nullableText(body.invoiceFooter, 500),
      now(),
      bid,
    )
    .run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'settings_updated', entityType: 'settings', entityId: bid, summary: 'Invoice settings were updated.' })
  return c.json({ ok: true })
})

/* ---------- logo ---------- */

const LOGO_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'])

settings.put('/logo', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const bucket = c.env.FILES
  if (!bucket) throw new ApiError(503, 'File storage is not attached yet. Add R2 storage named FILES to upload a logo.')
  const existing = await db.prepare(`SELECT logo_key FROM businesses WHERE id = ?`).bind(bid).first<{ logo_key: string | null }>()
  const form = await c.req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) throw new ApiError(422, 'Choose a logo image to upload.')
  if (!LOGO_TYPES.has(file.type)) throw new ApiError(422, 'Upload a PNG, JPEG or WebP image.')
  if (file.size <= 0) throw new ApiError(422, 'The selected file is empty.')
  if (file.size > 2 * 1024 * 1024) throw new ApiError(422, 'Logo must be 2 MB or smaller.')
  const key = `${bid}/logo/${id()}`
  await bucket.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } })
  await db.prepare(`UPDATE businesses SET logo_key = ?, updated_at = ? WHERE id = ?`).bind(key, now(), bid).run()
  if (existing?.logo_key) await bucket.delete(existing.logo_key)
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'settings_updated', entityType: 'business', entityId: bid, summary: 'Business logo was updated.' })
  return c.json({ ok: true })
})

settings.delete('/logo', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const bucket = c.env.FILES
  const existing = await db.prepare(`SELECT logo_key FROM businesses WHERE id = ?`).bind(bid).first<{ logo_key: string | null }>()
  await db.prepare(`UPDATE businesses SET logo_key = NULL, updated_at = ? WHERE id = ?`).bind(now(), bid).run()
  if (existing?.logo_key && bucket) await bucket.delete(existing.logo_key)
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'settings_updated', entityType: 'business', entityId: bid, summary: 'Business logo was removed.' })
  return c.json({ ok: true })
})

settings.get('/logo', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const bucket = c.env.FILES
  if (!bucket) throw new ApiError(404, 'Logo not found.')
  const row = await db.prepare(`SELECT logo_key FROM businesses WHERE id = ?`).bind(bid).first<{ logo_key: string | null }>()
  if (!row?.logo_key) throw new ApiError(404, 'Logo not found.')
  const object = await bucket.get(row.logo_key)
  if (!object) throw new ApiError(404, 'Logo not found.')
  return new Response(object.body, {
    headers: {
      'Content-Type': object.httpMetadata?.contentType ?? 'image/png',
      'Cache-Control': 'private, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

/* ---------- demo data ---------- */

settings.post('/clear-demo', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  if (!(await hasDemo(db, bid))) throw new ApiError(409, 'There is no sample data to remove.')
  await clearDemoData(db, c.env.FILES, bid)
  const remaining = await db
    .prepare(`SELECT (SELECT COUNT(*) FROM jobs WHERE business_id = ?) + (SELECT COUNT(*) FROM estimates WHERE business_id = ?) + (SELECT COUNT(*) FROM invoices WHERE business_id = ?) AS n`)
    .bind(bid, bid, bid)
    .first<{ n: number }>()
  if (Number(remaining?.n ?? 0) === 0) {
    await db.prepare(`UPDATE business_settings SET next_job_number = 1, next_estimate_number = 1, next_invoice_number = 1, updated_at = ? WHERE business_id = ?`).bind(now(), bid).run()
  }
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'demo_cleared', entityType: 'settings', entityId: bid, summary: 'Sample data was removed. Real business records were kept.' })
  return c.json({ ok: true })
})

settings.post('/load-demo', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  if (await hasDemo(db, bid)) throw new ApiError(409, 'Sample data is already loaded.')
  const counts = await db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM jobs WHERE business_id = ? AND is_demo = 0) AS jobs,
              (SELECT COUNT(*) FROM estimates WHERE business_id = ? AND is_demo = 0) AS estimates,
              (SELECT COUNT(*) FROM invoices WHERE business_id = ? AND is_demo = 0) AS invoices`,
    )
    .bind(bid, bid, bid)
    .first<{ jobs: number; estimates: number; invoices: number }>()
  if (Number(counts?.jobs ?? 0) + Number(counts?.estimates ?? 0) + Number(counts?.invoices ?? 0) > 0) {
    throw new ApiError(409, 'Sample data can only be loaded before real jobs, estimates or invoices exist, so sample numbering cannot clash with real records.')
  }
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  await seedDemoData(db, bid, business?.timezone ?? 'UTC')
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'demo_loaded', entityType: 'settings', entityId: bid, summary: 'Sample data was loaded for testing.' })
  return c.json({ ok: true })
})

/* ---------- account ---------- */

settings.patch('/account/profile', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const body = await readBody(c)
  const name = text(body.name, 100)
  if (name.length < 2) throw new ApiError(422, 'Please fix the highlighted fields.', { fields: { name: 'Enter your full name.' } })
  const t = now()
  const statements = [db.prepare(`UPDATE users SET name = ?, updated_at = ? WHERE id = ? AND business_id = ?`).bind(name, t, auth.user.id, auth.user.businessId)]
  if (auth.user.role === 'TECHNICIAN' && auth.user.technicianId) {
    statements.push(db.prepare(`UPDATE technicians SET full_name = ?, updated_at = ? WHERE id = ? AND business_id = ?`).bind(name, t, auth.user.technicianId, auth.user.businessId))
  }
  await db.batch(statements)
  return c.json({ ok: true, name })
})

settings.post('/account/password', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const body = await readBody(c)
  const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : ''
  const newPassword = typeof body.newPassword === 'string' ? body.newPassword : ''
  const fields: Record<string, string> = {}
  if (!currentPassword) fields.currentPassword = 'Enter your current password.'
  if (newPassword.length < 8) fields.newPassword = 'New password must be at least 8 characters.'
  if (newPassword.length > 128) fields.newPassword = 'New password must be 128 characters or fewer.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const row = await db.prepare(`SELECT password_hash FROM users WHERE id = ? AND business_id = ?`).bind(auth.user.id, auth.user.businessId).first<{ password_hash: string }>()
  assert(row, 404, 'Account not found.')
  const ok = await verifyPassword(currentPassword, row.password_hash)
  if (!ok) throw new ApiError(422, 'Current password is incorrect.', { fields: { currentPassword: 'Current password is incorrect.' } })
  const passwordHash = await hashPassword(newPassword)
  await db.batch([
    db.prepare(`UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ? AND business_id = ?`).bind(passwordHash, now(), auth.user.id, auth.user.businessId),
    db.prepare(`DELETE FROM auth_sessions WHERE user_id = ? AND id != ?`).bind(auth.user.id, auth.sessionId),
  ])
  await logActivity(db, { businessId: auth.user.businessId, userId: auth.user.id, action: 'password_changed', entityType: 'user', entityId: auth.user.id, summary: `${auth.user.name} changed their password.` })
  return c.json({ ok: true })
})

/* ---------- team management (owner only) ---------- */

export const team = new Hono<AppContext>()
team.use('*', requireAuth, requireRoles('OWNER'))

team.get('/', async (c) => {
  return c.json({ items: await teamMembers(c.get('db'), c.get('auth').user.businessId) })
})

team.post('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const name = text(body.name, 100)
  const email = text(body.email, 254).toLowerCase()
  const password = typeof body.password === 'string' ? body.password : ''
  const role = text(body.role, 20) || 'MANAGER'
  const fields: Record<string, string> = {}
  if (name.length < 2) fields.name = 'Enter the team member’s full name.'
  if (!isEmail(email)) fields.email = 'Enter a valid email address.'
  if (password.length < 8 || password.length > 128) fields.password = 'Password must be between 8 and 128 characters.'
  if (role !== 'MANAGER') fields.role = 'New team members can be added as Managers. Add technicians from the Technicians page.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const existing = await db.prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE`).bind(email).first()
  if (existing) throw new ApiError(409, 'A user with this email already exists.', { fields: { email: 'This email is already registered.' } })
  const uid = id()
  const t = now()
  const passwordHash = await hashPassword(password)
  await db
    .prepare(`INSERT INTO users (id, business_id, name, email, password_hash, role, active, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'MANAGER', 1, 0, ?, ?)`)
    .bind(uid, bid, name, email, passwordHash, t, t)
    .run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'team_member_added', entityType: 'user', entityId: uid, summary: `${name} was added as a Manager.` })
  return c.json({ id: uid }, 201)
})

team.patch('/:userId', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const uid = c.req.param('userId')
  const target = await db.prepare(`SELECT * FROM users WHERE business_id = ? AND id = ?`).bind(bid, uid).first<Record<string, unknown>>()
  if (!target) throw new ApiError(404, 'Team member not found.')
  if (target.role === 'OWNER') throw new ApiError(409, 'The owner account cannot be changed here. Update your own profile from the Account section.')
  if (target.role === 'TECHNICIAN' || target.technician_id) throw new ApiError(409, 'Manage technician access from the Technicians page.')
  const body = await readBody(c)
  const fields: Record<string, string> = {}
  const name = body.name === undefined ? String(target.name) : text(body.name, 100)
  if (name.length < 2) fields.name = 'Enter the team member’s full name.'
  let active = Boolean(target.active)
  if (body.active !== undefined) {
    if (typeof body.active !== 'boolean') fields.active = 'Active must be true or false.'
    else active = body.active
  }
  const password = typeof body.password === 'string' && body.password ? body.password : undefined
  if (password !== undefined && (password.length < 8 || password.length > 128)) fields.password = 'Password must be between 8 and 128 characters.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const t = now()
  const statements: D1PreparedStatement[] = [db.prepare(`UPDATE users SET name = ?, active = ?, updated_at = ? WHERE business_id = ? AND id = ?`).bind(name, active ? 1 : 0, t, bid, uid)]
  if (!active) statements.push(db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(uid))
  if (password) {
    const passwordHash = await hashPassword(password)
    statements.push(db.prepare(`UPDATE users SET password_hash = ? WHERE business_id = ? AND id = ?`).bind(passwordHash, bid, uid))
    statements.push(db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(uid))
  }
  await db.batch(statements)
  const summary = password
    ? `${name}'s password was reset by the owner.`
    : active !== Boolean(target.active)
      ? `${name} was ${active ? 'reactivated' : 'deactivated'}.`
      : `${name}'s team profile was updated.`
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'team_member_updated', entityType: 'user', entityId: uid, summary })
  return c.json({ ok: true })
})

