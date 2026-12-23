import { Hono } from 'hono'

import { requireStaff } from '../auth'
import { dateOfTimestamp, todayInTz } from '../db'
import type { AppContext } from '../env'
import { ApiError, listDates, refreshEstimateStatuses, refreshInvoiceStatuses, text, validDate } from '../lib'

export const reports = new Hono<AppContext>()
reports.use('*', requireStaff)

const JOB_STATUSES = ['New', 'Scheduled', 'In Progress', 'Completed', 'Cancelled']
const ESTIMATE_STATUSES = ['Draft', 'Sent', 'Approved', 'Declined', 'Expired']

reports.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const business = await db.prepare(`SELECT timezone, currency FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string; currency: string }>()
  const timezone = business?.timezone ?? 'UTC'
  const today = todayInTz(timezone)
  const from = text(c.req.query('from'), 10)
  const to = text(c.req.query('to'), 10)
  if (!validDate(from) || !validDate(to)) throw new ApiError(422, 'Choose a valid start and end date.')
  if (from > to) throw new ApiError(422, 'Start date must be on or before the end date.')
  const spanDays = Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / 86_400_000) + 1
  if (spanDays > 366) throw new ApiError(422, 'Report range can be up to 12 months.')

  await refreshEstimateStatuses(db, bid, today)
  await refreshInvoiceStatuses(db, bid, today)

  const [jobsRows, invoiceRows, paymentRows, estimateRows, techRows] = await Promise.all([
    db
      .prepare(`SELECT id, status, priority, technician_id, scheduled_date, completed_at, is_demo FROM jobs WHERE business_id = ? AND (scheduled_date BETWEEN ? AND ? OR status = 'Completed')`)
      .bind(bid, from, to)
      .all<Record<string, unknown>>(),
    db
      .prepare(`SELECT id, status, issue_date, due_date, total_cents, paid_amount_cents FROM invoices WHERE business_id = ?`)
      .bind(bid)
      .all<Record<string, unknown>>(),
    db.prepare(`SELECT id, amount_cents, method, paid_at FROM payments WHERE business_id = ? AND paid_at BETWEEN ? AND ?`).bind(bid, from, to).all<Record<string, unknown>>(),
    db.prepare(`SELECT id, status, issue_date, total_cents FROM estimates WHERE business_id = ?`).bind(bid).all<Record<string, unknown>>(),
    db.prepare(`SELECT id, full_name, employment_status FROM technicians WHERE business_id = ? ORDER BY full_name ASC`).bind(bid).all<Record<string, unknown>>(),
  ])

  const jobs = jobsRows.results
  const jobsInRange = jobs.filter((j) => String(j.scheduled_date) >= from && String(j.scheduled_date) <= to)
  const completedJobs = jobs.filter((j) => j.status === 'Completed' && j.completed_at !== null && j.completed_at !== undefined)
  const completedInRange = completedJobs.filter((j) => {
    const d = dateOfTimestamp(Number(j.completed_at), timezone)
    return d >= from && d <= to
  })

  /* completed over time: daily for short ranges, monthly for long ranges */
  const useMonths = spanDays > 62
  const completedSeries: { label: string; count: number }[] = []
  if (useMonths) {
    const cursor = new Date(from + 'T00:00:00Z')
    const end = new Date(to + 'T00:00:00Z')
    while (cursor <= end) {
      const label = `${cursor.getUTCFullYear()}-${String(cursor.getUTCMonth() + 1).padStart(2, '0')}`
      if (!completedSeries.some((b) => b.label === label)) completedSeries.push({ label, count: 0 })
      cursor.setUTCMonth(cursor.getUTCMonth() + 1)
    }
    for (const j of completedInRange) {
      const label = dateOfTimestamp(Number(j.completed_at), timezone).slice(0, 7)
      const bucket = completedSeries.find((b) => b.label === label)
      if (bucket) bucket.count++
    }
  } else {
    const dates = listDates(from, to)
    const counts = new Map<string, number>()
    for (const j of completedInRange) {
      const d = dateOfTimestamp(Number(j.completed_at), timezone)
      counts.set(d, (counts.get(d) ?? 0) + 1)
    }
    for (const d of dates) completedSeries.push({ label: d, count: counts.get(d) ?? 0 })
  }

  const statusMap = new Map<string, number>()
  for (const j of jobsInRange) statusMap.set(String(j.status), (statusMap.get(String(j.status)) ?? 0) + 1)
  const jobsByStatus = JOB_STATUSES.map((status) => ({ status, count: statusMap.get(status) ?? 0 }))

  const techWorkload = techRows.results.map((tRow) => {
    const own = jobsInRange.filter((j) => j.technician_id === tRow.id)
    return {
      id: String(tRow.id),
      fullName: String(tRow.full_name),
      employmentStatus: String(tRow.employment_status),
      active: own.filter((j) => ['New', 'Scheduled', 'In Progress'].includes(String(j.status))).length,
      completed: own.filter((j) => j.status === 'Completed').length,
      cancelled: own.filter((j) => j.status === 'Cancelled').length,
      total: own.length,
    }
  })

  const invoicesInRange = invoiceRows.results.filter((i) => String(i.issue_date) >= from && String(i.issue_date) <= to)
  const issued = invoicesInRange.filter((i) => i.status !== 'Draft' && i.status !== 'Cancelled')
  const draftInvoices = invoicesInRange.filter((i) => i.status === 'Draft')
  const invoicedCents = issued.reduce((sum, i) => sum + Number(i.total_cents), 0)
  const outstandingCents = issued.reduce((sum, i) => sum + Math.max(0, Number(i.total_cents) - Number(i.paid_amount_cents)), 0)
  const overdueCents = issued.reduce((sum, i) => sum + (String(i.due_date) < today ? Math.max(0, Number(i.total_cents) - Number(i.paid_amount_cents)) : 0), 0)
  const draftInvoicesCents = draftInvoices.reduce((sum, i) => sum + Number(i.total_cents), 0)

  const payments = paymentRows.results
  const collectedCents = payments.reduce((sum, p) => sum + Number(p.amount_cents), 0)
  const methodMap = new Map<string, { count: number; totalCents: number }>()
  for (const p of payments) {
    const key = String(p.method)
    const entry = methodMap.get(key) ?? { count: 0, totalCents: 0 }
    entry.count++
    entry.totalCents += Number(p.amount_cents)
    methodMap.set(key, entry)
  }
  const paymentsByMethod = [...methodMap.entries()].map(([method, v]) => ({ method, count: v.count, totalCents: v.totalCents })).sort((a, b) => b.totalCents - a.totalCents)

  const estimatesInRange = estimateRows.results.filter((e) => String(e.issue_date) >= from && String(e.issue_date) <= to)
  const estimatesByStatus = ESTIMATE_STATUSES.map((status) => {
    const rows = estimatesInRange.filter((e) => e.status === status)
    return { status, count: rows.length, totalCents: rows.reduce((sum, e) => sum + Number(e.total_cents), 0) }
  })
  const approved = estimatesByStatus.find((e) => e.status === 'Approved')
  const declined = estimatesByStatus.find((e) => e.status === 'Declined')

  return c.json({
    from,
    to,
    today,
    timezone,
    currency: business?.currency ?? 'USD',
    bucket: useMonths ? 'month' : 'day',
    summary: {
      jobsScheduled: jobsInRange.length,
      jobsCompleted: completedInRange.length,
      jobsActive: jobsInRange.filter((j) => ['New', 'Scheduled', 'In Progress'].includes(String(j.status))).length,
      jobsCancelled: jobsInRange.filter((j) => j.status === 'Cancelled').length,
      invoicedCents,
      collectedCents,
      outstandingCents,
      overdueCents,
      draftInvoicesCents,
      estimatesApprovedCount: approved?.count ?? 0,
      estimatesApprovedCents: approved?.totalCents ?? 0,
      estimatesDeclinedCount: declined?.count ?? 0,
      estimatesDeclinedCents: declined?.totalCents ?? 0,
    },
    jobsCompletedOverTime: completedSeries,
    jobsByStatus,
    technicianWorkload: techWorkload,
    paymentsByMethod,
    estimatesByStatus,
  })
})
