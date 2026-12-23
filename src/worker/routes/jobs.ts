import { Hono } from 'hono'

import type { Job, JobAttachment, JobNote } from '../../shared/types'
import { requireStaff } from '../auth'
import { id, now } from '../db'
import type { AppContext, AuthContext } from '../env'
import {
  ApiError,
  readBody,
  bumpCounterStatement,
  findConflicts,
  getSettingsRow,
  logActivity,
  nextNumber,
  notifyUsers,
  nullableText,
  parseBreakdownInput,
  staffUserIds,
  text,
  TIME_RE,
  validDate,
} from '../lib'
import { calculateEarningForJob } from './earnings'

export const jobs = new Hono<AppContext>()

const PRIORITIES = ['Low', 'Medium', 'High', 'Urgent']
const STATUSES = ['New', 'Scheduled', 'In Progress', 'Completed', 'Cancelled']

const JOB_SELECT = `
  SELECT j.*, (c.first_name || ' ' || c.last_name) AS customer_name, c.phone AS customer_phone, c.email AS customer_email,
         t.full_name AS technician_name, t.user_id AS technician_user_id
  FROM jobs j
  JOIN customers c ON c.id = j.customer_id AND c.business_id = j.business_id
  LEFT JOIN technicians t ON t.id = j.technician_id AND t.business_id = j.business_id`

function mapJob(row: Record<string, unknown>): Job {
  return {
    id: String(row.id),
    jobNumber: String(row.job_number),
    title: String(row.title),
    customerId: String(row.customer_id),
    customerName: String(row.customer_name ?? ''),
    customerPhone: (row.customer_phone as string | null) ?? null,
    customerEmail: (row.customer_email as string | null) ?? null,
    serviceAddress: String(row.service_address),
    description: (row.description as string | null) ?? null,
    technicianId: (row.technician_id as string | null) ?? null,
    technicianName: (row.technician_name as string | null) ?? null,
    scheduledDate: String(row.scheduled_date),
    startTime: String(row.start_time),
    estimatedDurationMinutes: Number(row.estimated_duration_minutes),
    priority: String(row.priority) as Job['priority'],
    status: String(row.status) as Job['status'],
    internalNotes: (row.internal_notes as string | null) ?? null,
    isDemo: Boolean(row.is_demo),
    serviceChargeCents: Number(row.service_charge_cents ?? 0),
    labourChargeCents: Number(row.labour_charge_cents ?? 0),
    partsCostCents: Number(row.parts_cost_cents ?? 0),
    additionalChargeCents: Number(row.additional_charge_cents ?? 0),
    discountCents: Number(row.discount_cents ?? 0),
    taxRatePercent: Number(row.tax_rate_percent ?? 0),
    taxCents: Number(row.tax_cents ?? 0),
    totalPriceCents: Number(row.total_price_cents ?? 0),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    completedAt: row.completed_at === null || row.completed_at === undefined ? null : Number(row.completed_at),
  }
}

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`
}

function isStaff(auth: AuthContext): boolean {
  return auth.user.role === 'OWNER' || auth.user.role === 'MANAGER'
}

async function loadJob(db: D1Database, auth: AuthContext, jobId: string): Promise<Record<string, unknown>> {
  const row = await db.prepare(`${JOB_SELECT} WHERE j.business_id = ? AND j.id = ?`).bind(auth.user.businessId, jobId).first<Record<string, unknown>>()
  if (!row) throw new ApiError(404, 'Job not found.')
  if (auth.user.role === 'TECHNICIAN' && (!auth.user.technicianId || row.technician_id !== auth.user.technicianId)) {
    throw new ApiError(404, 'Job not found.')
  }
  return row
}

async function activeTechnician(db: D1Database, businessId: string, technicianId: string): Promise<Record<string, unknown>> {
  const tech = await db.prepare(`SELECT id, full_name, employment_status, user_id FROM technicians WHERE business_id = ? AND id = ?`).bind(businessId, technicianId).first<Record<string, unknown>>()
  if (!tech) throw new ApiError(422, 'Choose a technician from this business.', { fields: { technicianId: 'Technician not found.' } })
  return tech
}

/* ---------- list ---------- */

jobs.get('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const isTech = auth.user.role === 'TECHNICIAN'
  const page = Math.max(1, Math.floor(Number(c.req.query('page') ?? 1)) || 1)
  const pageSize = Math.min(50, Math.max(5, Math.floor(Number(c.req.query('pageSize') ?? 8)) || 8))
  const where = ['j.business_id = ?']
  const params: unknown[] = [bid]
  if (isTech) {
    if (!auth.user.technicianId) {
      return c.json({ items: [], total: 0, page, pageSize, totalPages: 1 })
    }
    where.push('j.technician_id = ?')
    params.push(auth.user.technicianId)
  } else {
    const technicianId = text(c.req.query('technicianId'), 60)
    if (technicianId) {
      where.push('j.technician_id = ?')
      params.push(technicianId)
    }
  }
  const status = text(c.req.query('status'), 20)
  if (status && STATUSES.includes(status)) {
    where.push('j.status = ?')
    params.push(status)
  }
  const priority = text(c.req.query('priority'), 20)
  if (priority && PRIORITIES.includes(priority)) {
    where.push('j.priority = ?')
    params.push(priority)
  }
  const customerId = text(c.req.query('customerId'), 60)
  if (customerId && !isTech) {
    where.push('j.customer_id = ?')
    params.push(customerId)
  }
  const from = text(c.req.query('from'), 10)
  const to = text(c.req.query('to'), 10)
  if (validDate(from)) {
    where.push('j.scheduled_date >= ?')
    params.push(from)
  }
  if (validDate(to)) {
    where.push('j.scheduled_date <= ?')
    params.push(to)
  }
  const search = text(c.req.query('search'), 100)
  if (search) {
    where.push(`(j.title LIKE ? ESCAPE '\\' OR j.job_number LIKE ? ESCAPE '\\' OR j.service_address LIKE ? ESCAPE '\\' OR (c.first_name || ' ' || c.last_name) LIKE ? ESCAPE '\\')`)
    const q = like(search)
    params.push(q, q, q, q)
  }
  const clause = where.join(' AND ')
  const countRow = await db.prepare(`SELECT COUNT(*) AS n FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE ${clause}`).bind(...params).first<{ n: number }>()
  const total = Number(countRow?.n ?? 0)
  const rows = await db
    .prepare(`${JOB_SELECT} WHERE ${clause} ORDER BY j.scheduled_date DESC, j.start_time DESC, j.created_at DESC LIMIT ? OFFSET ?`)
    .bind(...params, pageSize, (page - 1) * pageSize)
    .all<Record<string, unknown>>()
  return c.json({
    items: rows.results.map((row) => {
      const job = mapJob(row)
      return isTech
        ? {
            ...job,
            internalNotes: null,
            serviceChargeCents: undefined,
            labourChargeCents: undefined,
            partsCostCents: undefined,
            additionalChargeCents: undefined,
            discountCents: undefined,
            taxRatePercent: undefined,
            taxCents: undefined,
            totalPriceCents: undefined,
          }
        : job
    }),
    total,
    page,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  })
})

/* ---------- options ---------- */

jobs.get('/options', requireStaff, async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const rows = await db
    .prepare(
      `SELECT j.id, j.job_number, j.title, j.customer_id, j.status, j.is_demo, (c.first_name || ' ' || c.last_name) AS customer_name
       FROM jobs j JOIN customers c ON c.id = j.customer_id WHERE j.business_id = ? ORDER BY j.created_at DESC LIMIT 500`,
    )
    .bind(bid)
    .all<Record<string, unknown>>()
  return c.json({
    items: rows.results.map((r) => ({
      id: String(r.id),
      jobNumber: String(r.job_number),
      title: String(r.title),
      customerId: String(r.customer_id),
      customerName: String(r.customer_name),
      status: String(r.status),
      isDemo: Boolean(r.is_demo),
    })),
  })
})

/* ---------- calendar ---------- */

jobs.get('/calendar', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const start = text(c.req.query('start'), 10)
  const end = text(c.req.query('end'), 10)
  if (!validDate(start) || !validDate(end)) throw new ApiError(422, 'Choose a valid calendar date range.')
  const span = (Date.parse(end + 'T00:00:00Z') - Date.parse(start + 'T00:00:00Z')) / 86_400_000
  if (span < 0 || span > 62) throw new ApiError(422, 'Calendar range must be between 1 and 63 days.')
  const where = ['j.business_id = ?', 'j.scheduled_date BETWEEN ? AND ?']
  const params: unknown[] = [bid, start, end]
  if (auth.user.role === 'TECHNICIAN') {
    if (!auth.user.technicianId) return c.json({ items: [] })
    where.push('j.technician_id = ?')
    params.push(auth.user.technicianId)
  } else {
    const technicianId = text(c.req.query('technicianId'), 60)
    if (technicianId) {
      where.push('j.technician_id = ?')
      params.push(technicianId)
    }
  }
  const status = text(c.req.query('status'), 20)
  if (status && STATUSES.includes(status)) {
    where.push('j.status = ?')
    params.push(status)
  }
  const rows = await db
    .prepare(`${JOB_SELECT} WHERE ${where.join(' AND ')} ORDER BY j.scheduled_date ASC, j.start_time ASC LIMIT 600`)
    .bind(...params)
    .all<Record<string, unknown>>()
  return c.json({
    items: rows.results.map((j) => ({
      id: String(j.id),
      jobNumber: String(j.job_number),
      title: String(j.title),
      customerId: String(j.customer_id),
      customerName: String(j.customer_name),
      technicianId: (j.technician_id as string | null) ?? null,
      technicianName: (j.technician_name as string | null) ?? null,
      scheduledDate: String(j.scheduled_date),
      startTime: String(j.start_time),
      estimatedDurationMinutes: Number(j.estimated_duration_minutes),
      priority: String(j.priority),
      status: String(j.status),
      isDemo: Boolean(j.is_demo),
    })),
  })
})

/* ---------- create ---------- */

jobs.post('/', requireStaff, async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const fields: Record<string, string> = {}
  const title = text(body.title, 140)
  const customerId = text(body.customerId, 60)
  const serviceAddress = text(body.serviceAddress, 300)
  const description = nullableText(body.description, 2000)
  let technicianId = nullableText(body.technicianId, 60)
  const scheduledDate = text(body.scheduledDate, 10)
  const startTime = text(body.startTime, 5)
  const settings = await getSettingsRow(db, bid)
  const duration = body.estimatedDurationMinutes === undefined ? Number(settings.default_job_duration_minutes) : Number(body.estimatedDurationMinutes)
  const priority = text(body.priority, 20) || String(settings.default_priority)
  const status = text(body.status, 20) || 'New'
  const internalNotes = nullableText(body.internalNotes, 2000)

  if (title.length < 3) fields.title = 'Enter a short job title (at least 3 characters).'
  if (!customerId) fields.customerId = 'Choose a customer.'
  if (!serviceAddress) fields.serviceAddress = 'Enter the service address.'
  if (!validDate(scheduledDate)) fields.scheduledDate = 'Choose a valid scheduled date.'
  if (!TIME_RE.test(startTime)) fields.startTime = 'Choose a valid start time.'
  if (!Number.isInteger(duration) || duration < 15 || duration > 720) fields.estimatedDurationMinutes = 'Duration must be between 15 minutes and 12 hours.'
  if (!PRIORITIES.includes(priority)) fields.priority = 'Choose a priority.'
  if (!STATUSES.includes(status)) fields.status = 'Choose a valid status.'
  if (technicianId === '') technicianId = null
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })

  const customer = await db.prepare(`SELECT id FROM customers WHERE business_id = ? AND id = ?`).bind(bid, customerId).first()
  if (!customer) throw new ApiError(422, 'Choose a customer from this business.', { fields: { customerId: 'Customer not found.' } })

  let tech: Record<string, unknown> | null = null
  if (technicianId) {
    tech = await activeTechnician(db, bid, technicianId)
    if (tech.employment_status !== 'Active') {
      throw new ApiError(422, 'Inactive technicians cannot be assigned new jobs.', { fields: { technicianId: 'This technician is inactive. Choose an active technician.' } })
    }
  }

  if (tech && status !== 'Completed' && status !== 'Cancelled') {
    const conflicts = await findConflicts(db, bid, technicianId!, scheduledDate, startTime, duration, null)
    if (conflicts.length && body.overrideConflict !== true) {
      throw new ApiError(409, 'This technician already has another job during that time.', { code: 'schedule_conflict', conflicts })
    }
  }

  const breakdown = parseBreakdownInput(body)
  const t = now()
  const jobId = id()
  const jobNumber = nextNumber('job', settings as never)
  const completedAt = status === 'Completed' ? t : null
  const isDemo = 0
  const jobStatements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO jobs (id, business_id, job_number, title, customer_id, service_address, description, technician_id, scheduled_date, start_time, estimated_duration_minutes, priority, status, internal_notes, is_demo, created_by, completed_at, created_at, updated_at,
           service_charge_cents, labour_charge_cents, parts_cost_cents, additional_charge_cents, discount_cents, tax_rate_percent, tax_cents, total_price_cents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        jobId, bid, jobNumber, title, customerId, serviceAddress, description, technicianId, scheduledDate, startTime, duration, priority, status, internalNotes, isDemo, auth.user.id, completedAt, t, t,
        breakdown.serviceChargeCents, breakdown.labourChargeCents, breakdown.partsCostCents, breakdown.additionalChargeCents, breakdown.discountCents, breakdown.taxRatePercent, breakdown.taxCents, breakdown.totalCents,
      ),
  ]
  breakdown.items.forEach((item, i) => {
    jobStatements.push(
      db
        .prepare(`INSERT INTO job_cost_items (id, business_id, job_id, description, quantity, unit_price_cents, category, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id(), bid, jobId, item.description, item.quantity, item.unitPriceCents, item.category ?? 'custom', i),
    )
  })
  jobStatements.push(bumpCounterStatement(db, bid, 'job'))
  await db.batch(jobStatements)
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'job_created', entityType: 'job', entityId: jobId, summary: `Job ${jobNumber} · ${title} was created.` })
  if (status === 'Completed') await calculateEarningForJob(db, bid, jobId, auth.user.id)
  const techUserId = (tech?.user_id as string | null) ?? null
  if (techUserId) {
    await notifyUsers(db, {
      businessId: bid,
      userIds: [techUserId],
      type: 'job_assigned',
      title: 'New job assigned',
      body: `${jobNumber} · ${title} is scheduled for ${scheduledDate} at ${startTime}.`,
      link: `/app/jobs/${jobId}`,
    })
  }
  const row = await db.prepare(`${JOB_SELECT} WHERE j.business_id = ? AND j.id = ?`).bind(bid, jobId).first<Record<string, unknown>>()
  const costRows = await db.prepare(`SELECT * FROM job_cost_items WHERE business_id = ? AND job_id = ? ORDER BY position`).bind(bid, jobId).all<Record<string, unknown>>()
  return c.json({
    job: {
      ...mapJob(row!),
      costItems: costRows.results.map((r) => ({ id: String(r.id), description: String(r.description), quantity: Number(r.quantity), unitPriceCents: Number(r.unit_price_cents), category: String(r.category ?? 'custom') })),
    },
  }, 201)
})

/* ---------- detail ---------- */

jobs.get('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const row = await loadJob(db, auth, c.req.param('id'))
  const jobId = String(row.id)
  const staff = isStaff(auth)
  const [notes, attachments, activity, costRows] = await db.batch([
    db
      .prepare(`SELECT n.*, u.name AS author_name FROM job_notes n LEFT JOIN users u ON u.id = n.author_id WHERE n.business_id = ? AND n.job_id = ? ORDER BY n.created_at DESC`)
      .bind(bid, jobId),
    db
      .prepare(`SELECT a.*, u.name AS uploader_name FROM job_attachments a LEFT JOIN users u ON u.id = a.uploaded_by WHERE a.business_id = ? AND a.job_id = ? ORDER BY a.created_at DESC`)
      .bind(bid, jobId),
    db
      .prepare(`SELECT l.*, u.name AS user_name FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id WHERE l.business_id = ? AND l.entity_type = 'job' AND l.entity_id = ? ORDER BY l.created_at DESC LIMIT 30`)
      .bind(bid, jobId),
    db.prepare(`SELECT * FROM job_cost_items WHERE business_id = ? AND job_id = ? ORDER BY position`).bind(bid, jobId),
  ])
  const notesOut: JobNote[] = (notes.results as Record<string, unknown>[]).map((n) => ({
    id: String(n.id),
    jobId: String(n.job_id),
    authorId: String(n.author_id ?? ''),
    authorName: String(n.author_name ?? 'Former team member'),
    note: String(n.note),
    createdAt: Number(n.created_at),
  }))
  const attachmentsOut: JobAttachment[] = (attachments.results as Record<string, unknown>[]).map((a) => ({
    id: String(a.id),
    jobId: String(a.job_id),
    fileName: String(a.file_name),
    contentType: String(a.content_type),
    size: Number(a.size),
    uploadedBy: (a.uploaded_by as string | null) ?? null,
    uploaderName: (a.uploader_name as string | null) ?? null,
    createdAt: Number(a.created_at),
  }))
  const activityOut = (activity.results as Record<string, unknown>[]).map((a) => ({
    id: String(a.id),
    action: String(a.action),
    entityType: String(a.entity_type),
    entityId: (a.entity_id as string | null) ?? null,
    summary: String(a.summary),
    userName: (a.user_name as string | null) ?? null,
    createdAt: Number(a.created_at),
  }))
  let estimates: Record<string, unknown>[] = []
  let invoices: Record<string, unknown>[] = []
  if (staff) {
    const [estRows, invRows] = await db.batch([
      db.prepare(`SELECT id, estimate_number, status, issue_date, expiration_date, total_cents, is_demo FROM estimates WHERE business_id = ? AND job_id = ? ORDER BY created_at DESC`).bind(bid, jobId),
      db.prepare(`SELECT id, invoice_number, status, issue_date, due_date, total_cents, paid_amount_cents, is_demo FROM invoices WHERE business_id = ? AND job_id = ? ORDER BY created_at DESC`).bind(bid, jobId),
    ])
    estimates = (estRows.results as Record<string, unknown>[]).map((e) => ({
      id: String(e.id),
      estimateNumber: String(e.estimate_number),
      status: String(e.status),
      issueDate: String(e.issue_date),
      expirationDate: String(e.expiration_date),
      totalCents: Number(e.total_cents),
      isDemo: Boolean(e.is_demo),
    }))
    invoices = (invRows.results as Record<string, unknown>[]).map((i) => ({
      id: String(i.id),
      invoiceNumber: String(i.invoice_number),
      status: String(i.status),
      issueDate: String(i.issue_date),
      dueDate: String(i.due_date),
      totalCents: Number(i.total_cents),
      paidAmountCents: Number(i.paid_amount_cents),
      outstandingCents: Math.max(0, Number(i.total_cents) - Number(i.paid_amount_cents)),
      isDemo: Boolean(i.is_demo),
    }))
  }
  const costItems = (costRows.results as Record<string, unknown>[]).map((r) => ({ id: String(r.id), description: String(r.description), quantity: Number(r.quantity), unitPriceCents: Number(r.unit_price_cents), category: String(r.category ?? 'custom') }))
  const jobOut = mapJob(row)
  return c.json({
    job: staff
      ? { ...jobOut, internalNotes: (row.internal_notes as string | null) ?? null, costItems }
      : {
          ...jobOut,
          internalNotes: null,
          serviceChargeCents: undefined,
          labourChargeCents: undefined,
          partsCostCents: undefined,
          additionalChargeCents: undefined,
          discountCents: undefined,
          taxRatePercent: undefined,
          taxCents: undefined,
          totalPriceCents: undefined,
          costItems: [],
        },
    notes: notesOut,
    attachments: attachmentsOut,
    estimates,
    invoices,
    activity: activityOut,
    access: { canEdit: staff, canViewFinancials: staff },
    capabilities: { files: Boolean(c.env.FILES) },
  })
})

/* ---------- update ---------- */

jobs.patch('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const jobId = c.req.param('id')
  const existing = await loadJob(db, auth, jobId)
  const body = await readBody(c)
  const t = now()

  if (auth.user.role === 'TECHNICIAN') {
    const extraKeys = Object.keys(body).filter((key) => key !== 'status')
    if (extraKeys.length) throw new ApiError(403, 'Technicians can only update the job status or add notes and photos on assigned jobs.')
    const status = text(body.status, 20)
    if (!STATUSES.includes(status)) throw new ApiError(422, 'Choose a valid job status.', { fields: { status: 'Choose a valid status.' } })
    if (status === existing.status) return c.json({ ok: true })
    const completedAt = status === 'Completed' ? t : null
    await db.prepare(`UPDATE jobs SET status = ?, completed_at = ?, updated_at = ? WHERE business_id = ? AND id = ?`).bind(status, completedAt, t, bid, jobId).run()
    if (status === 'Completed') await calculateEarningForJob(db, bid, jobId, auth.user.id)
    const summary = `${existing.job_number} · ${existing.title}: status changed from ${existing.status} to ${status}.`
    await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'job_status_changed', entityType: 'job', entityId: jobId, summary, isDemo: Number(existing.is_demo) })
    const staff = await staffUserIds(db, bid)
    await notifyUsers(db, { businessId: bid, userIds: staff, type: 'job_status', title: `Job ${existing.job_number} is now ${status}`, body: `${existing.title} was updated by ${auth.user.name}.`, link: `/app/jobs/${jobId}`, isDemo: Number(existing.is_demo) })
    return c.json({ ok: true, status })
  }

  if (!isStaff(auth)) throw new ApiError(403, 'You do not have permission to do this.')

  const fields: Record<string, string> = {}
  const next = {
    title: body.title === undefined ? String(existing.title) : text(body.title, 140),
    customerId: body.customerId === undefined ? String(existing.customer_id) : text(body.customerId, 60),
    serviceAddress: body.serviceAddress === undefined ? String(existing.service_address) : text(body.serviceAddress, 300),
    description: body.description === undefined ? ((existing.description as string | null) ?? null) : nullableText(body.description, 2000),
    technicianId: body.technicianId === undefined ? ((existing.technician_id as string | null) ?? null) : nullableText(body.technicianId, 60),
    scheduledDate: body.scheduledDate === undefined ? String(existing.scheduled_date) : text(body.scheduledDate, 10),
    startTime: body.startTime === undefined ? String(existing.start_time) : text(body.startTime, 5),
    estimatedDurationMinutes: body.estimatedDurationMinutes === undefined ? Number(existing.estimated_duration_minutes) : Number(body.estimatedDurationMinutes),
    priority: body.priority === undefined ? String(existing.priority) : text(body.priority, 20),
    status: body.status === undefined ? String(existing.status) : text(body.status, 20),
    internalNotes: body.internalNotes === undefined ? ((existing.internal_notes as string | null) ?? null) : nullableText(body.internalNotes, 2000),
  }
  if (next.title.length < 3) fields.title = 'Enter a short job title (at least 3 characters).'
  if (!next.customerId) fields.customerId = 'Choose a customer.'
  if (!next.serviceAddress) fields.serviceAddress = 'Enter the service address.'
  if (!validDate(next.scheduledDate)) fields.scheduledDate = 'Choose a valid scheduled date.'
  if (!TIME_RE.test(next.startTime)) fields.startTime = 'Choose a valid start time.'
  if (!Number.isInteger(next.estimatedDurationMinutes) || next.estimatedDurationMinutes < 15 || next.estimatedDurationMinutes > 720) fields.estimatedDurationMinutes = 'Duration must be between 15 minutes and 12 hours.'
  if (!PRIORITIES.includes(next.priority)) fields.priority = 'Choose a priority.'
  if (!STATUSES.includes(next.status)) fields.status = 'Choose a valid status.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })

  if (next.customerId !== existing.customer_id) {
    const customer = await db.prepare(`SELECT id FROM customers WHERE business_id = ? AND id = ?`).bind(bid, next.customerId).first()
    if (!customer) throw new ApiError(422, 'Choose a customer from this business.', { fields: { customerId: 'Customer not found.' } })
  }

  let tech: Record<string, unknown> | null = null
  const techChanged = next.technicianId !== ((existing.technician_id as string | null) ?? null)
  if (next.technicianId) {
    tech = await activeTechnician(db, bid, next.technicianId)
    if (techChanged && tech.employment_status !== 'Active') {
      throw new ApiError(422, 'Inactive technicians cannot be assigned new jobs.', { fields: { technicianId: 'This technician is inactive. Choose an active technician.' } })
    }
    if (next.status !== 'Completed' && next.status !== 'Cancelled') {
      const scheduleRelevant =
        techChanged ||
        next.scheduledDate !== existing.scheduled_date ||
        next.startTime !== existing.start_time ||
        next.estimatedDurationMinutes !== Number(existing.estimated_duration_minutes) ||
        next.status !== existing.status
      if (scheduleRelevant) {
        const conflicts = await findConflicts(db, bid, next.technicianId, next.scheduledDate, next.startTime, next.estimatedDurationMinutes, jobId)
        if (conflicts.length && body.overrideConflict !== true) {
          throw new ApiError(409, 'This technician already has another job during that time.', { code: 'schedule_conflict', conflicts })
        }
      }
    }
  }

  const statusChanged = next.status !== existing.status
  let completedAt = existing.completed_at === null || existing.completed_at === undefined ? null : Number(existing.completed_at)
  if (statusChanged) completedAt = next.status === 'Completed' ? t : null
  const existingCostRows = await db.prepare(`SELECT description, quantity, unit_price_cents, category FROM job_cost_items WHERE business_id = ? AND job_id = ? ORDER BY position`).bind(bid, jobId).all<Record<string, unknown>>()
  const hasCostInput = body.customItems !== undefined || body.items !== undefined
  const existingCostItems = existingCostRows.results.map((r) => ({ description: String(r.description), quantity: Number(r.quantity), unitPriceCents: Number(r.unit_price_cents), category: String(r.category ?? 'custom') }))
  const breakdown = parseBreakdownInput(
    body,
    {
      serviceChargeCents: Number(existing.service_charge_cents ?? 0),
      labourChargeCents: Number(existing.labour_charge_cents ?? 0),
      partsCostCents: Number(existing.parts_cost_cents ?? 0),
      additionalChargeCents: Number(existing.additional_charge_cents ?? 0),
      discountCents: Number(existing.discount_cents ?? 0),
      taxRatePercent: Number(existing.tax_rate_percent ?? 0),
    },
    hasCostInput ? undefined : existingCostItems,
  )
  const updateStatements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE jobs SET title = ?, customer_id = ?, service_address = ?, description = ?, technician_id = ?, scheduled_date = ?, start_time = ?, estimated_duration_minutes = ?, priority = ?, status = ?, internal_notes = ?, completed_at = ?, updated_at = ?,
           service_charge_cents = ?, labour_charge_cents = ?, parts_cost_cents = ?, additional_charge_cents = ?, discount_cents = ?, tax_rate_percent = ?, tax_cents = ?, total_price_cents = ?
         WHERE business_id = ? AND id = ?`,
      )
      .bind(
        next.title, next.customerId, next.serviceAddress, next.description, next.technicianId, next.scheduledDate, next.startTime, next.estimatedDurationMinutes, next.priority, next.status, next.internalNotes, completedAt, t,
        breakdown.serviceChargeCents, breakdown.labourChargeCents, breakdown.partsCostCents, breakdown.additionalChargeCents, breakdown.discountCents, breakdown.taxRatePercent, breakdown.taxCents, breakdown.totalCents,
        bid, jobId,
      ),
    db.prepare(`DELETE FROM job_cost_items WHERE business_id = ? AND job_id = ?`).bind(bid, jobId),
  ]
  breakdown.items.forEach((item, i) => {
    updateStatements.push(
      db
        .prepare(`INSERT INTO job_cost_items (id, business_id, job_id, description, quantity, unit_price_cents, category, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id(), bid, jobId, item.description, item.quantity, item.unitPriceCents, item.category ?? 'custom', i),
    )
  })
  await db.batch(updateStatements)
  if (next.status === 'Completed') await calculateEarningForJob(db, bid, jobId, auth.user.id)

  const summary = statusChanged
    ? `${existing.job_number} · ${next.title}: status changed from ${existing.status} to ${next.status}.`
    : techChanged && next.technicianId
      ? `Job ${existing.job_number} · ${next.title} was reassigned to ${tech?.full_name ?? 'a technician'}.`
      : `Job ${existing.job_number} · ${next.title} was updated.`
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: statusChanged ? 'job_status_changed' : 'job_updated', entityType: 'job', entityId: jobId, summary, isDemo: Number(existing.is_demo) })

  const techUserId = (tech?.user_id as string | null) ?? null
  if (statusChanged && techUserId) {
    await notifyUsers(db, {
      businessId: bid,
      userIds: [techUserId],
      type: 'job_status',
      title: `Job ${existing.job_number} is now ${next.status}`,
      body: `${next.title} was updated by ${auth.user.name}.`,
      link: `/app/jobs/${jobId}`,
      isDemo: Number(existing.is_demo),
    })
  } else if (techChanged && techUserId) {
    await notifyUsers(db, {
      businessId: bid,
      userIds: [techUserId],
      type: 'job_assigned',
      title: 'New job assigned',
      body: `${existing.job_number} · ${next.title} is scheduled for ${next.scheduledDate} at ${next.startTime}.`,
      link: `/app/jobs/${jobId}`,
      isDemo: Number(existing.is_demo),
    })
  }
  const row = await db.prepare(`${JOB_SELECT} WHERE j.business_id = ? AND j.id = ?`).bind(bid, jobId).first<Record<string, unknown>>()
  return c.json({ job: mapJob(row!) })
})

/* ---------- delete ---------- */

jobs.delete('/:id', requireStaff, async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const jobId = c.req.param('id')
  const existing = await loadJob(db, auth, jobId)
  const attachments = await db.prepare(`SELECT file_key FROM job_attachments WHERE business_id = ? AND job_id = ?`).bind(bid, jobId).all<{ file_key: string }>()
  await db.batch([
    db.prepare(`DELETE FROM job_cost_items WHERE business_id = ? AND job_id = ?`).bind(bid, jobId),
    db.prepare(`UPDATE estimates SET job_id = NULL WHERE business_id = ? AND job_id = ?`).bind(bid, jobId),
    db.prepare(`UPDATE invoices SET job_id = NULL WHERE business_id = ? AND job_id = ?`).bind(bid, jobId),
    db.prepare(`DELETE FROM job_notes WHERE business_id = ? AND job_id = ?`).bind(bid, jobId),
    db.prepare(`DELETE FROM job_attachments WHERE business_id = ? AND job_id = ?`).bind(bid, jobId),
    db.prepare(`DELETE FROM jobs WHERE business_id = ? AND id = ?`).bind(bid, jobId),
  ])
  if (c.env.FILES && attachments.results.length) {
    await c.env.FILES.delete(attachments.results.map((a) => a.file_key))
  }
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'job_deleted', entityType: 'job', entityId: null, summary: `Job ${existing.job_number} · ${existing.title} was deleted.`, isDemo: Number(existing.is_demo) })
  return c.json({ ok: true })
})

/* ---------- notes ---------- */

jobs.post('/:id/notes', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const jobId = c.req.param('id')
  const job = await loadJob(db, auth, jobId)
  const body = await readBody(c)
  const note = text(body.note, 2000)
  if (!note) throw new ApiError(422, 'Write a note before saving.', { fields: { note: 'Note cannot be empty.' } })
  const nid = id()
  const t = now()
  await db.prepare(`INSERT INTO job_notes (id, business_id, job_id, author_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`).bind(nid, bid, jobId, auth.user.id, note, t).run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'job_note_added', entityType: 'job', entityId: jobId, summary: `${auth.user.name} added a note to ${job.job_number} · ${job.title}.`, isDemo: Number(job.is_demo) })
  if (auth.user.role === 'TECHNICIAN') {
    const staff = await staffUserIds(db, bid)
    await notifyUsers(db, { businessId: bid, userIds: staff, type: 'job_note', title: `New note on ${job.job_number}`, body: `${auth.user.name}: ${note.slice(0, 140)}`, link: `/app/jobs/${jobId}`, isDemo: Number(job.is_demo) })
  } else {
    const techUserId = (job.technician_user_id as string | null) ?? null
    if (techUserId) {
      await notifyUsers(db, { businessId: bid, userIds: [techUserId], type: 'job_note', title: `New note on ${job.job_number}`, body: `${auth.user.name}: ${note.slice(0, 140)}`, link: `/app/jobs/${jobId}`, isDemo: Number(job.is_demo) })
    }
  }
  return c.json({ note: { id: nid, jobId, authorId: auth.user.id, authorName: auth.user.name, note, createdAt: t } }, 201)
})

/* ---------- attachments ---------- */

const ATTACHMENT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024

jobs.post('/:id/attachments', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const jobId = c.req.param('id')
  const job = await loadJob(db, auth, jobId)
  const bucket = c.env.FILES
  if (!bucket) throw new ApiError(503, 'Photo storage is not attached yet. Add R2 storage named FILES to enable job photos.')
  const count = await db.prepare(`SELECT COUNT(*) AS n FROM job_attachments WHERE business_id = ? AND job_id = ?`).bind(bid, jobId).first<{ n: number }>()
  if (Number(count?.n ?? 0) >= 20) throw new ApiError(422, 'This job already has 20 photos. Delete one before uploading another.')
  const form = await c.req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) throw new ApiError(422, 'Choose a photo to upload.')
  if (!ATTACHMENT_TYPES.has(file.type)) throw new ApiError(422, 'Upload a PNG, JPEG, WebP or GIF image.')
  if (file.size <= 0) throw new ApiError(422, 'The selected file is empty.')
  if (file.size > MAX_ATTACHMENT_BYTES) throw new ApiError(422, 'Photos must be 5 MB or smaller.')
  const aid = id()
  const key = `${bid}/jobs/${jobId}/${aid}`
  await bucket.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } })
  try {
    await db
      .prepare(`INSERT INTO job_attachments (id, business_id, job_id, file_key, file_name, content_type, size, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .bind(aid, bid, jobId, key, file.name.slice(0, 160) || 'photo', file.type, file.size, auth.user.id, now())
      .run()
  } catch (error) {
    await bucket.delete(key)
    throw error
  }
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'job_photo_added', entityType: 'job', entityId: jobId, summary: `${auth.user.name} added a photo to ${job.job_number}.`, isDemo: Number(job.is_demo) })
  return c.json({ attachment: { id: aid, jobId, fileName: file.name, contentType: file.type, size: file.size, uploadedBy: auth.user.id, uploaderName: auth.user.name, createdAt: now() } }, 201)
})

jobs.get('/:id/attachments/:attachmentId', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const jobId = c.req.param('id')
  await loadJob(db, auth, jobId)
  const bucket = c.env.FILES
  if (!bucket) throw new ApiError(404, 'Photo not found.')
  const row = await db
    .prepare(`SELECT file_key, content_type, file_name FROM job_attachments WHERE business_id = ? AND job_id = ? AND id = ?`)
    .bind(bid, jobId, c.req.param('attachmentId'))
    .first<{ file_key: string; content_type: string; file_name: string }>()
  if (!row) throw new ApiError(404, 'Photo not found.')
  const object = await bucket.get(row.file_key)
  if (!object) throw new ApiError(404, 'Photo not found.')
  return new Response(object.body, {
    headers: {
      'Content-Type': row.content_type,
      'Content-Disposition': `inline; filename="${row.file_name.replace(/[^a-zA-Z0-9._-]/g, '_')}"`,
      'Cache-Control': 'private, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

jobs.delete('/:id/attachments/:attachmentId', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const jobId = c.req.param('id')
  const job = await loadJob(db, auth, jobId)
  const row = await db
    .prepare(`SELECT file_key FROM job_attachments WHERE business_id = ? AND job_id = ? AND id = ?`)
    .bind(bid, jobId, c.req.param('attachmentId'))
    .first<{ file_key: string }>()
  if (!row) throw new ApiError(404, 'Photo not found.')
  await db.prepare(`DELETE FROM job_attachments WHERE business_id = ? AND job_id = ? AND id = ?`).bind(bid, jobId, c.req.param('attachmentId')).run()
  if (c.env.FILES) await c.env.FILES.delete(row.file_key)
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'job_photo_deleted', entityType: 'job', entityId: jobId, summary: `${auth.user.name} removed a photo from ${job.job_number}.`, isDemo: Number(job.is_demo) })
  return c.json({ ok: true })
})

