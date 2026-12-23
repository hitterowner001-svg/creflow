import { Hono } from 'hono'

import type { Expense, ExpenseCategory } from '../../shared/types'
import { EXPENSE_CATEGORIES, PAYMENT_METHODS } from '../../shared/types'
import { requireStaff } from '../auth'
import { id, now, todayInTz } from '../db'
import type { AppContext } from '../env'
import { ApiError, logActivity, nullableText, readBody, text, validDate } from '../lib'

export const expenses = new Hono<AppContext>()
expenses.use('*', requireStaff)

const RECEIPT_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf'])
const MAX_RECEIPT_BYTES = 5 * 1024 * 1024

const EXPENSE_SELECT = `
  SELECT x.*, u.name AS recorded_by_name
  FROM expenses x LEFT JOIN users u ON u.id = x.recorded_by AND u.business_id = x.business_id`

function mapExpense(row: Record<string, unknown>): Expense {
  return {
    id: String(row.id),
    title: String(row.title),
    category: String(row.category) as ExpenseCategory,
    amountCents: Number(row.amount_cents),
    expenseDate: String(row.expense_date),
    paymentMethod: String(row.payment_method),
    description: (row.description as string | null) ?? null,
    hasReceipt: Boolean(row.receipt_key),
    receiptName: (row.receipt_name as string | null) ?? null,
    recordedByName: (row.recorded_by_name as string | null) ?? null,
    isDemo: Boolean(row.is_demo),
    createdAt: Number(row.created_at),
    updatedAt: Number(row.updated_at),
  }
}

function like(value: string): string {
  return `%${value.replace(/[\\%_]/g, '\\$&')}%`
}

function parseExpenseBody(body: Record<string, unknown>, existing?: Record<string, unknown>) {
  const fields: Record<string, string> = {}
  const title = body.title === undefined && existing ? String(existing.title) : text(body.title, 140)
  const category = body.category === undefined && existing ? String(existing.category) : text(body.category, 40)
  const amountCents = body.amountCents === undefined && existing ? Number(existing.amount_cents) : Number(body.amountCents)
  const expenseDate = body.expenseDate === undefined && existing ? String(existing.expense_date) : text(body.expenseDate, 10)
  const paymentMethod = body.paymentMethod === undefined && existing ? String(existing.payment_method) : text(body.paymentMethod, 40)
  const description = body.description === undefined && existing ? ((existing.description as string | null) ?? null) : nullableText(body.description, 1000)
  if (title.length < 2) fields.title = 'Enter an expense title.'
  if (!EXPENSE_CATEGORIES.includes(category as ExpenseCategory)) fields.category = 'Choose an expense category.'
  if (!Number.isInteger(amountCents) || amountCents <= 0) fields.amountCents = 'Enter an amount greater than zero.'
  if (!validDate(expenseDate)) fields.expenseDate = 'Choose a valid expense date.'
  if (!PAYMENT_METHODS.includes(paymentMethod as (typeof PAYMENT_METHODS)[number])) fields.paymentMethod = 'Choose a payment method.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  return { title, category, amountCents, expenseDate, paymentMethod, description }
}

expenses.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const business = await db.prepare(`SELECT timezone, currency FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string; currency: string }>()
  const where = ['x.business_id = ?']
  const params: unknown[] = [bid]
  const from = text(c.req.query('from'), 10)
  const to = text(c.req.query('to'), 10)
  if (validDate(from)) {
    where.push('x.expense_date >= ?')
    params.push(from)
  }
  if (validDate(to)) {
    where.push('x.expense_date <= ?')
    params.push(to)
  }
  const category = text(c.req.query('category'), 40)
  if (category && EXPENSE_CATEGORIES.includes(category as ExpenseCategory)) {
    where.push('x.category = ?')
    params.push(category)
  }
  const search = text(c.req.query('q'), 100)
  if (search) {
    where.push(`(x.title LIKE ? ESCAPE '\\' OR COALESCE(x.description,'') LIKE ? ESCAPE '\\' OR COALESCE(x.payment_method,'') LIKE ? ESCAPE '\\')`)
    const q = like(search)
    params.push(q, q, q)
  }
  const rows = await db.prepare(`${EXPENSE_SELECT} WHERE ${where.join(' AND ')} ORDER BY x.expense_date DESC, x.created_at DESC LIMIT 500`).bind(...params).all<Record<string, unknown>>()
  const items = rows.results.map(mapExpense)
  const totalCents = items.reduce((sum, e) => sum + e.amountCents, 0)
  const byCategory = EXPENSE_CATEGORIES.map((cat) => ({
    category: cat,
    count: items.filter((e) => e.category === cat).length,
    totalCents: items.filter((e) => e.category === cat).reduce((sum, e) => sum + e.amountCents, 0),
  })).filter((r) => r.count > 0)
  return c.json({ items, totalCents, byCategory, today: todayInTz(business?.timezone ?? 'UTC'), currency: business?.currency ?? 'USD' })
})

expenses.post('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const data = parseExpenseBody(body)
  const xid = id()
  const t = now()
  await db
    .prepare(
      `INSERT INTO expenses (id, business_id, title, category, amount_cents, expense_date, payment_method, description, is_demo, recorded_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?)`,
    )
    .bind(xid, bid, data.title, data.category, data.amountCents, data.expenseDate, data.paymentMethod, data.description, auth.user.id, t, t)
    .run()
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'expense_recorded',
    entityType: 'expense',
    entityId: xid,
    summary: `Expense recorded: ${data.title} · ${(data.amountCents / 100).toFixed(2)} (${data.category}).`,
  })
  const row = await db.prepare(`${EXPENSE_SELECT} WHERE x.business_id = ? AND x.id = ?`).bind(bid, xid).first<Record<string, unknown>>()
  return c.json({ expense: mapExpense(row!) }, 201)
})

expenses.get('/:id', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const row = await db.prepare(`${EXPENSE_SELECT} WHERE x.business_id = ? AND x.id = ?`).bind(bid, c.req.param('id')).first<Record<string, unknown>>()
  if (!row) throw new ApiError(404, 'Expense not found.')
  return c.json({ expense: mapExpense(row) })
})

expenses.patch('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const xid = c.req.param('id')
  const existing = await db.prepare(`SELECT * FROM expenses WHERE business_id = ? AND id = ?`).bind(bid, xid).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Expense not found.')
  const body = await readBody(c)
  const data = parseExpenseBody(body, existing)
  await db
    .prepare(`UPDATE expenses SET title = ?, category = ?, amount_cents = ?, expense_date = ?, payment_method = ?, description = ?, updated_at = ? WHERE business_id = ? AND id = ?`)
    .bind(data.title, data.category, data.amountCents, data.expenseDate, data.paymentMethod, data.description, now(), bid, xid)
    .run()
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'expense_updated',
    entityType: 'expense',
    entityId: xid,
    summary: `Expense updated: ${data.title} · ${(data.amountCents / 100).toFixed(2)}.`,
    isDemo: Number(existing.is_demo),
  })
  const row = await db.prepare(`${EXPENSE_SELECT} WHERE x.business_id = ? AND x.id = ?`).bind(bid, xid).first<Record<string, unknown>>()
  return c.json({ expense: mapExpense(row!) })
})

expenses.delete('/:id', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const xid = c.req.param('id')
  const existing = await db.prepare(`SELECT * FROM expenses WHERE business_id = ? AND id = ?`).bind(bid, xid).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Expense not found.')
  await db.prepare(`DELETE FROM expenses WHERE business_id = ? AND id = ?`).bind(bid, xid).run()
  if (existing.receipt_key && c.env.FILES) await c.env.FILES.delete(String(existing.receipt_key))
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'expense_deleted',
    entityType: 'expense',
    entityId: null,
    summary: `Expense deleted: ${String(existing.title)}.`,
    isDemo: Number(existing.is_demo),
  })
  return c.json({ ok: true })
})

expenses.post('/:id/receipt', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const xid = c.req.param('id')
  const existing = await db.prepare(`SELECT * FROM expenses WHERE business_id = ? AND id = ?`).bind(bid, xid).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Expense not found.')
  const bucket = c.env.FILES
  if (!bucket) throw new ApiError(503, 'File storage is not attached yet. Add R2 storage named FILES to upload receipts.')
  const form = await c.req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) throw new ApiError(422, 'Choose a receipt file to upload.')
  if (!RECEIPT_TYPES.has(file.type)) throw new ApiError(422, 'Upload a PNG, JPEG, WebP or PDF receipt.')
  if (file.size <= 0) throw new ApiError(422, 'The selected file is empty.')
  if (file.size > MAX_RECEIPT_BYTES) throw new ApiError(422, 'Receipt must be 5 MB or smaller.')
  const key = `${bid}/expenses/${xid}/${id()}`
  await bucket.put(key, await file.arrayBuffer(), { httpMetadata: { contentType: file.type } })
  if (existing.receipt_key) await bucket.delete(String(existing.receipt_key))
  await db
    .prepare(`UPDATE expenses SET receipt_key = ?, receipt_name = ?, receipt_content_type = ?, receipt_size = ?, updated_at = ? WHERE business_id = ? AND id = ?`)
    .bind(key, file.name.slice(0, 160) || 'receipt', file.type, file.size, now(), bid, xid)
    .run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'expense_receipt_uploaded', entityType: 'expense', entityId: xid, summary: `Receipt uploaded for expense ${String(existing.title)}.`, isDemo: Number(existing.is_demo) })
  const row = await db.prepare(`${EXPENSE_SELECT} WHERE x.business_id = ? AND x.id = ?`).bind(bid, xid).first<Record<string, unknown>>()
  return c.json({ expense: mapExpense(row!) })
})

expenses.get('/:id/receipt', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const row = await db.prepare(`SELECT receipt_key, receipt_name, receipt_content_type FROM expenses WHERE business_id = ? AND id = ?`).bind(bid, c.req.param('id')).first<Record<string, unknown>>()
  if (!row?.receipt_key) throw new ApiError(404, 'Receipt not found.')
  const bucket = c.env.FILES
  if (!bucket) throw new ApiError(404, 'Receipt not found.')
  const object = await bucket.get(String(row.receipt_key))
  if (!object) throw new ApiError(404, 'Receipt not found.')
  return new Response(object.body, {
    headers: {
      'Content-Type': String(row.receipt_content_type ?? 'application/octet-stream'),
      'Content-Disposition': `inline; filename="${String(row.receipt_name ?? 'receipt').replace(/[^a-zA-Z0-9._-]/g, '_')}"`,
      'Cache-Control': 'private, max-age=60',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

expenses.delete('/:id/receipt', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const xid = c.req.param('id')
  const existing = await db.prepare(`SELECT id, title, receipt_key, is_demo FROM expenses WHERE business_id = ? AND id = ?`).bind(bid, xid).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Expense not found.')
  if (existing.receipt_key && c.env.FILES) await c.env.FILES.delete(String(existing.receipt_key))
  await db.prepare(`UPDATE expenses SET receipt_key = NULL, receipt_name = NULL, receipt_content_type = NULL, receipt_size = NULL, updated_at = ? WHERE business_id = ? AND id = ?`).bind(now(), bid, xid).run()
  await logActivity(db, { businessId: bid, userId: auth.user.id, action: 'expense_receipt_deleted', entityType: 'expense', entityId: xid, summary: `Receipt removed from expense ${String(existing.title)}.`, isDemo: Number(existing.is_demo) })
  return c.json({ ok: true })
})
