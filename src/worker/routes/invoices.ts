import { Hono } from 'hono'

import type { Invoice, LineItem, Payment } from '../../shared/types'
import { PAYMENT_METHODS } from '../../shared/types'
import { appOrigin, newToken, requireStaff, sha256Hex } from '../auth'
import { addDays, id, now, todayInTz } from '../db'
import type { AppContext } from '../env'
import {
  ApiError,
  readBody,
  bumpCounterStatement,
  getSettingsRow,
  logActivity,
  nextNumber,
  nullableText,
  refreshInvoiceStatuses,
  text,
  validDate,
  validateLineItems,
} from '../lib'

export const invoices = new Hono<AppContext>()
invoices.use('*', requireStaff)

const INVOICE_STATUSES = ['Draft', 'Sent', 'Partially Paid', 'Paid', 'Overdue', 'Cancelled']
const EDITABLE_STATUSES = ['Draft', 'Sent', 'Cancelled']

const INVOICE_SELECT = `
  SELECT i.*, (c.first_name || ' ' || c.last_name) AS customer_name, j.title AS job_title
  FROM invoices i
  JOIN customers c ON c.id = i.customer_id AND c.business_id = i.business_id
  LEFT JOIN jobs j ON j.id = i.job_id AND j.business_id = i.business_id`

function mapInvoice(row: Record<string, unknown>): Invoice {
  const total = Number(row.total_cents)
  const paid = Number(row.paid_amount_cents)
  return {
    id: String(row.id),
    invoiceNumber: String(row.invoice_number),
    customerId: String(row.customer_id),
    customerName: String(row.customer_name ?? ''),
    jobId: (row.job_id as string | null) ?? null,
    jobTitle: (row.job_title as string | null) ?? null,
    status: String(row.status) as Invoice['status'],
    issueDate: String(row.issue_date),
    dueDate: String(row.due_date),
    taxRatePercent: Number(row.tax_rate_percent),
    discountCents: Number(row.discount_cents),
    notes: (row.notes as string | null) ?? null,
    subtotalCents: Number(row.subtotal_cents),
    taxCents: Number(row.tax_cents),
    totalCents: total,
    paidAmountCents: paid,
    outstandingCents: Math.max(0, total - paid),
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

function mapPayments(rows: Record<string, unknown>[]): Payment[] {
  return rows.map((p) => ({
    id: String(p.id),
    invoiceId: String(p.invoice_id),
    amountCents: Number(p.amount_cents),
    method: String(p.method),
    reference: (p.reference as string | null) ?? null,
    paidAt: String(p.paid_at),
    note: (p.note as string | null) ?? null,
    recordedByName: (p.recorded_by_name as string | null) ?? null,
    isDemo: Boolean(p.is_demo),
    createdAt: Number(p.created_at),
  }))
}

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`
}

async function businessToday(db: D1Database, businessId: string): Promise<string> {
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(businessId).first<{ timezone: string }>()
  return todayInTz(business?.timezone ?? 'UTC')
}

async function loadInvoice(db: D1Database, businessId: string, invoiceId: string): Promise<Record<string, unknown>> {
  const row = await db.prepare(`${INVOICE_SELECT} WHERE i.business_id = ? AND i.id = ?`).bind(businessId, invoiceId).first<Record<string, unknown>>()
  if (!row) throw new ApiError(404, 'Invoice not found.')
  return row
}

invoices.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const today = await businessToday(db, bid)
  await refreshInvoiceStatuses(db, bid, today)
  const page = Math.max(1, Math.floor(Number(c.req.query('page') ?? 1)) || 1)
  const pageSize = Math.min(50, Math.max(5, Math.floor(Number(c.req.query('pageSize') ?? 8)) || 8))
  const where = ['i.business_id = ?']
  const params: unknown[] = [bid]
  const status = text(c.req.query('status'), 20)
  if (status && status === 'Unpaid') {
    where.push(`i.status IN ('Sent','Partially Paid','Overdue') AND i.total_cents > i.paid_amount_cents`)
  } else if (status && INVOICE_STATUSES.includes(status)) {
    where.push('i.status = ?')
    params.push(status)
  }
  const customerId = text(c.req.query('customerId'), 60)
  if (customerId) {
    where.push('i.customer_id = ?')
    params.push(customerId)
  }
  const search = text(c.req.query('search'), 100)
  if (search) {
    where.push(`(i.invoice_number LIKE ? ESCAPE '\\' OR (c.first_name || ' ' || c.last_name) LIKE ? ESCAPE '\\' OR COALESCE(j.title,'') LIKE ? ESCAPE '\\')`)
    const q = like(search)
    params.push(q, q, q)
  }
  const clause = where.join(' AND ')
  const countRow = await db
    .prepare(`SELECT COUNT(*) AS n FROM invoices i JOIN customers c ON c.id = i.customer_id LEFT JOIN jobs j ON j.id = i.job_id WHERE ${clause}`)
    .bind(...params)
    .first<{ n: number }>()
  const total = Number(countRow?.n ?? 0)
  const rows = await db
    .prepare(`${INVOICE_SELECT} WHERE ${clause} ORDER BY i.created_at DESC, i.issue_date DESC LIMIT ? OFFSET ?`)
    .bind(...params, pageSize, (page - 1) * pageSize)
    .all<Record<string, unknown>>()
  return c.json({ items: rows.results.map(mapInvoice), total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) })
})

function parseInvoiceInput(body: Record<string, unknown>, existing?: Record<string, unknown>) {
  const fields: Record<string, string> = {}
  const customerId = body.customerId === undefined && existing ? String(existing.customer_id) : text(body.customerId, 60)
  let jobId: string | null
  if (body.jobId === undefined) jobId = existing ? ((existing.job_id as string | null) ?? null) : null
  else jobId = nullableText(body.jobId, 60)
  const issueDate = body.issueDate === undefined && existing ? String(existing.issue_date) : text(body.issueDate, 10)
  const dueDate = body.dueDate === undefined && existing ? String(existing.due_date) : text(body.dueDate, 10)
  const notes = body.notes === undefined && existing ? ((existing.notes as string | null) ?? null) : nullableText(body.notes, 2000)
  const status = body.status === undefined ? (existing ? String(existing.status) : 'Draft') : text(body.status, 20)
  const discountRaw = body.discountCents === undefined && existing ? Number(existing.discount_cents) : body.discountCents
  const taxRaw = body.taxRatePercent === undefined && existing ? Number(existing.tax_rate_percent) : body.taxRatePercent
  if (!customerId) fields.customerId = 'Choose a customer.'
  if (!validDate(issueDate)) fields.issueDate = 'Choose a valid issue date.'
  if (!validDate(dueDate)) fields.dueDate = 'Choose a valid due date.'
  if (validDate(issueDate) && validDate(dueDate) && dueDate < issueDate) fields.dueDate = 'Due date cannot be before the issue date.'
  if (existing && !(EDITABLE_STATUSES.includes(status) || status === existing.status)) fields.status = 'Use a payment to mark an invoice paid, or choose Draft, Sent or Cancelled.'
  else if (!existing && status !== 'Draft') fields.status = 'New invoices start as Draft.'
  return { fields, customerId, jobId, issueDate, dueDate, notes, status, discountRaw, taxRaw }
}

invoices.post('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const settings = await getSettingsRow(db, bid)
  const today = await businessToday(db, bid)
  const merged: Record<string, unknown> = {
    status: 'Draft',
    issueDate: today,
    dueDate: addDays(today, Number(settings.payment_terms_days)),
    taxRatePercent: Number(settings.tax_rate_percent),
    discountCents: 0,
    ...body,
    status2: undefined,
  }
  merged.status = 'Draft'
  const input = parseInvoiceInput(merged)
  const { items, totals } = validateLineItems(body.items, input.discountRaw ?? 0, input.taxRaw ?? 0)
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
  const iid = id()
  const number = nextNumber('invoice', settings as never)
  const t = now()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO invoices (id, business_id, invoice_number, customer_id, job_id, status, issue_date, due_date, tax_rate_percent, discount_cents, notes, subtotal_cents, tax_cents, total_cents, paid_amount_cents, is_demo, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 'Draft', ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?, ?)`,
      )
      .bind(iid, bid, number, input.customerId, input.jobId, input.issueDate, input.dueDate, Number(input.taxRaw ?? 0), totals.discountCents, input.notes, totals.subtotalCents, totals.taxCents, totals.totalCents, auth.user.id, t, t),
  ]
  items.forEach((item, i) => {
    statements.push(
      db
        .prepare(`INSERT INTO invoice_items (id, business_id, invoice_id, description, quantity, unit_price_cents, position) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(id(), bid, iid, item.description, item.quantity, item.unitPriceCents, i),
    )
  })
  if (input.jobId) {
    statements.push(db.prepare(`UPDATE technician_earnings SET invoice_id = COALESCE(invoice_id, ?), updated_at = ? WHERE business_id = ? AND job_id = ?`).bind(iid, t, bid, input.jobId))
  }
  statements.push(bumpCounterStatement(db, bid, 'invoice'))
  await db.batch(statements)
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'invoice_created', entityType: 'invoice', entityId: iid, summary: `Invoice ${number} was created as a draft.` })
  const row = await loadInvoice(db, bid, iid)
  const itemRows = await db.prepare(`SELECT * FROM invoice_items WHERE business_id = ? AND invoice_id = ? ORDER BY position`).bind(bid, iid).all<Record<string, unknown>>()
  return c.json({ invoice: { ...mapInvoice(row), items: mapItems(itemRows.results), payments: [] } }, 201)
})

invoices.get('/:id', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const today = await businessToday(db, bid)
  await refreshInvoiceStatuses(db, bid, today)
  const row = await loadInvoice(db, bid, c.req.param('id'))
  const [items, payments, customer] = await db.batch([
    db.prepare(`SELECT * FROM invoice_items WHERE business_id = ? AND invoice_id = ? ORDER BY position`).bind(bid, row.id),
    db
      .prepare(`SELECT p.*, u.name AS recorded_by_name FROM payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.business_id = ? AND p.invoice_id = ? ORDER BY p.paid_at DESC, p.created_at DESC`)
      .bind(bid, row.id),
    db.prepare(`SELECT * FROM customers WHERE business_id = ? AND id = ?`).bind(bid, row.customer_id),
  ])
  const cRow = customer.results[0] as Record<string, unknown> | undefined
  return c.json({
    invoice: { ...mapInvoice(row), items: mapItems(items.results as Record<string, unknown>[]), payments: mapPayments(payments.results as Record<string, unknown>[]) },
    customer: cRow
      ? {
          firstName: String(cRow.first_name),
          lastName: String(cRow.last_name),
          companyName: (cRow.company_name as string | null) ?? null,
          email: (cRow.email as string | null) ?? null,
          phone: (cRow.phone as string | null) ?? null,
          billingAddress: (cRow.billing_address as string | null) ?? null,
          serviceAddress: (cRow.service_address as string | null) ?? null,
        }
      : null,
    today,
  })
})

invoices.patch('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const iid = c.req.param('id')
  const existing = await loadInvoice(db, bid, iid)
  const body = await readBody(c)
  const paid = Number(existing.paid_amount_cents)
  const locked = paid > 0 || existing.status === 'Paid' || existing.status === 'Cancelled'
  if (locked) {
    const keys = Object.keys(body).filter((key) => key !== 'notes')
    if (keys.length) throw new ApiError(409, existing.status === 'Cancelled' ? 'Cancelled invoices cannot be edited.' : 'This invoice has recorded payments. Only internal notes can be changed.')
    await db.prepare(`UPDATE invoices SET notes = ?, updated_at = ? WHERE business_id = ? AND id = ?`).bind(nullableText(body.notes, 2000), now(), bid, iid).run()
    return c.json({ invoice: mapInvoice(await loadInvoice(db, bid, iid)) })
  }
  const input = parseInvoiceInput(body, existing)
  const existingItems = await db.prepare(`SELECT description, quantity, unit_price_cents FROM invoice_items WHERE business_id = ? AND invoice_id = ? ORDER BY position`).bind(bid, iid).all<Record<string, unknown>>()
  const rawItems =
    body.items === undefined
      ? existingItems.results.map((r) => ({ description: r.description, quantity: Number(r.quantity), unitPriceCents: Number(r.unit_price_cents) }))
      : body.items
  const { items, totals } = validateLineItems(rawItems, input.discountRaw ?? 0, input.taxRaw ?? 0)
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
  const today = await businessToday(db, bid)
  let newStatus = input.status
  if (newStatus === 'Sent' && input.dueDate < today) newStatus = 'Overdue'
  if (newStatus === 'Overdue' && input.dueDate >= today) newStatus = 'Sent'
  const t = now()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE invoices SET customer_id = ?, job_id = ?, status = ?, issue_date = ?, due_date = ?, tax_rate_percent = ?, discount_cents = ?, notes = ?, subtotal_cents = ?, tax_cents = ?, total_cents = ?, updated_at = ? WHERE business_id = ? AND id = ?`,
      )
      .bind(input.customerId, input.jobId, newStatus, input.issueDate, input.dueDate, Number(input.taxRaw ?? 0), totals.discountCents, input.notes, totals.subtotalCents, totals.taxCents, totals.totalCents, t, bid, iid),
    db.prepare(`DELETE FROM invoice_items WHERE business_id = ? AND invoice_id = ?`).bind(bid, iid),
  ]
  items.forEach((item, i) => {
    statements.push(
      db
        .prepare(`INSERT INTO invoice_items (id, business_id, invoice_id, description, quantity, unit_price_cents, position) VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .bind(id(), bid, iid, item.description, item.quantity, item.unitPriceCents, i),
    )
  })
  await db.batch(statements)
  const statusChanged = newStatus !== existing.status
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: statusChanged ? 'invoice_status_changed' : 'invoice_updated',
    entityType: 'invoice',
    entityId: iid,
    summary: statusChanged ? `Invoice ${existing.invoice_number} status changed from ${existing.status} to ${newStatus}.` : `Invoice ${existing.invoice_number} was updated.`,
    isDemo: Number(existing.is_demo),
  })
  const row = await loadInvoice(db, bid, iid)
  const itemRows = await db.prepare(`SELECT * FROM invoice_items WHERE business_id = ? AND invoice_id = ? ORDER BY position`).bind(bid, iid).all<Record<string, unknown>>()
  return c.json({ invoice: { ...mapInvoice(row), items: mapItems(itemRows.results) } })
})

invoices.delete('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const iid = c.req.param('id')
  const existing = await loadInvoice(db, bid, iid)
  const payCount = await db.prepare(`SELECT COUNT(*) AS n FROM payments WHERE business_id = ? AND invoice_id = ?`).bind(bid, iid).first<{ n: number }>()
  if (Number(payCount?.n ?? 0) > 0 || Number(existing.paid_amount_cents) > 0) {
    throw new ApiError(409, 'Invoices with recorded payments cannot be deleted. Cancel the invoice instead.')
  }
  await db.batch([
    db.prepare(`DELETE FROM invoice_items WHERE business_id = ? AND invoice_id = ?`).bind(bid, iid),
    db.prepare(`DELETE FROM payments WHERE business_id = ? AND invoice_id = ?`).bind(bid, iid),
    db.prepare(`DELETE FROM invoices WHERE business_id = ? AND id = ?`).bind(bid, iid),
  ])
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'invoice_deleted', entityType: 'invoice', entityId: null, summary: `Invoice ${existing.invoice_number} was deleted.`, isDemo: Number(existing.is_demo) })
  return c.json({ ok: true })
})

invoices.post('/:id/payments', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const iid = c.req.param('id')
  const today = await businessToday(db, bid)
  await refreshInvoiceStatuses(db, bid, today)
  const existing = await loadInvoice(db, bid, iid)
  if (existing.is_demo) {
    throw new ApiError(409, 'Sample invoices cannot take payments. Create a real invoice to record a real payment. Sample invoices are removed when you clear sample data.', { code: 'demo_invoice' })
  }
  if (existing.status === 'Draft') throw new ApiError(409, 'Send the invoice before recording a payment.')
  if (existing.status === 'Cancelled') throw new ApiError(409, 'Cancelled invoices cannot take payments.')
  const total = Number(existing.total_cents)
  const paid = Number(existing.paid_amount_cents)
  const outstanding = Math.max(0, total - paid)
  if (outstanding <= 0) throw new ApiError(409, 'This invoice is already paid in full.')
  const body = await readBody(c)
  const amountCents = Number(body.amountCents)
  const method = text(body.method, 40)
  const paidAt = text(body.paidAt, 10) || today
  const reference = nullableText(body.reference, 120)
  const note = nullableText(body.note, 500)
  const idempotencyKey = text(body.idempotencyKey, 100) || null
  const fields: Record<string, string> = {}
  if (!Number.isInteger(amountCents) || amountCents <= 0) fields.amountCents = 'Enter a payment amount greater than zero.'
  else if (amountCents > outstanding) fields.amountCents = 'Payment cannot be more than the outstanding balance.'
  if (!PAYMENT_METHODS.includes(method as (typeof PAYMENT_METHODS)[number])) fields.method = 'Choose a payment method.'
  if (!validDate(paidAt)) fields.paidAt = 'Choose a valid payment date.'
  else if (paidAt > today) fields.paidAt = 'Payment date cannot be in the future.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  if (idempotencyKey) {
    const prior = await db
      .prepare(`SELECT p.*, u.name AS recorded_by_name FROM payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.business_id = ? AND p.idempotency_key = ?`)
      .bind(bid, idempotencyKey)
      .first<Record<string, unknown>>()
    if (prior) {
      const mapped = mapPayments([prior])[0]
      return c.json({ payment: mapped, duplicate: true, status: existing.status, paidAmountCents: paid, outstandingCents: outstanding }, 200)
    }
  }
  const newPaid = paid + amountCents
  const newStatus = newPaid >= total ? 'Paid' : (existing.due_date as string) < today ? 'Overdue' : 'Partially Paid'
  const pid = id()
  const t = now()
  try {
    await db.batch([
      db
        .prepare(`INSERT INTO payments (id, business_id, invoice_id, amount_cents, method, reference, paid_at, note, recorded_by, is_demo, idempotency_key, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(pid, bid, iid, amountCents, method, reference, paidAt, note, auth.user.id, Number(existing.is_demo), idempotencyKey, t),
      db.prepare(`UPDATE invoices SET paid_amount_cents = ?, status = ?, updated_at = ? WHERE business_id = ? AND id = ?`).bind(newPaid, newStatus, t, bid, iid),
      db.prepare(`UPDATE technician_earnings SET invoice_id = COALESCE(invoice_id, ?), updated_at = ? WHERE business_id = ? AND job_id = ?`).bind(iid, t, bid, (existing.job_id as string | null) ?? ''),
    ])
  } catch (error) {
    if (idempotencyKey) {
      const prior = await db
        .prepare(`SELECT p.*, u.name AS recorded_by_name FROM payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.business_id = ? AND p.idempotency_key = ?`)
        .bind(bid, idempotencyKey)
        .first<Record<string, unknown>>()
      if (prior) return c.json({ payment: mapPayments([prior])[0], duplicate: true, status: existing.status, paidAmountCents: paid, outstandingCents: outstanding }, 200)
    }
    throw error
  }
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'payment_recorded', entityType: 'invoice', entityId: iid, summary: `Payment recorded on ${existing.invoice_number} · ${existing.customer_name}.`, isDemo: Number(existing.is_demo) })
  return c.json({ payment: { id: pid, invoiceId: iid, amountCents, method, reference, paidAt, note, recordedByName: auth.user.name, isDemo: Boolean(existing.is_demo), createdAt: t }, status: newStatus, paidAmountCents: newPaid, outstandingCents: Math.max(0, total - newPaid) }, 201)
})

invoices.post('/:id/payment-link', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const iid = c.req.param('id')
  const today = await businessToday(db, bid)
  const existing = await loadInvoice(db, bid, iid)
  if (existing.is_demo) throw new ApiError(409, 'Sample invoices cannot take payments. Create a real invoice and send a payment link.', { code: 'demo_invoice' })
  if (existing.status === 'Draft') throw new ApiError(409, 'Send the invoice before creating a customer payment link.')
  if (existing.status === 'Cancelled') throw new ApiError(409, 'Cancelled invoices cannot take payments.')
  if (existing.status === 'Paid' || Number(existing.paid_amount_cents) >= Number(existing.total_cents)) throw new ApiError(409, 'This invoice is already paid in full.')
  const body = await readBody(c)
  const daysRaw = body.expiresInDays === undefined ? 7 : Number(body.expiresInDays)
  if (!Number.isInteger(daysRaw) || daysRaw < 1 || daysRaw > 30) throw new ApiError(422, 'Payment link expiry must be between 1 and 30 days.', { fields: { expiresInDays: 'Enter a number between 1 and 30.' } })
  const token = newToken()
  const tokenHash = await sha256Hex(token)
  const expiresAt = now() + daysRaw * 86_400_000
  await db
    .prepare(`INSERT INTO payment_links (id, business_id, invoice_id, token_hash, expires_at, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .bind(id(), bid, iid, tokenHash, expiresAt, auth.user.id, now())
    .run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'payment_link_created', entityType: 'invoice', entityId: iid, summary: `Customer payment link created for ${existing.invoice_number}, valid for ${daysRaw} day(s) (${today}).`, isDemo: Number(existing.is_demo) })
  const origin = appOrigin(c.env, c.req.raw)
  return c.json({ path: `/pay/${token}`, url: `${origin}/pay/${token}`, expiresAt }, 201)
})
