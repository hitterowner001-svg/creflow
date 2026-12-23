import { Hono } from 'hono'

import { requireStaff } from '../auth'
import { todayInTz } from '../db'
import type { AppContext } from '../env'
import { refreshInvoiceStatuses } from '../lib'

export const finance = new Hono<AppContext>()
finance.use('*', requireStaff)

finance.get('/summary', async (c) => {
  const db = c.get('db')
  const bid = c.get('auth').user.businessId
  const business = await db.prepare(`SELECT timezone, currency FROM businesses WHERE id = ?`).bind(bid).first<{ timezone: string; currency: string }>()
  const today = todayInTz(business?.timezone ?? 'UTC')
  await refreshInvoiceStatuses(db, bid, today)

  const [invoiceRows, paymentRows, earningRows, payoutRows, expenseRows] = await Promise.all([
    db.prepare(`SELECT status, total_cents, paid_amount_cents FROM invoices WHERE business_id = ?`).bind(bid).all<Record<string, unknown>>(),
    db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS total, COUNT(*) AS n FROM payments WHERE business_id = ?`).bind(bid).first<Record<string, unknown>>(),
    db
      .prepare(`SELECT COALESCE(SUM(final_earning_cents), 0) AS total, COALESCE(SUM(paid_amount_cents), 0) AS paid, COUNT(*) AS n FROM technician_earnings WHERE business_id = ?`)
      .bind(bid)
      .first<Record<string, unknown>>(),
    db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS total, COUNT(*) AS n FROM technician_payouts WHERE business_id = ?`).bind(bid).first<Record<string, unknown>>(),
    db.prepare(`SELECT COALESCE(SUM(amount_cents), 0) AS total, COUNT(*) AS n FROM expenses WHERE business_id = ?`).bind(bid).first<Record<string, unknown>>(),
  ])

  const issued = invoiceRows.results.filter((i) => i.status !== 'Draft' && i.status !== 'Cancelled')
  const invoicedCents = issued.reduce((sum, i) => sum + Number(i.total_cents), 0)
  const outstandingCents = issued.reduce((sum, i) => sum + Math.max(0, Number(i.total_cents) - Number(i.paid_amount_cents)), 0)
  const draftInvoicesCents = invoiceRows.results.filter((i) => i.status === 'Draft').reduce((sum, i) => sum + Number(i.total_cents), 0)
  const collectedCents = Number(paymentRows?.total ?? 0)
  const technicianEarningsCents = Number(earningRows?.total ?? 0)
  const technicianPayoutsCents = Number(payoutRows?.total ?? 0)
  const expensesCents = Number(expenseRows?.total ?? 0)
  // Operating balance uses collected cash only, minus recorded expenses and technician payouts.
  const operatingBalanceCents = collectedCents - expensesCents - technicianPayoutsCents
  return c.json({
    currency: business?.currency ?? 'USD',
    today,
    summary: {
      invoicedCents,
      collectedCents,
      outstandingCents,
      draftInvoicesCents,
      technicianEarningsCents,
      technicianPaidCents: Number(earningRows?.paid ?? 0),
      technicianPendingEarningsCents: Math.max(0, technicianEarningsCents - Number(earningRows?.paid ?? 0)),
      technicianPayoutsCents,
      expensesCents,
      operatingBalanceCents,
      paymentCount: Number(paymentRows?.n ?? 0),
      expenseCount: Number(expenseRows?.n ?? 0),
      payoutCount: Number(payoutRows?.n ?? 0),
      earningsCount: Number(earningRows?.n ?? 0),
    },
  })
})
