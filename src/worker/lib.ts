import { addDays, id, now, todayInTz } from './db'

export class ApiError extends Error {
  status: number
  extra: Record<string, unknown>

  constructor(status: number, message: string, extra: Record<string, unknown> = {}) {
    super(message)
    this.status = status
    this.extra = extra
  }
}

export function assert(condition: unknown, status: number, message: string, extra: Record<string, unknown> = {}): asserts condition {
  if (!condition) throw new ApiError(status, message, extra)
}

export async function readBody(c: { req: { json: () => Promise<unknown> } }): Promise<Record<string, unknown>> {
  try {
    const body = await c.req.json()
    return body && typeof body === 'object' && !Array.isArray(body) ? (body as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
export const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/

export function text(value: unknown, max = 500): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

export function nullableText(value: unknown, max = 1000): string | null {
  const s = text(value, max)
  return s ? s : null
}

export function isEmail(value: string): boolean {
  return EMAIL_RE.test(value) && value.length <= 254
}

export function validDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false
  const [y, m, d] = value.split('-').map(Number)
  const dt = new Date(Date.UTC(y, m - 1, d))
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d
}

export function minutesOf(time: string): number {
  const [h, m] = time.split(':').map(Number)
  return h * 60 + m
}

export function timeLabel(time: string): string {
  const [h, m] = time.split(':').map(Number)
  const suffix = h >= 12 ? 'PM' : 'AM'
  const hour = h % 12 === 0 ? 12 : h % 12
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`
}

export function to12h(time: string): string {
  return timeLabel(time)
}

export interface TotalsInput {
  quantity: number
  unitPriceCents: number
}

export interface LineItemInput extends TotalsInput {
  description: string
  category?: string
}

const ITEM_CATEGORIES = new Set(['service', 'labour', 'parts', 'additional', 'custom'])

export function normalizeItems(input: unknown): LineItemInput[] {
  if (!Array.isArray(input)) return []
  const items: LineItemInput[] = []
  for (const raw of input.slice(0, 50)) {
    if (!raw || typeof raw !== 'object') continue
    const r = raw as Record<string, unknown>
    const description = text(r.description, 200)
    const quantity = Number(r.quantity)
    const unitPriceCents = Number(r.unitPriceCents)
    if (!description) continue
    if (!Number.isFinite(quantity) || quantity <= 0 || quantity > 100000) continue
    if (!Number.isFinite(unitPriceCents) || unitPriceCents < 0 || !Number.isInteger(unitPriceCents)) continue
    const category = typeof r.category === 'string' && ITEM_CATEGORIES.has(r.category) ? r.category : 'custom'
    items.push({ description, quantity: Math.round(quantity * 100) / 100, unitPriceCents, category })
  }
  return items
}

export function computeTotals(items: TotalsInput[], discountCents: number, taxRatePercent: number) {
  const subtotalCents = items.reduce((sum, item) => sum + Math.round(item.quantity * item.unitPriceCents), 0)
  const discount = Math.max(0, Math.min(Math.round(discountCents), subtotalCents))
  const taxCents = Math.round(((subtotalCents - discount) * taxRatePercent) / 100)
  const totalCents = subtotalCents - discount + taxCents
  return { subtotalCents, discountCents: discount, taxCents, totalCents }
}

export function validateLineItems(raw: unknown, discountRaw: unknown, taxRaw: unknown) {
  const items = normalizeItems(raw)
  const fields: Record<string, string> = {}
  if (items.length === 0) fields.items = 'Add at least one line item with a description, quantity and price.'
  const discount = Number(discountRaw ?? 0)
  if (!Number.isFinite(discount) || discount < 0 || !Number.isInteger(discount)) fields.discount = 'Discount must be zero or more.'
  const tax = Number(taxRaw ?? 0)
  if (!Number.isFinite(tax) || tax < 0 || tax > 100) fields.taxRate = 'Tax rate must be between 0 and 100.'
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  return { items, totals: computeTotals(items, discount, tax) }
}

/* ---------- price breakdown ---------- */

export interface BreakdownTotals {
  serviceChargeCents: number
  labourChargeCents: number
  partsCostCents: number
  additionalChargeCents: number
  items: LineItemInput[]
  discountCents: number
  taxRatePercent: number
  subtotalCents: number
  taxCents: number
  totalCents: number
}

export interface ExistingBreakdown {
  serviceChargeCents?: number
  labourChargeCents?: number
  partsCostCents?: number
  additionalChargeCents?: number
  discountCents?: number
  taxRatePercent?: number
}

const MAX_AMOUNT_CENTS = 1_000_000_000

function centsField(value: unknown, label: string, fields: Record<string, string>, key: string): number {
  const n = Number(value ?? 0)
  if (!Number.isInteger(n) || n < 0 || n > MAX_AMOUNT_CENTS) {
    fields[key] = `${label} must be zero or more.`
    return 0
  }
  return n
}

/** Parse the price breakdown shared by jobs and estimates. All amounts are integer cents. */
export function parseBreakdownInput(body: Record<string, unknown>, existing?: ExistingBreakdown, itemsInput?: unknown): BreakdownTotals {
  const fields: Record<string, string> = {}
  const rawService = body.serviceChargeCents !== undefined ? body.serviceChargeCents : existing ? existing.serviceChargeCents : 0
  const rawLabour = body.labourChargeCents !== undefined ? body.labourChargeCents : existing ? existing.labourChargeCents : 0
  const rawParts = body.partsCostCents !== undefined ? body.partsCostCents : existing ? existing.partsCostCents : 0
  const rawAdditional = body.additionalChargeCents !== undefined ? body.additionalChargeCents : existing ? existing.additionalChargeCents : 0
  const serviceChargeCents = centsField(rawService, 'Service charges', fields, 'serviceChargeCents')
  const labourChargeCents = centsField(rawLabour, 'Labour charges', fields, 'labourChargeCents')
  const partsCostCents = centsField(rawParts, 'Parts and material costs', fields, 'partsCostCents')
  const additionalChargeCents = centsField(rawAdditional, 'Additional charges', fields, 'additionalChargeCents')
  const rawDiscount = body.discountCents !== undefined ? body.discountCents : existing ? existing.discountCents : 0
  const discountInput = Number(rawDiscount ?? 0)
  if (!Number.isInteger(discountInput) || discountInput < 0) fields.discountCents = 'Discount must be zero or more.'
  const rawTax = body.taxRatePercent !== undefined ? body.taxRatePercent : existing ? existing.taxRatePercent : 0
  const taxRatePercent = Number(rawTax ?? 0)
  if (!Number.isFinite(taxRatePercent) || taxRatePercent < 0 || taxRatePercent > 100) fields.taxRatePercent = 'Tax rate must be between 0 and 100.'
  const rawItems = itemsInput !== undefined ? itemsInput : body.customItems !== undefined ? body.customItems : body.items
  const items = normalizeItems(rawItems)
  if (Object.keys(fields).length) throw new ApiError(422, 'Please fix the highlighted fields.', { fields })
  const itemsCents = items.reduce((sum, item) => sum + Math.round(item.quantity * item.unitPriceCents), 0)
  const subtotalCents = serviceChargeCents + labourChargeCents + partsCostCents + additionalChargeCents + itemsCents
  const discount = Math.max(0, Math.min(Math.round(discountInput), subtotalCents))
  const taxCents = Math.round(((subtotalCents - discount) * taxRatePercent) / 100)
  return {
    serviceChargeCents,
    labourChargeCents,
    partsCostCents,
    additionalChargeCents,
    items,
    discountCents: discount,
    taxRatePercent,
    subtotalCents,
    taxCents,
    totalCents: subtotalCents - discount + taxCents,
  }
}

export function breakdownToLineItems(b: Pick<BreakdownTotals, 'serviceChargeCents' | 'labourChargeCents' | 'partsCostCents' | 'additionalChargeCents' | 'items'>): LineItemInput[] {
  const out: LineItemInput[] = []
  if (b.serviceChargeCents > 0) out.push({ description: 'Service charges', quantity: 1, unitPriceCents: b.serviceChargeCents, category: 'service' })
  if (b.labourChargeCents > 0) out.push({ description: 'Labour charges', quantity: 1, unitPriceCents: b.labourChargeCents, category: 'labour' })
  if (b.partsCostCents > 0) out.push({ description: 'Parts and materials', quantity: 1, unitPriceCents: b.partsCostCents, category: 'parts' })
  if (b.additionalChargeCents > 0) out.push({ description: 'Additional charges', quantity: 1, unitPriceCents: b.additionalChargeCents, category: 'additional' })
  for (const item of b.items) out.push({ description: item.description, quantity: item.quantity, unitPriceCents: item.unitPriceCents, category: 'custom' })
  return out
}

/* ---------- activity + notifications ---------- */

export async function logActivity(
  db: D1Database,
  input: {
    businessId: string
    userId: string | null
    action: string
    entityType: string
    entityId?: string | null
    summary: string
    isDemo?: number
  },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO activity_logs (id, business_id, user_id, action, entity_type, entity_id, summary, is_demo, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(id(), input.businessId, input.userId, input.action, input.entityType, input.entityId ?? null, input.summary.slice(0, 400), input.isDemo ?? 0, now())
    .run()
}

export async function notifyUsers(
  db: D1Database,
  input: {
    businessId: string
    userIds: string[]
    type: string
    title: string
    body?: string | null
    link?: string | null
    isDemo?: number
  },
): Promise<void> {
  const unique = [...new Set(input.userIds)].filter(Boolean)
  if (unique.length === 0) return
  const t = now()
  const statements = unique.map((userId) =>
    db
      .prepare(
        `INSERT INTO notifications (id, business_id, user_id, type, title, body, link, is_demo, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(id(), input.businessId, userId, input.type, input.title.slice(0, 160), input.body?.slice(0, 400) ?? null, input.link ?? null, input.isDemo ?? 0, t),
  )
  await db.batch(statements)
}

/* ---------- rate limiting ---------- */

// Fixed-window counter stored in D1. Used for invitation and public form abuse protection.
export async function enforceRateLimit(db: D1Database, bucket: string, limit: number, windowMs: number, message: string): Promise<void> {
  const t = now()
  const windowEnd = t + windowMs
  await db
    .prepare(
      `INSERT INTO rate_limits (bucket, count, expires_at) VALUES (?, 1, ?)
       ON CONFLICT(bucket) DO UPDATE SET
         count = CASE WHEN rate_limits.expires_at <= ? THEN 1 ELSE rate_limits.count + 1 END,
         expires_at = CASE WHEN rate_limits.expires_at <= ? THEN ? ELSE rate_limits.expires_at END`,
    )
    .bind(bucket, windowEnd, t, t, windowEnd)
    .run()
  const row = await db.prepare(`SELECT count FROM rate_limits WHERE bucket = ?`).bind(bucket).first<{ count: number }>()
  if (row && Number(row.count) > limit) {
    throw new ApiError(429, message, { code: 'rate_limited' })
  }
}

export function clientAddress(request: Request): string {
  const cf = request.headers.get('cf-connecting-ip')?.trim()
  if (cf) return cf
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded || 'local'
}

export async function staffUserIds(db: D1Database, businessId: string): Promise<string[]> {
  const rows = await db.prepare(`SELECT id FROM users WHERE business_id = ? AND active = 1 AND role IN ('OWNER','MANAGER')`).bind(businessId).all<{ id: string }>()
  return rows.results.map((r) => r.id)
}

/* ---------- status maintenance ---------- */

export async function refreshEstimateStatuses(db: D1Database, businessId: string, today: string): Promise<void> {
  await db
    .prepare(`UPDATE estimates SET status = 'Expired' WHERE business_id = ? AND status = 'Sent' AND expiration_date < ?`)
    .bind(businessId, today)
    .run()
}

export async function refreshInvoiceStatuses(db: D1Database, businessId: string, today: string): Promise<void> {
  await db
    .prepare(
      `UPDATE invoices
       SET status = CASE
         WHEN paid_amount_cents >= total_cents THEN 'Paid'
         WHEN due_date < ? THEN 'Overdue'
         WHEN paid_amount_cents > 0 THEN 'Partially Paid'
         ELSE 'Sent'
       END
       WHERE business_id = ? AND status IN ('Sent','Partially Paid','Overdue')`,
    )
    .bind(today, businessId)
    .run()
}

/* ---------- numbering ---------- */

export interface NumberingSettings {
  job_prefix: string
  estimate_prefix: string
  invoice_prefix: string
  next_job_number: number
  next_estimate_number: number
  next_invoice_number: number
}

export function formatNumber(prefix: string, n: number): string {
  return `${prefix}-${String(n).padStart(4, '0')}`
}

export function nextNumber(kind: 'job' | 'estimate' | 'invoice', settings: NumberingSettings): string {
  if (kind === 'job') return formatNumber(settings.job_prefix, Number(settings.next_job_number))
  if (kind === 'estimate') return formatNumber(settings.estimate_prefix, Number(settings.next_estimate_number))
  return formatNumber(settings.invoice_prefix, Number(settings.next_invoice_number))
}

export function bumpCounterStatement(db: D1Database, businessId: string, kind: 'job' | 'estimate' | 'invoice'): D1PreparedStatement {
  const column = kind === 'job' ? 'next_job_number' : kind === 'estimate' ? 'next_estimate_number' : 'next_invoice_number'
  return db.prepare(`UPDATE business_settings SET ${column} = ${column} + 1, updated_at = ? WHERE business_id = ?`).bind(now(), businessId)
}

export async function getSettingsRow(db: D1Database, businessId: string): Promise<Record<string, unknown>> {
  const row = await db.prepare(`SELECT * FROM business_settings WHERE business_id = ?`).bind(businessId).first<Record<string, unknown>>()
  if (!row) throw new ApiError(500, 'Business settings are missing.')
  return row
}

export function mapSettings(row: Record<string, unknown>) {
  return {
    defaultJobDurationMinutes: Number(row.default_job_duration_minutes),
    defaultPriority: String(row.default_priority) as 'Low' | 'Medium' | 'High' | 'Urgent',
    jobPrefix: String(row.job_prefix),
    estimatePrefix: String(row.estimate_prefix),
    invoicePrefix: String(row.invoice_prefix),
    nextJobNumber: Number(row.next_job_number),
    nextEstimateNumber: Number(row.next_estimate_number),
    nextInvoiceNumber: Number(row.next_invoice_number),
    paymentTermsDays: Number(row.payment_terms_days),
    taxRatePercent: Number(row.tax_rate_percent),
    taxLabel: String(row.tax_label),
    paymentInstructions: (row.payment_instructions as string | null) ?? null,
    invoiceFooter: (row.invoice_footer as string | null) ?? null,
    updatedAt: Number(row.updated_at),
  }
}

/* ---------- scheduling conflicts ---------- */

export interface ConflictRow {
  id: string
  job_number: string
  title: string
  start_time: string
  estimated_duration_minutes: number
}

export async function findConflicts(
  db: D1Database,
  businessId: string,
  technicianId: string,
  date: string,
  startTime: string,
  durationMinutes: number,
  excludeJobId: string | null,
): Promise<{ id: string; jobNumber: string; title: string; startTime: string; endTime: string }[]> {
  const rows = await db
    .prepare(
      `SELECT id, job_number, title, start_time, estimated_duration_minutes FROM jobs
       WHERE business_id = ? AND technician_id = ? AND scheduled_date = ? AND status NOT IN ('Cancelled','Completed') AND id != ?`,
    )
    .bind(businessId, technicianId, date, excludeJobId ?? '')
    .all<ConflictRow>()
  const start = minutesOf(startTime)
  const end = start + durationMinutes
  const conflicts: { id: string; jobNumber: string; title: string; startTime: string; endTime: string }[] = []
  for (const row of rows.results) {
    const otherStart = minutesOf(row.start_time)
    const otherEnd = otherStart + Number(row.estimated_duration_minutes)
    if (start < otherEnd && otherStart < end) {
      const fmt = (mins: number) => {
        const h = Math.floor(mins / 60) % 24
        const m = mins % 60
        return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
      }
      conflicts.push({
        id: row.id,
        jobNumber: row.job_number,
        title: row.title,
        startTime: row.start_time,
        endTime: fmt(otherEnd),
      })
    }
  }
  return conflicts.sort((a, b) => a.startTime.localeCompare(b.startTime))
}

/* ---------- dates ---------- */

export function dateRangePreset(preset: string, timezone: string, todayArg?: string): { from: string; to: string } {
  const today = todayArg ?? todayInTz(timezone)
  const [y, m] = today.split('-').map(Number)
  if (preset === 'this_week') {
    const dt = new Date(Date.UTC(y, m - 1, Number(today.slice(8, 10))))
    const weekday = dt.getUTCDay() === 0 ? 6 : dt.getUTCDay() - 1
    const from = addDays(today, -weekday)
    return { from, to: addDays(from, 6) }
  }
  if (preset === 'this_month') {
    const from = `${y}-${String(m).padStart(2, '0')}-01`
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
    return { from, to: `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}` }
  }
  if (preset === 'last_30') return { from: addDays(today, -29), to: today }
  return { from: today, to: today }
}

export function listDates(from: string, to: string): string[] {
  const dates: string[] = []
  let cursor = from
  let guard = 0
  while (cursor <= to && guard < 1000) {
    dates.push(cursor)
    cursor = addDays(cursor, 1)
    guard++
  }
  return dates
}
