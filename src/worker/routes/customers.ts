import { Hono } from 'hono'

import type { Customer } from '../../shared/types'
import { requireStaff } from '../auth'
import { id, now } from '../db'
import type { AppContext } from '../env'
import { ApiError, readBody, assert, isEmail, logActivity, nullableText, text } from '../lib'

export const customers = new Hono<AppContext>()
customers.use('*', requireStaff)

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`
}

function mapCustomer(row: Record<string, unknown>): Customer {
  return {
    id: String(row.id),
    firstName: String(row.first_name),
    lastName: String(row.last_name),
    companyName: (row.company_name as string | null) ?? null,
    phone: (row.phone as string | null) ?? null,
    email: (row.email as string | null) ?? null,
    billingAddress: (row.billing_address as string | null) ?? null,
    serviceAddress: (row.service_address as string | null) ?? null,
    notes: (row.notes as string | null) ?? null,
    isDemo: Boolean(row.is_demo),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
    jobCount: row.job_count === undefined ? undefined : Number(row.job_count ?? 0),
    totalInvoicedCents: row.total_invoiced_cents === undefined ? undefined : Number(row.total_invoiced_cents ?? 0),
    outstandingCents: row.outstanding_cents === undefined ? undefined : Number(row.outstanding_cents ?? 0),
  }
}

const CUSTOMER_LIST_SELECT = `
  SELECT c.*,
    (SELECT COUNT(*) FROM jobs j WHERE j.business_id = c.business_id AND j.customer_id = c.id) AS job_count,
    (SELECT COALESCE(SUM(i.total_cents), 0) FROM invoices i WHERE i.business_id = c.business_id AND i.customer_id = c.id AND i.status NOT IN ('Draft','Cancelled')) AS total_invoiced_cents,
    (SELECT COALESCE(SUM(CASE WHEN i.total_cents > i.paid_amount_cents THEN i.total_cents - i.paid_amount_cents ELSE 0 END), 0) FROM invoices i WHERE i.business_id = c.business_id AND i.customer_id = c.id AND i.status NOT IN ('Draft','Cancelled')) AS outstanding_cents
  FROM customers c`

function parseCustomerBody(body: Record<string, unknown>, partial = false) {
  const fields: Record<string, string> = {}
  const firstName = body.firstName === undefined && partial ? undefined : text(body.firstName, 80)
  const lastName = body.lastName === undefined && partial ? undefined : text(body.lastName, 80)
  const email = body.email === undefined && partial ? undefined : nullableText(body.email, 254)
  if (firstName !== undefined && !firstName) fields.firstName = 'First name is required.'
  if (lastName !== undefined && !lastName) fields.lastName = 'Last name is required.'
  if (email && !isEmail(email)) fields.email = 'Enter a valid email address or leave it blank.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  return {
    firstName,
    lastName,
    companyName: body.companyName === undefined && partial ? undefined : nullableText(body.companyName, 120),
    phone: body.phone === undefined && partial ? undefined : nullableText(body.phone, 40),
    email: email === undefined ? undefined : email ? email.toLowerCase() : null,
    billingAddress: body.billingAddress === undefined && partial ? undefined : nullableText(body.billingAddress, 300),
    serviceAddress: body.serviceAddress === undefined && partial ? undefined : nullableText(body.serviceAddress, 300),
    notes: body.notes === undefined && partial ? undefined : nullableText(body.notes, 2000),
  }
}

customers.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const search = text(c.req.query('search'), 100)
  const page = Math.max(1, Math.floor(Number(c.req.query('page') ?? 1)) || 1)
  const pageSize = Math.min(50, Math.max(5, Math.floor(Number(c.req.query('pageSize') ?? 10)) || 10))
  const where = ['c.business_id = ?']
  const params: unknown[] = [bid]
  if (search) {
    where.push(`(c.first_name LIKE ? ESCAPE '\\' OR c.last_name LIKE ? ESCAPE '\\' OR COALESCE(c.company_name,'') LIKE ? ESCAPE '\\' OR COALESCE(c.email,'') LIKE ? ESCAPE '\\' OR COALESCE(c.phone,'') LIKE ? ESCAPE '\\')`)
    const q = like(search)
    params.push(q, q, q, q, q)
  }
  const clause = where.join(' AND ')
  const countRow = await db.prepare(`SELECT COUNT(*) AS n FROM customers c WHERE ${clause}`).bind(...params).first<{ n: number }>()
  const total = Number(countRow?.n ?? 0)
  const rows = await db
    .prepare(`${CUSTOMER_LIST_SELECT} WHERE ${clause} ORDER BY c.created_at DESC, c.last_name ASC LIMIT ? OFFSET ?`)
    .bind(...params, pageSize, (page - 1) * pageSize)
    .all<Record<string, unknown>>()
  return c.json({ items: rows.results.map(mapCustomer), total, page, pageSize, totalPages: Math.max(1, Math.ceil(total / pageSize)) })
})

customers.get('/options', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const rows = await db
    .prepare(`SELECT id, first_name, last_name, company_name, service_address, email, phone FROM customers WHERE business_id = ? ORDER BY first_name, last_name`)
    .bind(bid)
    .all<Record<string, unknown>>()
  return c.json({
    items: rows.results.map((r) => ({
      id: String(r.id),
      name: `${r.first_name} ${r.last_name}`,
      companyName: (r.company_name as string | null) ?? null,
      serviceAddress: (r.service_address as string | null) ?? null,
      email: (r.email as string | null) ?? null,
      phone: (r.phone as string | null) ?? null,
    })),
  })
})

customers.post('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const body = await readBody(c)
  const data = parseCustomerBody(body)
  const cid = id()
  const t = now()
  await db
    .prepare(
      `INSERT INTO customers (id, business_id, first_name, last_name, company_name, phone, email, billing_address, service_address, notes, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`,
    )
    .bind(cid, auth.user.businessId, data.firstName, data.lastName, data.companyName ?? null, data.phone ?? null, data.email ?? null, data.billingAddress ?? null, data.serviceAddress ?? null, data.notes ?? null, t, t)
    .run()
  await logActivity(db, { businessId: auth.user.businessId, userId: auth.user.id, action: 'customer_created', entityType: 'customer', entityId: cid, summary: `Customer ${data.firstName} ${data.lastName} was added.` })
  const row = await db.prepare(`${CUSTOMER_LIST_SELECT} WHERE c.business_id = ? AND c.id = ?`).bind(auth.user.businessId, cid).first<Record<string, unknown>>()
  return c.json({ customer: mapCustomer(row!) }, 201)
})

customers.get('/:id', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const cid = c.req.param('id')
  const row = await db.prepare(`${CUSTOMER_LIST_SELECT} WHERE c.business_id = ? AND c.id = ?`).bind(bid, cid).first<Record<string, unknown>>()
  if (!row) throw new ApiError(404, 'Customer not found.')
  const [jobs, estimates, invoices] = await db.batch([
    db
      .prepare(
        `SELECT j.*, t.full_name AS technician_name FROM jobs j LEFT JOIN technicians t ON t.id = j.technician_id
         WHERE j.business_id = ? AND j.customer_id = ? ORDER BY j.scheduled_date DESC, j.start_time DESC LIMIT 50`,
      )
      .bind(bid, cid),
    db.prepare(`SELECT * FROM estimates WHERE business_id = ? AND customer_id = ? ORDER BY issue_date DESC, created_at DESC`).bind(bid, cid),
    db.prepare(`SELECT * FROM invoices WHERE business_id = ? AND customer_id = ? ORDER BY issue_date DESC, created_at DESC`).bind(bid, cid),
  ])
  return c.json({
    customer: mapCustomer(row),
    jobs: (jobs.results as Record<string, unknown>[]).map((j) => ({
      id: String(j.id),
      jobNumber: String(j.job_number),
      title: String(j.title),
      scheduledDate: String(j.scheduled_date),
      startTime: String(j.start_time),
      status: String(j.status),
      priority: String(j.priority),
      technicianName: (j.technician_name as string | null) ?? null,
      isDemo: Boolean(j.is_demo),
    })),
    estimates: (estimates.results as Record<string, unknown>[]).map((e) => ({
      id: String(e.id),
      estimateNumber: String(e.estimate_number),
      status: String(e.status),
      issueDate: String(e.issue_date),
      expirationDate: String(e.expiration_date),
      totalCents: Number(e.total_cents),
      isDemo: Boolean(e.is_demo),
    })),
    invoices: (invoices.results as Record<string, unknown>[]).map((i) => ({
      id: String(i.id),
      invoiceNumber: String(i.invoice_number),
      status: String(i.status),
      issueDate: String(i.issue_date),
      dueDate: String(i.due_date),
      totalCents: Number(i.total_cents),
      paidAmountCents: Number(i.paid_amount_cents),
      outstandingCents: Math.max(0, Number(i.total_cents) - Number(i.paid_amount_cents)),
      isDemo: Boolean(i.is_demo),
    })),
  })
})

customers.patch('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const cid = c.req.param('id')
  const existing = await db.prepare(`SELECT * FROM customers WHERE business_id = ? AND id = ?`).bind(bid, cid).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Customer not found.')
  const body = await readBody(c)
  const data = parseCustomerBody(body, true)
  const next = {
    firstName: data.firstName ?? String(existing.first_name),
    lastName: data.lastName ?? String(existing.last_name),
    companyName: data.companyName === undefined ? (existing.company_name as string | null) : data.companyName,
    phone: data.phone === undefined ? (existing.phone as string | null) : data.phone,
    email: data.email === undefined ? (existing.email as string | null) : data.email,
    billingAddress: data.billingAddress === undefined ? (existing.billing_address as string | null) : data.billingAddress,
    serviceAddress: data.serviceAddress === undefined ? (existing.service_address as string | null) : data.serviceAddress,
    notes: data.notes === undefined ? (existing.notes as string | null) : data.notes,
  }
  await db
    .prepare(
      `UPDATE customers SET first_name = ?, last_name = ?, company_name = ?, phone = ?, email = ?, billing_address = ?, service_address = ?, notes = ?, updated_at = ? WHERE business_id = ? AND id = ?`,
    )
    .bind(next.firstName, next.lastName, next.companyName, next.phone, next.email, next.billingAddress, next.serviceAddress, next.notes, now(), bid, cid)
    .run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'customer_updated', entityType: 'customer', entityId: cid, summary: `Customer ${next.firstName} ${next.lastName} was updated.`, isDemo: Number(existing.is_demo) })
  const row = await db.prepare(`${CUSTOMER_LIST_SELECT} WHERE c.business_id = ? AND c.id = ?`).bind(bid, cid).first<Record<string, unknown>>()
  return c.json({ customer: mapCustomer(row!) })
})

customers.delete('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const cid = c.req.param('id')
  const existing = await db.prepare(`SELECT * FROM customers WHERE business_id = ? AND id = ?`).bind(bid, cid).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Customer not found.')
  const deps = await db
    .prepare(
      `SELECT
        (SELECT COUNT(*) FROM jobs WHERE business_id = ? AND customer_id = ?) AS jobs,
        (SELECT COUNT(*) FROM estimates WHERE business_id = ? AND customer_id = ?) AS estimates,
        (SELECT COUNT(*) FROM invoices WHERE business_id = ? AND customer_id = ?) AS invoices`,
    )
    .bind(bid, cid, bid, cid, bid, cid)
    .first<{ jobs: number; estimates: number; invoices: number }>()
  const parts: string[] = []
  if (Number(deps?.jobs)) parts.push(`${deps?.jobs} job(s)`)
  if (Number(deps?.estimates)) parts.push(`${deps?.estimates} estimate(s)`)
  if (Number(deps?.invoices)) parts.push(`${deps?.invoices} invoice(s)`)
  assert(parts.length === 0, 409, `This customer has ${parts.join(', ')}. Delete or reassign those records before deleting the customer.`)
  await db.prepare(`DELETE FROM customers WHERE business_id = ? AND id = ?`).bind(bid, cid).run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'customer_deleted', entityType: 'customer', entityId: null, summary: `Customer ${existing.first_name} ${existing.last_name} was deleted.`, isDemo: Number(existing.is_demo) })
  return c.json({ ok: true })
})

