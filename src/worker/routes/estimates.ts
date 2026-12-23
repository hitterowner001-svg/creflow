import { Hono } from 'hono'

import type { Estimate, LineItem } from '../../shared/types'
import { requireStaff } from '../auth'
import { addDays, id, now, todayInTz } from '../db'
import type { AppContext } from '../env'
import {
  ApiError,
  breakdownToLineItems,
  parseBreakdownInput,
  readBody,
  bumpCounterStatement,
  getSettingsRow,
  logActivity,
  nextNumber,
  nullableText,
  refreshEstimateStatuses,
  text,
  validDate,
  validateLineItems,
} from '../lib'

export const estimates = new Hono<AppContext>()
estimates.use('*', requireStaff)

const ESTIMATE_STATUSES = ['Draft', 'Sent', 'Approved', 'Declined', 'Expired']

const ESTIMATE_SELECT = `
  SELECT e.*, (c.first_name || ' ' || c.last_name) AS customer_name, j.title AS job_title
  FROM estimates e
  JOIN customers c ON c.id = e.customer_id AND c.business_id = e.business_id
  LEFT JOIN jobs j ON j.id = e.job_id AND j.business_id = e.business_id`

function mapEstimate(row: Record<string, unknown>): Estimate {
  return {
    id: String(row.id),
    estimateNumber: String(row.estimate_number),
    customerId: String(row.customer_id),
    customerName: String(row.customer_name ?? ''),
    jobId: (row.job_id as string | null) ?? null,
    jobTitle: (row.job_title as string | null) ?? null,
    status: String(row.status) as Estimate['status'],
    issueDate: String(row.issue_date),
    expirationDate: String(row.expiration_date),
    taxRatePercent: Number(row.tax_rate_percent),
    discountCents: Number(row.discount_cents),
    serviceCents: Number(row.service_cents ?? 0),
    labourCents: Number(row.labour_cents ?? 0),
    partsCents: Number(row.parts_cents ?? 0),
    additionalCents: Number(row.additional_cents ?? 0),
    notes: (row.notes as string | null) ?? null,
    subtotalCents: Number(row.subtotal_cents),
    taxCents: Number(row.tax_cents),
    totalCents: Number(row.total_cents),
    convertedInvoiceId: (row.converted_invoice_id as string | null) ?? null,
    isDemo: Boolean(row.is_demo),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function mapItems(rows: Record<string, unknown>[]): LineItem[] {
  return rows.map((r) => ({
    id: String(r.id),
    description: String(r.description),
    quantity: Number(r.quantity),
    unitPriceCents: Number(r.unit_price_cents),
    category: (r.category as string | undefined) ?? 'custom',
  }))
}

function hasBreakdownInput(body: Record<string, unknown>): boolean {
  return ['serviceChargeCents', 'labourChargeCents', 'partsCostCents', 'additionalChargeCents', 'customItems'].some((key) => body[key] !== undefined)
}

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`
}

async function loadEstimate(db: D1Database, businessId: string, estimateId: string): Promise<Record<string, unknown>> {
  const row = await db.prepare(`${ESTIMATE_SELECT} WHERE e.business_id = ? AND e.id = ?`).bind(businessId, estimateId).first<Record<string, unknown>>()
  if (!row) throw new ApiError(404, 'Estimate not found.')
  return row
}

estimates.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  await refreshEstimateStatuses(db, bid, today)
  const page = Math.max(1, Math.floor(Number(c.req.query('page') ?? 1)) || 1)
  const pageSize = Math.min(50, Math.max(5, Math.floor(Number(c.req.query('pageSize') ?? 8)) || 8))
  const where = ['e.business_id = ?']
  const params: unknown[] = [bid]
  const status = text(c.req.query('status'), 20)
  if (status && ESTIMATE_STATUSES.includes(status)) {
    where.push('e.status = ?')
    params.push(status)
  }
  const customerId = text(c.req.query('customerId'), 60)
  if (customerId) {
    where.push('e.customer_id = ?')
    params.push(customerId)
  }
  const search = text(c.req.query('search'), 100)
  if (search) {
    where.push(`(e.estimate_number LIKE ? ESCAPE '\\' OR (c.first_name || ' ' || c.last_name) LIKE ? ESCAPE '\\' OR COALESCE(j.title,'') LIKE ? ESCAPE '\\')`)
    const q = like(search)
    params.push(q, q, q)
  }
  const clause = where.join(' AND ')
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM estimates e JOIN customers c ON c.id = e.customer_id LEFT JOIN jobs j ON j.id = e.job_id WHERE ${clause}`)
    .bind(...params)
    .first<{ n: number }>()
  const total = Number(countRow?.n ?? 0)
  const rows = await db
    .prepare(`${ESTIMATE_SELECT} WHERE ${clause} ORDER BY e.created_at DESC, e.issue_date DESC LIMIT ? OFFSET ?`)
    .bind(...params, pageSize, (page - 1) * pageSize)
    .all<Record<string, unknown>>()
  return c.json({ items: rows.results.map(mapEstimate), total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) })
})

function parseEstimateInput(body: Record<string, unknown>, existing?: Record<string, unknown>) {
  const fields: Record<string, string> = {}
  const customerId = body.customerId === undefined && existing ? String(existing.customer_id) : text(body.customerId, 60)
  let jobId: string | null
  if (body.jobId === undefined) jobId = existing ? ((existing.job_id as string | null) ?? null) : null
  else jobId = nullableText(body.jobId, 60)
  const issueDate = body.issueDate === undefined && existing ? String(existing.issue_date) : text(body.issueDate, 10)
  const expirationDate = body.expirationDate === undefined && existing ? String(existing.expiration_date) : text(body.expirationDate, 10)
  const notes = body.notes === undefined && existing ? ((existing.notes as string | null) ?? null) : nullableText(body.notes, 2000)
  const status = body.status === undefined ? (existing ? String(existing.status) : 'Draft') : text(body.status, 20)
  const discountRaw = body.discountCents === undefined && existing ? Number(existing.discount_cents) : body.discountCents
  const taxRaw = body.taxRatePercent === undefined && existing ? Number(existing.tax_rate_percent) : body.taxRatePercent
  if (!customerId) fields.customerId = 'Choose a customer.'
  if (!validDate(issueDate)) fields.issueDate = 'Choose a valid issue date.'
  if (!validDate(expirationDate)) fields.expirationDate = 'Choose a valid expiration date.'
  if (validDate(issueDate) && validDate(expirationDate) && expirationDate < issueDate) fields.expirationDate = 'Expiration date cannot be before the issue date.'
  if (!ESTIMATE_STATUSES.includes(status)) fields.status = 'Choose a valid status.'
  return { fields, customerId, jobId, issueDate, expirationDate, notes, status, discountRaw, taxRaw }
}

estimates.post('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const input = parseEstimateInput(body)
  let items: ReturnType<typeof validateLineItems>['items']
  let totals: { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number }
  let breakdown = { serviceCents: 0, labourCents: 0, partsCents: 0, additionalCents: 0 }
  if (hasBreakdownInput(body)) {
    const b = parseBreakdownInput(body, undefined, body.customItems ?? [])
    items = breakdownToLineItems(b).map((i) => ({ ...i, category: i.category ?? 'custom' }))
    if (items.length === 0) throw new ApiError(422, 'Add at least one charge or line item.', { fields: { items: 'Add a service charge or at least one line item.' } })
    totals = { subtotalCents: b.subtotalCents, discountCents: b.discountCents, taxCents: b.taxCents, totalCents: b.totalCents }
    breakdown = { serviceCents: b.serviceChargeCents, labourCents: b.labourChargeCents, partsCents: b.partsCostCents, additionalCents: b.additionalChargeCents }
  } else {
    const parsed = validateLineItems(body.items, input.discountRaw ?? 0, input.taxRaw ?? 0)
    items = parsed.items
    totals = parsed.totals
  }
  const fields = input.fields
  if (!fields.customerId) {
    const customer = await db.prepare(`SELECT id FROM customers WHERE business_id = ? AND id = ?`).bind(bid, input.customerId).first()
    if (!customer) fields.customerId = 'Choose a customer from this business.'
  }
  if (input.jobId) {
    const job = await db.prepare(`SELECT id FROM jobs WHERE business_id = ? AND id = ?`).bind(bid, input.jobId).first()
    if (!job) fields.jobId = 'Choose a job from this business or leave it blank.'
  }
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const settings = await getSettingsRow(db, bid)
  const eid = id()
  const itemIds = items.map(() => id())
  const t = now()
  const number = nextNumber('estimate', settings as never)
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO estimates (id, business_id, estimate_number, customer_id, job_id, status, issue_date, expiration_date, tax_rate_percent, discount_cents, notes, subtotal_cents, tax_cents, total_cents, service_cents, labour_cents, parts_cents, additional_cents, is_demo, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
      )
      .bind(
        eid, bid, number, input.customerId, input.jobId, input.status, input.issueDate, input.expirationDate,
        hasBreakdownInput(body) ? parseBreakdownInput(body, undefined, body.customItems ?? []).taxRatePercent : Number(input.taxRaw ?? 0),
        totals.discountCents, input.notes, totals.subtotalCents, totals.taxCents, totals.totalCents,
        breakdown.serviceCents, breakdown.labourCents, breakdown.partsCents, breakdown.additionalCents,
        auth.user.id, t, t,
      ),
  ]
  items.forEach((item, i) => {
    statements.push(
      db
        .prepare(`INSERT INTO estimate_items (id, business_id, estimate_id, description, quantity, unit_price_cents, category, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(itemIds[i], bid, eid, item.description, item.quantity, item.unitPriceCents, item.category ?? 'custom', i),
    )
  })
  statements.push(bumpCounterStatement(db, bid, 'estimate'))
  await db.batch(statements)
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'estimate_created', entityType: 'estimate', entityId: eid, summary: `Estimate ${number} was created.` })
  const row = await loadEstimate(db, bid, eid)
  const itemRows = await db.prepare(`SELECT * FROM estimate_items WHERE business_id = ? AND estimate_id = ? ORDER BY position`).bind(bid, eid).all<Record<string, unknown>>()
  return c.json({ estimate: { ...mapEstimate(row), items: mapItems(itemRows.results) } }, 201)
})

estimates.get('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  await refreshEstimateStatuses(db, bid, todayInTz(business?.timezone ?? 'UTC'))
  const row = await loadEstimate(db, bid, c.req.param('id'))
  const items = await db.prepare(`SELECT * FROM estimate_items WHERE business_id = ? AND estimate_id = ? ORDER BY position`).bind(bid, row.id).all<Record<string, unknown>>()
  return c.json({ estimate: { ...mapEstimate(row), items: mapItems(items.results) } })
})

estimates.patch('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const eid = c.req.param('id')
  const existing = await loadEstimate(db, bid, eid)
  if (existing.converted_invoice_id) throw new ApiError(409, 'This estimate was converted to an invoice and can no longer be edited.')
  const body = await readBody(c)
  const input = parseEstimateInput(body, existing)
  const existingItems = await db.prepare(`SELECT description, quantity, unit_price_cents, category FROM estimate_items WHERE business_id = ? AND estimate_id = ? ORDER BY position`).bind(bid, eid).all<Record<string, unknown>>()
  const rawItems =
    body.items === undefined
      ? existingItems.results.map((r) => ({ description: r.description, quantity: Number(r.quantity), unitPriceCents: Number(r.unit_price_cents), category: r.category ?? 'custom' }))
      : body.items
  let items: ReturnType<typeof validateLineItems>['items']
  let totals: { subtotalCents: number; discountCents: number; taxCents: number; totalCents: number }
  let breakdown = { serviceCents: 0, labourCents: 0, partsCents: 0, additionalCents: 0 }
  if (hasBreakdownInput(body)) {
    const b = parseBreakdownInput(
      body,
      {
        serviceChargeCents: Number(existing.service_cents ?? 0),
        labourChargeCents: Number(existing.labour_cents ?? 0),
        partsCostCents: Number(existing.parts_cents ?? 0),
        additionalChargeCents: Number(existing.additional_cents ?? 0),
        discountCents: Number(existing.discount_cents ?? 0),
        taxRatePercent: Number(existing.tax_rate_percent ?? 0),
      },
      body.customItems !== undefined ? body.customItems : existingItems.results.filter((r) => String(r.category ?? 'custom') === 'custom').map((r) => ({ description: r.description, quantity: Number(r.quantity), unitPriceCents: Number(r.unit_price_cents) })),
    )
    items = breakdownToLineItems(b).map((i) => ({ ...i, category: i.category ?? 'custom' }))
    if (items.length === 0) throw new ApiError(422, 'Add at least one charge or line item.', { fields: { items: 'Add a service charge or at least one line item.' } })
    totals = { subtotalCents: b.subtotalCents, discountCents: b.discountCents, taxCents: b.taxCents, totalCents: b.totalCents }
    breakdown = { serviceCents: b.serviceChargeCents, labourCents: b.labourChargeCents, partsCents: b.partsCostCents, additionalCents: b.additionalChargeCents }
    input.taxRaw = b.taxRatePercent
    input.discountRaw = b.discountCents
  } else {
    const parsed = validateLineItems(rawItems, input.discountRaw ?? 0, input.taxRaw ?? 0)
    items = parsed.items
    totals = parsed.totals
  }
  const fields = input.fields
  if (!fields.customerId) {
    const customer = await db.prepare(`SELECT id FROM customers WHERE business_id = ? AND id = ?`).bind(bid, input.customerId).first()
    if (!customer) fields.customerId = 'Choose a customer from this business.'
  }
  if (input.jobId) {
    const job = await db.prepare(`SELECT id FROM jobs WHERE business_id = ? AND id = ?`).bind(bid, input.jobId).first()
    if (!job) fields.jobId = 'Choose a job from this business or leave it blank.'
  }
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE estimates SET customer_id = ?, job_id = ?, status = ?, issue_date = ?, expiration_date = ?, tax_rate_percent = ?, discount_cents = ?, notes = ?, subtotal_cents = ?, tax_cents = ?, total_cents = ?, service_cents = ?, labour_cents = ?, parts_cents = ?, additional_cents = ?, updated_at = ? WHERE business_id = ? AND id = ?`,
      )
      .bind(input.customerId, input.jobId, input.status, input.issueDate, input.expirationDate, Number(input.taxRaw ?? 0), totals.discountCents, input.notes, totals.subtotalCents, totals.taxCents, totals.totalCents, breakdown.serviceCents, breakdown.labourCents, breakdown.partsCents, breakdown.additionalCents, now(), bid, eid),
    db.prepare(`DELETE FROM estimate_items WHERE business_id = ? AND estimate_id = ?`).bind(bid, eid),
  ]
  items.forEach((item, i) => {
    statements.push(
      db
        .prepare(`INSERT INTO estimate_items (id, business_id, estimate_id, description, quantity, unit_price_cents, category, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id(), bid, eid, item.description, item.quantity, item.unitPriceCents, item.category ?? 'custom', i),
    )
  })
  await db.batch(statements)
  const statusChanged = input.status !== existing.status
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: statusChanged ? 'estimate_status_changed' : 'estimate_updated',
    entityType: 'estimate',
    entityId: eid,
    summary: statusChanged ? `Estimate ${existing.estimate_number} status changed from ${existing.status} to ${input.status}.` : `Estimate ${existing.estimate_number} was updated.`,
    isDemo: Number(existing.is_demo),
  })
  const row = await loadEstimate(db, bid, eid)
  const itemRows = await db.prepare(`SELECT * FROM estimate_items WHERE business_id = ? AND estimate_id = ? ORDER BY position`).bind(bid, eid).all<Record<string, unknown>>()
  return c.json({ estimate: { ...mapEstimate(row), items: mapItems(itemRows.results) } })
})

estimates.delete('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const eid = c.req.param('id')
  const existing = await loadEstimate(db, bid, eid)
  if (existing.converted_invoice_id) throw new ApiError(409, 'Converted estimates cannot be deleted because they are linked to an invoice.')
  await db.batch([
    db.prepare(`DELETE FROM estimate_items WHERE business_id = ? AND estimate_id = ?`).bind(bid, eid),
    db.prepare(`DELETE FROM estimates WHERE business_id = ? AND id = ?`).bind(bid, eid),
  ])
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'estimate_deleted', entityType: 'estimate', entityId: null, summary: `Estimate ${existing.estimate_number} was deleted.`, isDemo: Number(existing.is_demo) })
  return c.json({ ok: true })
})

estimates.post('/:id/convert', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const eid = c.req.param('id')
  const existing = await loadEstimate(db, bid, eid)
  if (existing.converted_invoice_id) throw new ApiError(409, 'This estimate has already been converted to an invoice.')
  if (existing.status !== 'Approved') throw new ApiError(409, 'Only approved estimates can be converted to an invoice.')
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  const settings = await getSettingsRow(db, bid)
  const itemsRows = await db.prepare(`SELECT * FROM estimate_items WHERE business_id = ? AND estimate_id = ? ORDER BY position`).bind(bid, eid).all<Record<string, unknown>>()
  const items = mapItems(itemsRows.results)
  if (items.length === 0) throw new ApiError(409, 'This estimate has no line items to invoice.')
  let jobId = (existing.job_id as string | null) ?? null
  if (jobId) {
    const job = await db.prepare(`SELECT id FROM jobs WHERE business_id = ? AND id = ?`).bind(bid, jobId).first()
    if (!job) jobId = null
  }
  const invoiceId = id()
  const invoiceNumber = nextNumber('invoice', settings as never)
  const dueDate = addDays(today, Number(settings.payment_terms_days))
  const t = now()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO invoices (id, business_id, invoice_number, customer_id, job_id, status, issue_date, due_date, tax_rate_percent, discount_cents, notes, subtotal_cents, tax_cents, total_cents, paid_amount_cents, is_demo, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?)`,
      )
      .bind(
        invoiceId,
        bid,
        invoiceNumber,
        existing.customer_id,
        jobId,
        today,
        dueDate,
        Number(existing.tax_rate_percent),
        Number(existing.discount_cents),
        existing.notes ?? null,
        Number(existing.subtotal_cents),
        Number(existing.tax_cents),
        Number(existing.total_cents),
        Number(existing.is_demo),
        auth.user.id,
        t,
        t,
      ),
  ]
  items.forEach((item, i) => {
    statements.push(
      db
        .prepare(`INSERT INTO invoice_items (id, business_id, invoice_id, description, quantity, unit_price_cents, category, position) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(id(), bid, invoiceId, item.description, item.quantity, item.unitPriceCents, item.category ?? 'custom', i),
    )
  })
  if (jobId) {
    statements.push(db.prepare(`UPDATE technician_earnings SET invoice_id = COALESCE(invoice_id, ?), updated_at = ? WHERE business_id = ? AND job_id = ?`).bind(invoiceId, t, bid, jobId))
  }
  statements.push(db.prepare(`UPDATE estimates SET converted_invoice_id = ?, updated_at = ? WHERE business_id = ? AND id = ? AND converted_invoice_id IS NULL`).bind(invoiceId, t, bid, eid))
  statements.push(bumpCounterStatement(db, bid, 'invoice'))
  await db.batch(statements)
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'estimate_converted', entityType: 'estimate', entityId: eid, summary: `Estimate ${existing.estimate_number} was converted to invoice ${invoiceNumber}.`, isDemo: Number(existing.is_demo) })
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'invoice_created', entityType: 'invoice', entityId: invoiceId, summary: `Invoice ${invoiceNumber} was created from estimate ${existing.estimate_number}.`, isDemo: Number(existing.is_demo) })
  return c.json({ invoiceId, invoiceNumber }, 201)
})
