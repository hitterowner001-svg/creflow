import { Hono } from 'hono'

import { newToken, sha256Hex } from '../auth'
import { id, now, todayInTz } from '../db'
import type { AppContext } from '../env'
import { ApiError, logActivity, readBody, text } from '../lib'

// Public invoice payment endpoints. These routes never require a session and
// only expose the minimum invoice data for a valid, unexpired token.
export const publicPay = new Hono<AppContext>()

async function hmacSha256Hex(secret: string, payload: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(payload))
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

async function loadLink(db: D1Database, token: string) {
  const tokenHash = await sha256Hex(token)
  const row = await db
    .prepare(
      `SELECT l.id AS link_id, l.business_id, l.invoice_id, l.expires_at,
              i.invoice_number, i.status, i.total_cents, i.paid_amount_cents, i.due_date, i.is_demo,
              b.name AS business_name, b.currency, b.timezone
       FROM payment_links l
       JOIN invoices i ON i.id = l.invoice_id AND i.business_id = l.business_id
       JOIN businesses b ON b.id = l.business_id
       WHERE l.token_hash = ?`,
    )
    .bind(tokenHash)
    .first<Record<string, unknown>>()
  if (!row) throw new ApiError(404, 'This payment link is not valid.')
  if (Number(row.expires_at) <= now()) throw new ApiError(410, 'This payment link has expired. Ask the business for a new link.')
  return row
}

function publicInvoiceState(row: Record<string, unknown>) {
  const total = Number(row.total_cents)
  const paid = Number(row.paid_amount_cents)
  const outstanding = Math.max(0, total - paid)
  const blocked = Boolean(row.is_demo) || row.status === 'Draft' || row.status === 'Cancelled'
  return {
    invoiceNumber: String(row.invoice_number),
    businessName: String(row.business_name),
    currency: String(row.currency || 'USD'),
    amountDueCents: blocked ? 0 : outstanding,
    invoiceTotalCents: total,
    paidAmountCents: paid,
    status: blocked ? String(row.status) : outstanding <= 0 ? 'Paid' : paid > 0 ? 'Partially Paid' : 'Unpaid',
    payable: !blocked && outstanding > 0,
  }
}

function appOrigin(c: { env: AppContext['Bindings']; req: { url: string } }): string {
  return c.env.APP_ORIGIN || new URL(c.req.url).origin
}

export async function recordGatewayPayment(
  db: D1Database,
  input: { businessId: string; invoiceId: string; amountCents: number; gatewayRef: string; provider: string },
): Promise<{ applied: boolean; amountCents: number; duplicate: boolean }> {
  const prior = await db.prepare(`SELECT id, amount_cents FROM payments WHERE business_id = ? AND gateway_ref = ?`).bind(input.businessId, input.gatewayRef).first<{ id: string; amount_cents: number }>()
  if (prior) return { applied: false, amountCents: Number(prior.amount_cents), duplicate: true }
  const invoice = await db
    .prepare(`SELECT i.*, b.timezone FROM invoices i JOIN businesses b ON b.id = i.business_id WHERE i.business_id = ? AND i.id = ?`)
    .bind(input.businessId, input.invoiceId)
    .first<Record<string, unknown>>()
  if (!invoice) throw new ApiError(404, 'Invoice not found.')
  if (invoice.is_demo) throw new ApiError(409, 'Sample invoices cannot take payments.')
  if (invoice.status === 'Draft' || invoice.status === 'Cancelled') throw new ApiError(409, 'This invoice cannot take payments.')
  const total = Number(invoice.total_cents)
  const paid = Number(invoice.paid_amount_cents)
  const outstanding = Math.max(0, total - paid)
  if (outstanding <= 0) return { applied: false, amountCents: 0, duplicate: false }
  const amount = Math.min(Math.max(0, Math.round(input.amountCents)), outstanding)
  if (amount <= 0) return { applied: false, amountCents: 0, duplicate: false }
  const today = todayInTz(String(invoice.timezone ?? 'UTC'))
  const newPaid = paid + amount
  const newStatus = newPaid >= total ? 'Paid' : (invoice.due_date as string) < today ? 'Overdue' : 'Partially Paid'
  const t = now()
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO payments (id, business_id, invoice_id, amount_cents, method, reference, paid_at, note, recorded_by, is_demo, gateway_ref, created_at)
           VALUES (?, ?, ?, ?, 'Online', ?, ?, ?, NULL, 0, ?, ?)`,
        )
        .bind(id(), input.businessId, input.invoiceId, amount, input.gatewayRef, today, `${input.provider} online payment verified on the server.`, input.gatewayRef, t),
      db.prepare(`UPDATE invoices SET paid_amount_cents = ?, status = ?, updated_at = ? WHERE business_id = ? AND id = ?`).bind(newPaid, newStatus, t, input.businessId, input.invoiceId),
      db.prepare(`UPDATE technician_earnings SET invoice_id = COALESCE(invoice_id, ?), updated_at = ? WHERE business_id = ? AND job_id = ?`).bind(input.invoiceId, t, input.businessId, invoice.job_id ?? ''),
    ])
  } catch (error) {
    const again = await db.prepare(`SELECT id, amount_cents FROM payments WHERE business_id = ? AND gateway_ref = ?`).bind(input.businessId, input.gatewayRef).first<{ id: string; amount_cents: number }>()
    if (again) return { applied: false, amountCents: Number(again.amount_cents), duplicate: true }
    throw error
  }
  await logActivity(db, {
    businessId: input.businessId,
    userId: null,
    action: 'payment_recorded',
    entityType: 'invoice',
    entityId: input.invoiceId,
    summary: `Online payment of ${(amount / 100).toFixed(2)} verified for ${String(invoice.invoice_number)}.`,
  })
  return { applied: true, amountCents: amount, duplicate: false }
}

publicPay.get('/pay/:token', async (c) => {
  const db = c.get('db')
  const row = await loadLink(db, c.req.param('token'))
  return c.json({
    ...publicInvoiceState(row),
    expiresAt: Number(row.expires_at),
    gatewayAvailable: Boolean(c.env.STRIPE_SECRET_KEY),
  })
})

publicPay.post('/pay/:token/checkout', async (c) => {
  const db = c.get('db')
  const token = c.req.param('token')
  const row = await loadLink(db, token)
  const state = publicInvoiceState(row)
  if (!state.payable) throw new ApiError(409, state.status === 'Paid' ? 'This invoice is already paid.' : 'This invoice cannot take online payments.')
  const secret = c.env.STRIPE_SECRET_KEY
  if (!secret) {
    throw new ApiError(503, 'Online card payments are not configured yet. Ask the business for another payment method.', { code: 'gateway_not_configured' })
  }
  const origin = appOrigin(c)
  const form = new URLSearchParams()
  form.set('mode', 'payment')
  form.set('success_url', `${origin}/pay/${token}?status=success&session_id={CHECKOUT_SESSION_ID}`)
  form.set('cancel_url', `${origin}/pay/${token}?status=cancelled`)
  form.set('line_items[0][quantity]', '1')
  form.set('line_items[0][price_data][currency]', String(row.currency || 'USD').toLowerCase())
  form.set('line_items[0][price_data][unit_amount]', String(state.amountDueCents))
  form.set('line_items[0][price_data][product_data][name]', `Invoice ${state.invoiceNumber} — ${state.businessName}`)
  form.set('metadata[invoice_id]', String(row.invoice_id))
  form.set('metadata[business_id]', String(row.business_id))
  form.set('metadata[link_id]', String(row.link_id))
  const res = await fetch('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  })
  const data = (await res.json().catch(() => null)) as { id?: string; url?: string; error?: { message?: string } } | null
  if (!res.ok || !data?.url || !data?.id) {
    console.error('Stripe checkout session failed', res.status, data?.error?.message)
    throw new ApiError(502, 'The payment provider could not start the payment. Please try again later.')
  }
  return c.json({ url: data.url, sessionId: data.id })
})

publicPay.post('/pay/:token/verify', async (c) => {
  const db = c.get('db')
  const token = c.req.param('token')
  const row = await loadLink(db, token)
  const body = await readBody(c)
  const sessionId = text(body.sessionId, 200)
  if (!sessionId) throw new ApiError(422, 'Payment session is missing.')
  const secret = c.env.STRIPE_SECRET_KEY
  if (!secret) throw new ApiError(503, 'Online card payments are not configured yet.', { code: 'gateway_not_configured' })
  const res = await fetch(`https://api.stripe.com/v1/checkout/sessions/${encodeURIComponent(sessionId)}`, {
    headers: { Authorization: `Bearer ${secret}` },
  })
  const session = (await res.json().catch(() => null)) as null | { id?: string; payment_status?: string; amount_total?: number; metadata?: Record<string, string>; error?: { message?: string } }
  if (!res.ok || !session?.id) throw new ApiError(502, 'Could not verify the payment with the provider.')
  const matches = session.metadata?.invoice_id === String(row.invoice_id) && session.metadata?.business_id === String(row.business_id)
  if (!matches) throw new ApiError(409, 'This payment session does not belong to this invoice.')
  if (session.payment_status !== 'paid') return c.json({ paid: false, status: session.payment_status ?? 'unpaid' })
  const result = await recordGatewayPayment(db, {
    businessId: String(row.business_id),
    invoiceId: String(row.invoice_id),
    amountCents: Number(session.amount_total ?? 0),
    gatewayRef: String(session.id),
    provider: 'Stripe',
  })
  const fresh = await loadLink(db, token)
  return c.json({ paid: true, ...publicInvoiceState(fresh), applied: result.applied, duplicate: result.duplicate })
})

publicPay.post('/stripe/webhook', async (c) => {
  const db = c.get('db')
  const secret = c.env.STRIPE_WEBHOOK_SECRET
  if (!secret) throw new ApiError(503, 'Stripe webhook is not configured.')
  const raw = await c.req.text()
  const header = c.req.header('stripe-signature') ?? ''
  const parts = Object.fromEntries(header.split(',').map((part) => part.trim().split('=')).filter((p) => p.length === 2))
  const timestamp = Number(parts.t)
  const signature = parts.v1
  if (!timestamp || !signature || Math.abs(Math.floor(Date.now() / 1000) - timestamp) > 300) {
    throw new ApiError(400, 'Invalid webhook signature.')
  }
  const expected = await hmacSha256Hex(secret, `${timestamp}.${raw}`)
  if (expected.length !== signature.length || !expected.split('').every((ch, i) => ch === signature[i])) {
    throw new ApiError(400, 'Invalid webhook signature.')
  }
  let event: { id?: string; type?: string; data?: { object?: Record<string, unknown> } }
  try {
    event = JSON.parse(raw)
  } catch {
    throw new ApiError(400, 'Invalid webhook payload.')
  }
  if (!event?.id || !event.type) throw new ApiError(400, 'Invalid webhook payload.')
  const seen = await db.prepare(`SELECT id FROM webhook_events WHERE provider = 'stripe' AND event_id = ?`).bind(event.id).first()
  if (seen) return c.json({ received: true, duplicate: true })
  const object = event.data?.object ?? {}
  const businessId = typeof object.metadata === 'object' && object.metadata ? String((object.metadata as Record<string, unknown>).business_id ?? '') : ''
  const invoiceId = typeof object.metadata === 'object' && object.metadata ? String((object.metadata as Record<string, unknown>).invoice_id ?? '') : ''
  let applied = false
  if (event.type === 'checkout.session.completed' && object.payment_status === 'paid' && businessId && invoiceId && typeof object.id === 'string') {
    const result = await recordGatewayPayment(db, {
      businessId,
      invoiceId,
      amountCents: Number(object.amount_total ?? 0),
      gatewayRef: object.id,
      provider: 'Stripe',
    })
    applied = result.applied
  }
  await db
    .prepare(`INSERT OR IGNORE INTO webhook_events (id, provider, event_id, business_id, created_at) VALUES (?, 'stripe', ?, ?, ?)`)
    .bind(id(), event.id, businessId || null, now())
    .run()
  return c.json({ received: true, applied })
})

export { newToken }
