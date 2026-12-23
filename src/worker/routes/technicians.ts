import { Hono } from 'hono'

import type { EmploymentStatus, Technician } from '../../shared/types'
import { hashPassword, requireRoles, requireStaff } from '../auth'
import { id, now, todayInTz } from '../db'
import type { AppContext } from '../env'
import { ApiError, readBody, assert, isEmail, logActivity, nullableText, text } from '../lib'

export const technicians = new Hono<AppContext>()
technicians.use('*', requireStaff)

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`
}

function parseSkills(value: unknown): string[] {
  let raw: string[] = []
  if (Array.isArray(value)) raw = value.filter((v): v is string => typeof v === 'string')
  else if (typeof value === 'string') raw = value.split(',')
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of raw) {
    const s = item.trim().slice(0, 40)
    if (s && !seen.has(s.toLowerCase())) {
      seen.add(s.toLowerCase())
      out.push(s)
    }
    if (out.length >= 20) break
  }
  return out
}

function mapTechnician(row: Record<string, unknown>): Technician {
  let skills: string[] = []
  try {
    const parsed = JSON.parse(String(row.skills ?? '[]'))
    if (Array.isArray(parsed)) skills = parsed.filter((s): s is string => typeof s === 'string')
  } catch {
    skills = []
  }
  return {
    id: String(row.id),
    userId: (row.user_id as string | null) ?? null,
    fullName: String(row.full_name),
    email: String(row.email),
    phone: (row.phone as string | null) ?? null,
    skills,
    availability: (row.availability as string | null) ?? null,
    employmentStatus: String(row.employment_status) as EmploymentStatus,
    isDemo: Boolean(row.is_demo),
    earningMethod: (String(row.earning_method ?? 'FIXED') as Technician['earningMethod']),
    earningFixedCents: Number(row.earning_fixed_cents ?? 0),
    earningPercent: Number(row.earning_percent ?? 0),
    earningCustomCents: Number(row.earning_custom_cents ?? 0),
    createdAt: Number(row.created_at),
    activeJobs: row.active_jobs === undefined ? undefined : Number(row.active_jobs ?? 0),
    completedJobs: row.completed_jobs === undefined ? undefined : Number(row.completed_jobs ?? 0),
    upcomingJobs: row.upcoming_jobs === undefined ? undefined : Number(row.upcoming_jobs ?? 0),
    totalJobs: row.total_jobs === undefined ? undefined : Number(row.total_jobs ?? 0),
  }
}

const TECH_SELECT = `
  SELECT t.*,
    (SELECT COUNT(*) FROM jobs j WHERE j.business_id = t.business_id AND j.technician_id = t.id AND j.status IN ('New','Scheduled','In Progress')) AS active_jobs,
    (SELECT COUNT(*) FROM jobs j WHERE j.business_id = t.business_id AND j.technician_id = t.id AND j.status = 'Completed') AS completed_jobs,
    (SELECT COUNT(*) FROM jobs j WHERE j.business_id = t.business_id AND j.technician_id = t.id AND j.scheduled_date >= ? AND j.status IN ('New','Scheduled','In Progress')) AS upcoming_jobs,
    (SELECT COUNT(*) FROM jobs j WHERE j.business_id = t.business_id AND j.technician_id = t.id) AS total_jobs
  FROM technicians t`

function validateProfile(body: Record<string, unknown>, partial: boolean) {
  const fields: Record<string, string> = {}
  const fullName = body.fullName === undefined && partial ? undefined : text(body.fullName, 100)
  const email = body.email === undefined && partial ? undefined : text(body.email, 254).toLowerCase()
  if (fullName !== undefined && fullName.length < 2) fields.fullName = 'Enter the technician’s full name.'
  if (email !== undefined && !isEmail(email)) fields.email = 'Enter a valid email address.'
  const employmentStatusRaw = body.employmentStatus === undefined ? undefined : text(body.employmentStatus, 20)
  let employmentStatus: EmploymentStatus | undefined
  if (employmentStatusRaw !== undefined) {
    if (employmentStatusRaw !== 'Active' && employmentStatusRaw !== 'Inactive') fields.employmentStatus = 'Choose Active or Inactive.'
    else employmentStatus = employmentStatusRaw
  }
  const password = typeof body.password === 'string' && body.password ? body.password : undefined
  if (!partial && !password) fields.password = 'Set a password so the technician can sign in.'
  if (password !== undefined && (password.length < 8 || password.length > 128)) fields.password = 'Password must be between 8 and 128 characters.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  return {
    fullName,
    email,
    password,
    phone: body.phone === undefined && partial ? undefined : nullableText(body.phone, 40),
    skills: body.skills === undefined && partial ? undefined : parseSkills(body.skills),
    availability: body.availability === undefined && partial ? undefined : nullableText(body.availability, 300),
    employmentStatus,
  }
}

technicians.get('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  const search = text(c.req.query('search'), 100)
  const status = text(c.req.query('status'), 20)
  const where = ['t.business_id = ?']
  const params: unknown[] = [today, bid]
  if (search) {
    where.push(`(t.full_name LIKE ? ESCAPE '\\' OR t.email LIKE ? ESCAPE '\\' OR COALESCE(t.phone,'') LIKE ? ESCAPE '\\' OR t.skills LIKE ? ESCAPE '\\')`)
    const q = like(search)
    params.push(q, q, q, q)
  }
  if (status === 'Active' || status === 'Inactive') {
    where.push(`t.employment_status = ?`)
    params.push(status)
  }
  const rows = await db
    .prepare(`${TECH_SELECT} WHERE ${where.join(' AND ')} ORDER BY CASE WHEN t.employment_status = 'Active' THEN 0 ELSE 1 END, t.full_name ASC`)
    .bind(...params)
    .all<Record<string, unknown>>()
  return c.json({ items: rows.results.map(mapTechnician) })
})

technicians.post('/', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const data = validateProfile(body, false)
  const existing = await db.prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE`).bind(data.email).first()
  if (existing) throw new ApiError(409, 'A user with this email already exists.', { fields: { email: 'This email is already registered. Use another email.' } })
  const techId = id()
  const userId = id()
  const t = now()
  const status = data.employmentStatus ?? 'Active'
  const passwordHash = await hashPassword(data.password!)
  try {
    await db.batch([
      db
        .prepare(`INSERT INTO users (id, business_id, name, email, password_hash, role, technician_id, active, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'TECHNICIAN', ?, ?, 0, ?, ?)`)
        .bind(userId, bid, data.fullName, data.email, passwordHash, techId, status === 'Active' ? 1 : 0, t, t),
      db
        .prepare(`INSERT INTO technicians (id, business_id, user_id, full_name, email, phone, skills, availability, employment_status, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`)
        .bind(techId, bid, userId, data.fullName, data.email, data.phone ?? null, JSON.stringify(data.skills ?? []), data.availability ?? null, status, t, t),
    ])
  } catch (error) {
    console.error('Create technician failed', error)
    throw new ApiError(409, 'Could not create the technician. Check that the email is not already in use.')
  }
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'technician_created', entityType: 'technician', entityId: techId, summary: `Technician ${data.fullName} was added.` })
  return c.json({ id: techId }, 201)
})

technicians.get('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const tid = c.req.param('id')
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  const row = await db.prepare(`${TECH_SELECT} WHERE t.business_id = ? AND t.id = ?`).bind(today, bid, tid).first<Record<string, unknown>>()
  if (!row) throw new ApiError(404, 'Technician not found.')
  const jobs = await db
    .prepare(
      `SELECT j.*, c.first_name || ' ' || c.last_name AS customer_name FROM jobs j JOIN customers c ON c.id = j.customer_id
       WHERE j.business_id = ? AND j.technician_id = ? ORDER BY j.scheduled_date DESC, j.start_time DESC LIMIT 100`,
    )
    .bind(bid, tid)
    .all<Record<string, unknown>>()
  const mapped = jobs.results.map((j) => ({
    id: String(j.id),
    jobNumber: String(j.job_number),
    title: String(j.title),
    customerName: String(j.customer_name),
    scheduledDate: String(j.scheduled_date),
    startTime: String(j.start_time),
    estimatedDurationMinutes: Number(j.estimated_duration_minutes),
    priority: String(j.priority),
    status: String(j.status),
    isDemo: Boolean(j.is_demo),
  }))
  return c.json({
    technician: mapTechnician(row),
    upcoming: mapped.filter((j) => j.scheduledDate >= today && ['New', 'Scheduled', 'In Progress'].includes(j.status)).sort((a, b) => (a.scheduledDate + a.startTime).localeCompare(b.scheduledDate + b.startTime)),
    completed: mapped.filter((j) => j.status === 'Completed'),
    jobs: mapped,
  })
})

technicians.patch('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const tid = c.req.param('id')
  const existing = await db.prepare(`SELECT * FROM technicians WHERE business_id = ? AND id = ?`).bind(bid, tid).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Technician not found.')
  const body = await readBody(c)
  if (auth.user.role !== 'OWNER' && ['password', 'employmentStatus', 'email'].some((key) => body[key] !== undefined)) {
    throw new ApiError(403, 'Only the business owner can change technician login details, passwords or account status.')
  }
  const data = validateProfile(body, true)
  const userId = (existing.user_id as string | null) ?? null
  if (data.email !== undefined && userId) {
    const clash = await db.prepare(`SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?`).bind(data.email, userId).first()
    if (clash) throw new ApiError(409, 'Another user already uses this email address.', { fields: { email: 'This email is already in use.' } })
  }
  const fullName = data.fullName ?? String(existing.full_name)
  const email = data.email ?? String(existing.email)
  const phone = data.phone === undefined ? (existing.phone as string | null) : data.phone
  const availability = data.availability === undefined ? (existing.availability as string | null) : data.availability
  const skills = data.skills === undefined ? String(existing.skills) : JSON.stringify(data.skills)
  let status = (data.employmentStatus ?? String(existing.employment_status)) as EmploymentStatus
  if (!['Active', 'Inactive'].includes(status)) status = 'Active'
  const t = now()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(`UPDATE technicians SET full_name = ?, email = ?, phone = ?, skills = ?, availability = ?, employment_status = ?, updated_at = ? WHERE business_id = ? AND id = ?`)
      .bind(fullName, email, phone, skills, availability, status, t, bid, tid),
  ]
  if (userId) {
    statements.push(db.prepare(`UPDATE users SET name = ?, email = ?, active = ?, updated_at = ? WHERE id = ? AND business_id = ?`).bind(fullName, email, status === 'Active' ? 1 : 0, t, userId, bid))
    if (status === 'Inactive') statements.push(db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(userId))
    if (data.password) {
      const passwordHash = await hashPassword(data.password)
      statements.push(db.prepare(`UPDATE users SET password_hash = ? WHERE id = ? AND business_id = ?`).bind(passwordHash, userId, bid))
      statements.push(db.prepare(`DELETE FROM auth_sessions WHERE user_id = ?`).bind(userId))
    }
  }
  try {
    await db.batch(statements)
  } catch (error) {
    console.error('Update technician failed', error)
    throw new ApiError(409, 'Could not save the technician. Check that the email is not already in use.')
  }
  const changedStatus = status !== existing.employment_status
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: changedStatus ? (status === 'Inactive' ? 'technician_deactivated' : 'technician_reactivated') : 'technician_updated',
    entityType: 'technician',
    entityId: tid,
    summary: changedStatus ? `Technician ${fullName} was ${status === 'Inactive' ? 'deactivated' : 'reactivated'}.` : `Technician ${fullName} was updated.`,
    isDemo: Number(existing.is_demo),
  })
  assert(fullName.length > 0, 422, 'Full name is required.')
  return c.json({ ok: true })
})
