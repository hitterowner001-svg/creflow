import { Hono } from 'hono'

import { requireAuth } from '../auth'
import { todayInTz } from '../db'
import type { AppContext, AuthContext } from '../env'
import { logActivity, notifyUsers, text } from '../lib'
import { refreshEstimateStatuses } from '../lib'

export const dashboard = new Hono<AppContext>()
dashboard.use('*', requireAuth)

const STATUSES = ['New', 'Scheduled', 'In Progress', 'Completed', 'Cancelled']

const JOB_ROWS = `
  SELECT j.id, j.job_number AS jobNumber, j.title, j.customer_id AS customerId, (c.first_name || ' ' || c.last_name) AS customerName,
         j.technician_id AS technicianId, t.full_name AS technicianName, j.scheduled_date AS scheduledDate, j.start_time AS startTime,
         j.estimated_duration_minutes AS estimatedDurationMinutes, j.priority, j.status, j.is_demo AS isDemo
  FROM jobs j
  JOIN customers c ON c.id = j.customer_id AND c.business_id = j.business_id
  LEFT JOIN technicians t ON t.id = j.technician_id AND t.business_id = j.business_id`

function mapJobRow(r: Record<string, unknown>) {
  return {
    id: String(r.id),
    jobNumber: String(r.jobNumber),
    title: String(r.title),
    customerId: String(r.customerId),
    customerName: String(r.customerName),
    technicianId: (r.technicianId as string | null) ?? null,
    technicianName: (r.technicianName as string | null) ?? null,
    scheduledDate: String(r.scheduledDate),
    startTime: String(r.startTime),
    estimatedDurationMinutes: Number(r.estimatedDurationMinutes),
    priority: String(r.priority),
    status: String(r.status),
    isDemo: Boolean(r.isDemo),
  }
}

function overview(rows: { status: string; n: number }[]) {
  const map = new Map(rows.map((r) => [r.status, Number(r.n)]))
  return STATUSES.map((status) => ({ status, count: map.get(status) ?? 0 }))
}

export async function dashboardPayload(db: D1Database, auth: AuthContext) {
  const bid = auth.user.businessId
  const business = await db.prepare(`SELECT name, timezone FROM businesses WHERE id = ?`).bind(bid).first<{ name: string; timezone: string }>()
  const timezone = business?.timezone ?? 'UTC'
  const today = todayInTz(timezone)

  if (auth.user.role === 'TECHNICIAN') {
    const techId = auth.user.technicianId ?? ''
    const metricsRow = await db
      .prepare(
        `SELECT COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN status IN ('New','Scheduled','In Progress') THEN 1 ELSE 0 END), 0) AS active,
           COALESCE(SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END), 0) AS completed,
           COALESCE(SUM(CASE WHEN scheduled_date = ? AND status != 'Cancelled' THEN 1 ELSE 0 END), 0) AS today_jobs
         FROM jobs WHERE business_id = ? AND technician_id = ?`,
      )
      .bind(today, bid, techId)
      .first<Record<string, number>>()
    const todayRows = await db
      .prepare(`${JOB_ROWS} WHERE j.business_id = ? AND j.technician_id = ? AND j.scheduled_date = ? AND j.status != 'Cancelled' ORDER BY j.start_time ASC`)
      .bind(bid, techId, today)
      .all<Record<string, unknown>>()
    const recentRows = await db
      .prepare(`${JOB_ROWS} WHERE j.business_id = ? AND j.technician_id = ? ORDER BY j.updated_at DESC LIMIT 6`)
      .bind(bid, techId)
      .all<Record<string, unknown>>()
    const statusRows = await db
      .prepare(`SELECT status, COUNT(*) AS n FROM jobs WHERE business_id = ? AND technician_id = ? GROUP BY status`)
      .bind(bid, techId)
      .all<{ status: string; n: number }>()
    const activityRows = await db
      .prepare(
        `SELECT l.id, l.action, l.entity_type, l.entity_id, l.summary, l.created_at, u.name AS user_name
         FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id
         WHERE l.business_id = ? AND l.entity_type = 'job' AND l.entity_id IN (SELECT id FROM jobs WHERE business_id = ? AND technician_id = ?)
         ORDER BY l.created_at DESC LIMIT 8`,
      )
      .bind(bid, bid, techId)
      .all<Record<string, unknown>>()
    return {
      role: auth.user.role,
      businessName: business?.name ?? 'CrewFlow',
      timezone,
      today,
      metrics: {
        totalJobs: Number(metricsRow?.total ?? 0),
        activeJobs: Number(metricsRow?.active ?? 0),
        completedJobs: Number(metricsRow?.completed ?? 0),
        pendingPaymentsCents: 0,
        todayJobs: Number(metricsRow?.today_jobs ?? 0),
      },
      todaySchedule: todayRows.results.map(mapJobRow),
      recentJobs: recentRows.results.map(mapJobRow),
      statusOverview: overview(statusRows.results),
      recentActivity: activityRows.results.map((r) => ({
        id: String(r.id),
        action: String(r.action),
        entityType: String(r.entity_type),
        entityId: (r.entity_id as string | null) ?? null,
        summary: String(r.summary),
        userName: (r.user_name as string | null) ?? null,
        createdAt: Number(r.created_at),
      })),
      technicianWorkload: [],
    }
  }

  const [metricsRow, invoiceRow, todayRows, recentRows, statusRows, activityRows, techRows] = await Promise.all([
    db
      .prepare(
        `SELECT COUNT(*) AS total,
           COALESCE(SUM(CASE WHEN status IN ('New','Scheduled','In Progress') THEN 1 ELSE 0 END), 0) AS active,
           COALESCE(SUM(CASE WHEN status = 'Completed' THEN 1 ELSE 0 END), 0) AS completed,
           COALESCE(SUM(CASE WHEN scheduled_date = ? AND status != 'Cancelled' THEN 1 ELSE 0 END), 0) AS today_jobs
         FROM jobs WHERE business_id = ?`,
      )
      .bind(today, bid)
      .first<Record<string, number>>(),
    db
      .prepare(`SELECT COALESCE(SUM(CASE WHEN total_cents > paid_amount_cents THEN total_cents - paid_amount_cents ELSE 0 END), 0) AS pending FROM invoices WHERE business_id = ? AND status NOT IN ('Draft','Cancelled')`)
      .bind(bid)
      .first<{ pending: number }>(),
    db.prepare(`${JOB_ROWS} WHERE j.business_id = ? AND j.scheduled_date = ? AND j.status != 'Cancelled' ORDER BY j.start_time ASC`).bind(bid, today).all<Record<string, unknown>>(),
    db.prepare(`${JOB_ROWS} WHERE j.business_id = ? ORDER BY j.created_at DESC LIMIT 6`).bind(bid).all<Record<string, unknown>>(),
    db.prepare(`SELECT status, COUNT(*) AS n FROM jobs WHERE business_id = ? GROUP BY status`).bind(bid).all<{ status: string; n: number }>(),
    db
      .prepare(`SELECT l.id, l.action, l.entity_type, l.entity_id, l.summary, l.created_at, u.name AS user_name FROM activity_logs l LEFT JOIN users u ON u.id = l.user_id WHERE l.business_id = ? ORDER BY l.created_at DESC LIMIT 8`)
      .bind(bid)
      .all<Record<string, unknown>>(),
    db
      .prepare(
        `SELECT t.id, t.full_name, t.employment_status, t.skills,
           (SELECT COUNT(*) FROM jobs j WHERE j.business_id = t.business_id AND j.technician_id = t.id AND j.status IN ('New','Scheduled','In Progress')) AS active_jobs,
           (SELECT COUNT(*) FROM jobs j WHERE j.business_id = t.business_id AND j.technician_id = t.id AND j.status = 'Completed') AS completed_jobs
         FROM technicians t WHERE t.business_id = ?
         ORDER BY CASE WHEN t.employment_status = 'Active' THEN 0 ELSE 1 END, active_jobs DESC, t.full_name ASC LIMIT 12`,
      )
      .bind(bid)
      .all<Record<string, unknown>>(),
  ])

  return {
    role: auth.user.role,
    businessName: business?.name ?? 'CrewFlow',
    timezone,
    today,
    metrics: {
      totalJobs: Number(metricsRow?.total ?? 0),
      activeJobs: Number(metricsRow?.active ?? 0),
      completedJobs: Number(metricsRow?.completed ?? 0),
      pendingPaymentsCents: Number(invoiceRow?.pending ?? 0),
      todayJobs: Number(metricsRow?.today_jobs ?? 0),
    },
    todaySchedule: todayRows.results.map(mapJobRow),
    recentJobs: recentRows.results.map(mapJobRow),
    statusOverview: overview(statusRows.results),
    recentActivity: activityRows.results.map((r) => ({
      id: String(r.id),
      action: String(r.action),
      entityType: String(r.entity_type),
      entityId: (r.entity_id as string | null) ?? null,
      summary: String(r.summary),
      userName: (r.user_name as string | null) ?? null,
      createdAt: Number(r.created_at),
    })),
    technicianWorkload: techRows.results.map((r) => {
      let skills: string[] = []
      try {
        const parsed = JSON.parse(String(r.skills ?? '[]'))
        if (Array.isArray(parsed)) skills = parsed.filter((s): s is string => typeof s === 'string')
      } catch {
        skills = []
      }
      return {
        id: String(r.id),
        fullName: String(r.full_name),
        employmentStatus: String(r.employment_status),
        skills,
        activeJobs: Number(r.active_jobs ?? 0),
        completedJobs: Number(r.completed_jobs ?? 0),
      }
    }),
  }
}

dashboard.get('/', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const business = await db.prepare(`SELECT timezone FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  await refreshEstimateStatuses(db, bid, today)
  void logActivity
  void notifyUsers
  void text
  return c.json(await dashboardPayload(db, c.get('auth')))
})
