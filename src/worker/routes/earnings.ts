import { Hono } from 'hono'

import type { EarningMethod, TechnicianEarning } from '../../shared/types'
import { EARNING_METHODS, PAYOUT_METHODS } from '../../shared/types'
import { requireAuth, requireRoles } from '../auth'
import { id, now, todayInTz } from '../db'
import type { AppContext } from '../env'
import { ApiError, logActivity, nullableText, readBody, text, validDate } from '../lib'

/* ---------- server-side earning calculation ---------- */

export async function calculateEarningForJob(db: D1Database, businessId: string, jobId: string, userId: string | null): Promise<void> {
  const job = await db
    .prepare(
      `SELECT j.id, j.job_number, j.status, j.labour_charge_cents, j.is_demo, j.completed_at, j.technician_id,
              t.earning_method, t.earning_fixed_cents, t.earning_percent, t.earning_custom_cents, b.timezone
       FROM jobs j
       JOIN technicians t ON t.id = j.technician_id AND t.business_id = j.business_id
       JOIN businesses b ON b.id = j.business_id
       WHERE j.business_id = ? AND j.id = ?`,
    )
    .bind(businessId, jobId)
    .first<Record<string, unknown>>()
  if (!job || job.status !== 'Completed') return
  const existing = await db.prepare(`SELECT id, paid_amount_cents FROM technician_earnings WHERE business_id = ? AND job_id = ?`).bind(businessId, jobId).first<{ id: string; paid_amount_cents: number }>()
  const method: EarningMethod = EARNING_METHODS.includes(String(job.earning_method) as EarningMethod) ? (String(job.earning_method) as EarningMethod) : 'FIXED'
  const labourCents = Math.max(0, Math.round(Number(job.labour_charge_cents ?? 0)))
  let gross = 0
  if (method === 'FIXED') gross = Math.max(0, Math.round(Number(job.earning_fixed_cents ?? 0)))
  else if (method === 'PERCENT') gross = Math.round((labourCents * Number(job.earning_percent ?? 0)) / 100)
  else gross = Math.max(0, Math.round(Number(job.earning_custom_cents ?? 0)))
  const invoice = await db.prepare(`SELECT id FROM invoices WHERE business_id = ? AND job_id = ? ORDER BY created_at DESC LIMIT 1`).bind(businessId, jobId).first<{ id: string }>()
  const invoiceId = invoice?.id ?? null
  const t = now()
  if (existing) {
    if (Number(existing.paid_amount_cents) === 0) {
      await db
        .prepare(`UPDATE technician_earnings SET method = ?, gross_earning_cents = ?, adjustment_cents = 0, final_earning_cents = ?, invoice_id = COALESCE(?, invoice_id), updated_at = ? WHERE business_id = ? AND id = ?`)
        .bind(method, gross, gross, invoiceId, t, businessId, existing.id)
        .run()
    } else if (invoiceId) {
      await db.prepare(`UPDATE technician_earnings SET invoice_id = COALESCE(invoice_id, ?), updated_at = ? WHERE business_id = ? AND id = ?`).bind(invoiceId, t, businessId, existing.id).run()
    }
    return
  }
  const eid = id()
  const today = todayInTz(String(job.timezone ?? 'UTC'))
  await db
    .prepare(
      `INSERT INTO technician_earnings (id, business_id, technician_id, job_id, invoice_id, method, gross_earning_cents, adjustment_cents, final_earning_cents, paid_amount_cents, status, earning_date, is_demo, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, 0, 'Pending', ?, ?, ?, ?)`,
    )
    .bind(eid, businessId, String(job.technician_id), jobId, invoiceId, method, gross, gross, today, Number(job.is_demo ?? 0), t, t)
    .run()
  await logActivity(db, {
    businessId,
    userId,
    action: 'technician_earning_created',
    entityType: 'technician_earning',
    entityId: eid,
    summary: `Earning of ${(gross / 100).toFixed(2)} recorded for job ${String(job.job_number)} (${method}).`,
    isDemo: Number(job.is_demo ?? 0),
  })
}

export function mapEarning(row: Record<string, unknown>): TechnicianEarning {
  const gross = Number(row.gross_earning_cents ?? 0)
  const adjustment = Number(row.adjustment_cents ?? 0)
  const final = Number(row.final_earning_cents ?? 0)
  const paid = Number(row.paid_amount_cents ?? 0)
  return {
    id: String(row.id),
    technicianId: String(row.technician_id),
    technicianName: row.technician_name === undefined ? undefined : String(row.technician_name ?? ''),
    jobId: (row.job_id as string | null) ?? null,
    jobNumber: (row.job_number as string | null) ?? null,
    jobTitle: (row.job_title as string | null) ?? null,
    invoiceId: (row.invoice_id as string | null) ?? null,
    invoiceNumber: (row.invoice_number as string | null) ?? null,
    method: String(row.method) as EarningMethod,
    grossEarningCents: gross,
    adjustmentCents: adjustment,
    finalEarningCents: final,
    paidAmountCents: paid,
    pendingCents: Math.max(0, final - paid),
    status: String(row.status) as TechnicianEarning['status'],
    earningDate: String(row.earning_date),
    createdAt: Number(row.created_at),
    payouts: [],
  }
}

const EARNING_SELECT = `
  SELECT e.*, j.job_number, j.title AS job_title, i.invoice_number, t.full_name AS technician_name
  FROM technician_earnings e
  LEFT JOIN jobs j ON j.id = e.job_id AND j.business_id = e.business_id
  LEFT JOIN invoices i ON i.id = e.invoice_id AND i.business_id = e.business_id
  JOIN technicians t ON t.id = e.technician_id AND t.business_id = e.business_id`

async function payoutLinks(db: D1Database, businessId: string, earningIds: string[]): Promise<Map<string, TechnicianEarning['payouts']>> {
  const map = new Map<string, NonNullable<TechnicianEarning['payouts']>>()
  if (earningIds.length === 0) return map
  const placeholders = earningIds.map(() => '?').join(',')
  const rows = await db
    .prepare(
      `SELECT pi.earning_id, pi.id, pi.payout_id, pi.amount_cents, p.payout_date, p.method, p.reference
       FROM technician_payout_items pi JOIN technician_payouts p ON p.id = pi.payout_id AND p.business_id = pi.business_id
       WHERE pi.business_id = ? AND pi.earning_id IN (${placeholders}) ORDER BY p.payout_date ASC, p.created_at ASC`,
    )
    .bind(businessId, ...earningIds)
    .all<Record<string, unknown>>()
  for (const r of rows.results) {
    const key = String(r.earning_id)
    const list = map.get(key) ?? []
    list.push({
      id: String(r.id),
      payoutId: String(r.payout_id),
      amountCents: Number(r.amount_cents),
      payoutDate: String(r.payout_date),
      method: String(r.method),
      reference: (r.reference as string | null) ?? null,
    })
    map.set(key, list)
  }
  return map
}

/* ---------- technician earnings dashboard (read-only) ---------- */

export const earnings = new Hono<AppContext>()
earnings.use('*', requireAuth)

earnings.get('/me', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  if (auth.user.role !== 'TECHNICIAN' || !auth.user.technicianId) {
    throw new ApiError(403, 'Only technician accounts have an earnings dashboard.')
  }
  const bid = auth.user.businessId
  const techId = auth.user.technicianId
  const business = await db.prepare(`SELECT timezone, currency FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string; currency: string }>()
  const timezone = business?.timezone ?? 'UTC'
  const today = todayInTz(timezone)
  const month = today.slice(0, 7)
  const rows = await db
    .prepare(`${EARNING_SELECT} WHERE e.business_id = ? AND e.technician_id = ? ORDER BY e.earning_date DESC, e.created_at DESC`)
    .bind(bid, techId)
    .all<Record<string, unknown>>()
  const mapped = rows.results.map(mapEarning)
  const links = await payoutLinks(db, bid, mapped.map((e) => e.id))
  for (const e of mapped) e.payouts = links.get(e.id) ?? []
  const payoutsRows = await db
    .prepare(`SELECT id, amount_cents, method, reference, payout_date, note, created_at FROM technician_payouts WHERE business_id = ? AND technician_id = ? ORDER BY payout_date DESC, created_at DESC`)
    .bind(bid, techId)
    .all<Record<string, unknown>>()
  const totalEarnedCents = mapped.reduce((s, e) => s + e.finalEarningCents, 0)
  const paidCents = mapped.reduce((s, e) => s + e.paidAmountCents, 0)
  const pendingCents = mapped.reduce((s, e) => s + e.pendingCents, 0)
  const thisMonthCents = mapped.filter((e) => e.earningDate.slice(0, 7) === month).reduce((s, e) => s + e.finalEarningCents, 0)
  const technician = await db.prepare(`SELECT earning_method, earning_fixed_cents, earning_percent, earning_custom_cents FROM technicians WHERE business_id = ? AND id = ?`).bind(bid, techId).first<Record<string, unknown>>()
  return c.json({
    currency: business?.currency ?? 'USD',
    today,
    summary: { totalEarnedCents, pendingCents, paidCents, thisMonthCents },
    config: {
      method: String(technician?.earning_method ?? 'FIXED'),
      fixedCents: Number(technician?.earning_fixed_cents ?? 0),
      percent: Number(technician?.earning_percent ?? 0),
      customCents: Number(technician?.earning_custom_cents ?? 0),
    },
    earnings: mapped,
    payouts: payoutsRows.results.map((p) => ({
      id: String(p.id),
      amountCents: Number(p.amount_cents),
      method: String(p.method),
      reference: (p.reference as string | null) ?? null,
      payoutDate: String(p.payout_date),
      note: (p.note as string | null) ?? null,
      createdAt: Number(p.created_at),
    })),
  })
})

/* ---------- owner: earning configuration + adjustments ---------- */

earnings.patch('/config/:technicianId', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const tid = c.req.param('technicianId')
  const existing = await db.prepare(`SELECT id, full_name FROM technicians WHERE business_id = ? AND id = ?`).bind(bid, tid).first<{ id: string; full_name: string }>()
  if (!existing) throw new ApiError(404, 'Technician not found.')
  const body = await readBody(c)
  const method = text(body.method, 10).toUpperCase()
  const fixedCents = Number(body.fixedCents ?? 0)
  const percent = Number(body.percent ?? 0)
  const customCents = Number(body.customCents ?? 0)
  const fields: Record<string, string> = {}
  if (!EARNING_METHODS.includes(method as EarningMethod)) fields.method = 'Choose a valid earning method.'
  if (!Number.isInteger(fixedCents) || fixedCents < 0) fields.fixedCents = 'Fixed earning must be zero or more.'
  if (!Number.isFinite(percent) || percent < 0 || percent > 100) fields.percent = 'Percentage must be between 0 and 100.'
  if (!Number.isInteger(customCents) || customCents < 0) fields.customCents = 'Custom earning must be zero or more.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  await db
    .prepare(`UPDATE technicians SET earning_method = ?, earning_fixed_cents = ?, earning_percent = ?, earning_custom_cents = ?, updated_at = ? WHERE business_id = ? AND id = ?`)
    .bind(method, fixedCents, percent, customCents, now(), bid, tid)
    .run()
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'technician_earning_config_updated',
    entityType: 'technician',
    entityId: tid,
    summary: `Earning settings for ${existing.full_name} were updated to ${method}.`,
  })
  return c.json({ ok: true })
})

earnings.patch('/:earningId', requireRoles('OWNER'), async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const earningId = c.req.param('earningId')
  const existing = await db.prepare(`SELECT * FROM technician_earnings WHERE business_id = ? AND id = ?`).bind(bid, earningId).first<Record<string, unknown>>()
  if (!existing) throw new ApiError(404, 'Earning record not found.')
  const body = await readBody(c)
  const fields: Record<string, string> = {}
  const methodRaw = body.method === undefined ? String(existing.method) : text(body.method, 10).toUpperCase()
  if (!EARNING_METHODS.includes(methodRaw as EarningMethod)) fields.method = 'Choose a valid earning method.'
  const grossRaw = body.grossEarningCents === undefined ? Number(existing.gross_earning_cents) : Number(body.grossEarningCents)
  if (!Number.isInteger(grossRaw) || grossRaw < 0) fields.grossEarningCents = 'Gross earning must be zero or more.'
  const adjustmentRaw = body.adjustmentCents === undefined ? Number(existing.adjustment_cents) : Number(body.adjustmentCents)
  if (!Number.isInteger(adjustmentRaw)) fields.adjustmentCents = 'Adjustment must be a whole number of cents.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const paid = Number(existing.paid_amount_cents)
  const final = Math.max(paid, Math.max(0, grossRaw + adjustmentRaw))
  const status = paid <= 0 ? 'Pending' : paid >= final ? 'Paid' : 'Partially Paid'
  const t = now()
  await db
    .prepare(`UPDATE technician_earnings SET method = ?, gross_earning_cents = ?, adjustment_cents = ?, final_earning_cents = ?, status = ?, updated_at = ? WHERE business_id = ? AND id = ?`)
    .bind(methodRaw, grossRaw, final - grossRaw, final, status, t, bid, earningId)
    .run()
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'technician_earning_adjusted',
    entityType: 'technician_earning',
    entityId: earningId,
    summary: `Earning record was adjusted to ${(final / 100).toFixed(2)}.`,
    isDemo: Number(existing.is_demo),
  })
  const row = await db.prepare(`${EARNING_SELECT} WHERE e.business_id = ? AND e.id = ?`).bind(bid, earningId).first<Record<string, unknown>>()
  return c.json({ earning: row ? mapEarning(row) : null })
})

/* ---------- owner payout management ---------- */

export const payouts = new Hono<AppContext>()
payouts.use('*', requireAuth, requireRoles('OWNER'))

payouts.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const business = await db.prepare(`SELECT timezone, currency FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string; currency: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  const [techRows, earningRows, payoutRows, itemRows] = await Promise.all([
    db.prepare(`SELECT id, full_name, employment_status, earning_method, earning_fixed_cents, earning_percent, earning_custom_cents FROM technicians WHERE business_id = ? ORDER BY full_name ASC`).bind(bid).all<Record<string, unknown>>(),
    db.prepare(`${EARNING_SELECT} WHERE e.business_id = ? ORDER BY e.earning_date DESC, e.created_at DESC`).bind(bid).all<Record<string, unknown>>(),
    db
      .prepare(`SELECT p.*, t.full_name AS technician_name FROM technician_payouts p JOIN technicians t ON t.id = p.technician_id AND t.business_id = p.business_id WHERE p.business_id = ? ORDER BY p.payout_date DESC, p.created_at DESC LIMIT 200`)
      .bind(bid)
      .all<Record<string, unknown>>(),
    db
      .prepare(`SELECT pi.payout_id, pi.amount_cents, e.job_id, j.job_number, j.title AS job_title FROM technician_payout_items pi JOIN technician_earnings e ON e.id = pi.earning_id AND e.business_id = pi.business_id LEFT JOIN jobs j ON j.id = e.job_id AND j.business_id = e.business_id WHERE pi.business_id = ?`)
      .bind(bid)
      .all<Record<string, unknown>>(),
  ])
  const earningsByTech = new Map<string, TechnicianEarning[]>()
  for (const r of earningRows.results) {
    const e = mapEarning(r)
    const list = earningsByTech.get(e.technicianId) ?? []
    list.push(e)
    earningsByTech.set(e.technicianId, list)
  }
  const itemsByPayout = new Map<string, { amountCents: number; jobId: string | null; jobNumber: string | null; jobTitle: string | null }[]>()
  for (const r of itemRows.results) {
    const key = String(r.payout_id)
    const list = itemsByPayout.get(key) ?? []
    list.push({
      amountCents: Number(r.amount_cents),
      jobId: (r.job_id as string | null) ?? null,
      jobNumber: (r.job_number as string | null) ?? null,
      jobTitle: (r.job_title as string | null) ?? null,
    })
    itemsByPayout.set(key, list)
  }
  const technicians = techRows.results.map((t) => {
    const list = earningsByTech.get(String(t.id)) ?? []
    const totalEarnedCents = list.reduce((s, e) => s + e.finalEarningCents, 0)
    const paidCents = list.reduce((s, e) => s + e.paidAmountCents, 0)
    return {
      id: String(t.id),
      fullName: String(t.full_name),
      employmentStatus: String(t.employment_status),
      earningMethod: String(t.earning_method ?? 'FIXED'),
      earningFixedCents: Number(t.earning_fixed_cents ?? 0),
      earningPercent: Number(t.earning_percent ?? 0),
      earningCustomCents: Number(t.earning_custom_cents ?? 0),
      totalEarnedCents,
      paidCents,
      pendingCents: Math.max(0, totalEarnedCents - paidCents),
      earnings: list,
    }
  })
  const payoutList = payoutRows.results.map((p) => ({
    id: String(p.id),
    technicianId: String(p.technician_id),
    technicianName: String(p.technician_name),
    amountCents: Number(p.amount_cents),
    method: String(p.method),
    reference: (p.reference as string | null) ?? null,
    payoutDate: String(p.payout_date),
    note: (p.note as string | null) ?? null,
    createdAt: Number(p.created_at),
    items: itemsByPayout.get(String(p.id)) ?? [],
  }))
  return c.json({ currency: business?.currency ?? 'USD', today, technicians, payouts: payoutList })
})

payouts.post('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const bid = auth.user.businessId
  const body = await readBody(c)
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  const technicianId = text(body.technicianId, 60)
  const earningIds = Array.isArray(body.earningIds) ? [...new Set(body.earningIds.filter((v): v is string => typeof v === 'string' && v.length > 0).slice(0, 100))] : []
  const amountCents = Number(body.amountCents)
  const method = text(body.method, 30)
  const reference = nullableText(body.reference, 120)
  const payoutDate = text(body.payoutDate, 10) || today
  const note = nullableText(body.note, 500)
  const idempotencyKey = text(body.idempotencyKey, 100) || null
  const fields: Record<string, string> = {}
  if (!technicianId) fields.technicianId = 'Choose a technician.'
  if (earningIds.length === 0) fields.earningIds = 'Select at least one unpaid earning record.'
  if (!Number.isInteger(amountCents) || amountCents <= 0) fields.amountCents = 'Enter a payout amount greater than zero.'
  if (!PAYOUT_METHODS.includes(method as (typeof PAYOUT_METHODS)[number])) fields.method = 'Choose Cash, UPI or Bank Transfer.'
  if (!validDate(payoutDate)) fields.payoutDate = 'Choose a valid payout date.'
  else if (payoutDate > today) fields.payoutDate = 'Payout date cannot be in the future.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const tech = await db.prepare(`SELECT id, full_name FROM technicians WHERE business_id = ? AND id = ?`).bind(bid, technicianId).first<{ id: string; full_name: string }>()
  if (!tech) throw new ApiError(404, 'Technician not found.')
  if (idempotencyKey) {
    const prior = await db.prepare(`SELECT * FROM technician_payouts WHERE business_id = ? AND idempotency_key = ?`).bind(bid, idempotencyKey).first<Record<string, unknown>>()
    if (prior) {
      return c.json({ payout: { id: String(prior.id), technicianId: String(prior.technician_id), amountCents: Number(prior.amount_cents), method: String(prior.method), reference: (prior.reference as string | null) ?? null, payoutDate: String(prior.payout_date), note: (prior.note as string | null) ?? null, createdAt: Number(prior.created_at) }, duplicate: true })
    }
  }
  const placeholders = earningIds.map(() => '?').join(',')
  const rows = await db
    .prepare(
      `SELECT id, final_earning_cents, paid_amount_cents, earning_date FROM technician_earnings
       WHERE business_id = ? AND technician_id = ? AND id IN (${placeholders}) ORDER BY earning_date ASC, created_at ASC`,
    )
    .bind(bid, technicianId, ...earningIds)
    .all<{ id: string; final_earning_cents: number; paid_amount_cents: number; earning_date: string }>()
  const candidates = rows.results
    .map((r) => ({ id: r.id, pending: Math.max(0, Number(r.final_earning_cents) - Number(r.paid_amount_cents)) }))
    .filter((r) => r.pending > 0)
  if (candidates.length === 0) throw new ApiError(409, 'The selected earnings are already paid or do not belong to this technician.')
  const totalPending = candidates.reduce((s, r) => s + r.pending, 0)
  if (amountCents > totalPending) {
    throw new ApiError(422, 'Payout cannot be more than the unpaid earnings you selected.', { fields: { amountCents: `Maximum available payout is ${(totalPending / 100).toFixed(2)}.` } })
  }
  let remaining = amountCents
  const allocations: { earningId: string; amountCents: number; newPaid: number; final: number }[] = []
  for (const cand of candidates) {
    if (remaining <= 0) break
    const amount = Math.min(cand.pending, remaining)
    if (amount <= 0) continue
    remaining -= amount
    const row = rows.results.find((r) => r.id === cand.id)!
    allocations.push({ earningId: cand.id, amountCents: amount, newPaid: Number(row.paid_amount_cents) + amount, final: Number(row.final_earning_cents) })
  }
  if (remaining > 0) throw new ApiError(422, 'Payout amount could not be allocated to the selected earnings.')
  const payoutId = id()
  const t = now()
  const statements: D1PreparedStatement[] = [
    db
      .prepare(`INSERT INTO technician_payouts (id, business_id, technician_id, amount_cents, method, reference, payout_date, note, idempotency_key, recorded_by, is_demo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`)
      .bind(payoutId, bid, technicianId, amountCents, method, reference, payoutDate, note, idempotencyKey, auth.user.id, t),
  ]
  for (const a of allocations) {
    statements.push(db.prepare(`INSERT INTO technician_payout_items (id, business_id, payout_id, earning_id, amount_cents) VALUES (?, ?, ?, ?, ?)`).bind(id(), bid, payoutId, a.earningId, a.amountCents))
    const status = a.newPaid >= a.final ? 'Paid' : 'Partially Paid'
    statements.push(db.prepare(`UPDATE technician_earnings SET paid_amount_cents = ?, status = ?, updated_at = ? WHERE business_id = ? AND id = ?`).bind(a.newPaid, status, t, bid, a.earningId))
  }
  try {
    await db.batch(statements)
  } catch (error) {
    if (idempotencyKey) {
      const prior = await db.prepare(`SELECT * FROM technician_payouts WHERE business_id = ? AND idempotency_key = ?`).bind(bid, idempotencyKey).first<Record<string, unknown>>()
      if (prior) {
        return c.json({ payout: { id: String(prior.id), technicianId: String(prior.technician_id), amountCents: Number(prior.amount_cents), method: String(prior.method), reference: (prior.reference as string | null) ?? null, payoutDate: String(prior.payout_date), note: prior.note ?? null, createdAt: Number(prior.created_at) }, duplicate: true })
      }
    }
    throw error
  }
  await logActivity(db, {
    businessId: bid,
    userId: auth.user.id,
    action: 'technician_payout_recorded',
    entityType: 'technician_payout',
    entityId: payoutId,
    summary: `Payout of ${(amountCents / 100).toFixed(2)} recorded for ${tech.full_name} by ${method}.`,
  })
  return c.json(
    {
      payout: { id: payoutId, technicianId, technicianName: tech.full_name, amountCents, method, reference, payoutDate, note, createdAt: t },
      allocations: allocations.map((a) => ({ earningId: a.earningId, amountCents: a.amountCents })),
    },
    201,
  )
})
