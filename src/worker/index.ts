import { Hono } from 'hono'

import { requireAuth } from './auth'
import { requireDb } from './db'
import type { AppContext } from './env'
import { ApiError } from './lib'
import { authRoutes } from './routes/auth'
import { customers } from './routes/customers'
import { dashboard } from './routes/dashboard'
import { earnings, payouts } from './routes/earnings'
import { estimates } from './routes/estimates'
import { expenses } from './routes/expenses'
import { finance } from './routes/finance'
import { invitations, publicInvitations } from './routes/invitations'
import { invoices } from './routes/invoices'
import { publicPay } from './routes/publicPay'
import { jobs } from './routes/jobs'
import { notifications } from './routes/notifications'
import { reports } from './routes/reports'
import { settings, team } from './routes/settings'
import { technicians } from './routes/technicians'

const app = new Hono<AppContext>()

app.get('/api/health', (c) => c.json({ ok: true, app: 'CrewFlow' }))

const api = new Hono<AppContext>()

// Private JSON only. Mutations must come from this same origin.
api.use('*', async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  c.header('X-Content-Type-Options', 'nosniff')
  const method = c.req.method
  if (method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS') {
    const origin = c.req.header('Origin')
    if (origin) {
      const allowed = new Set<string>([new URL(c.req.url).origin])
      if (c.env.APP_ORIGIN) {
        try {
          allowed.add(new URL(c.env.APP_ORIGIN).origin)
        } catch {
          // Ignore a malformed configured origin; same-origin requests still pass.
        }
      }
      if (!allowed.has(origin)) return c.json({ error: 'Cross-origin request refused.' }, 403)
    }
  }
  await next()
})
api.use('*', requireDb)

api.route('/auth', authRoutes)
api.route('/public', publicPay)
api.route('/public/invitations', publicInvitations)

const priv = new Hono<AppContext>()
priv.use('*', requireAuth)
priv.route('/dashboard', dashboard)
priv.route('/jobs', jobs)
priv.route('/customers', customers)
priv.route('/technicians', technicians)
priv.route('/estimates', estimates)
priv.route('/invoices', invoices)
priv.route('/reports', reports)
priv.route('/notifications', notifications)
priv.route('/settings', settings)
priv.route('/team/invitations', invitations)
priv.route('/team', team)
priv.route('/expenses', expenses)
priv.route('/finance', finance)
priv.route('/earnings', earnings)
priv.route('/payouts', payouts)
api.route('/', priv)

app.route('/api', api)

app.onError((error) => {
  if (error instanceof ApiError) {
    return new Response(JSON.stringify({ error: error.message, ...error.extra }), {
      status: error.status,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
    })
  }
  console.error(error)
  return new Response(JSON.stringify({ error: 'Something went wrong. Please try again.' }), {
    status: 500,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, no-store' },
  })
})

app.notFound((c) => {
  c.header('Cache-Control', 'private, no-store')
  return c.req.path.startsWith('/api/') ? c.json({ error: 'Not found.' }, 404) : c.env.ASSETS.fetch(c.req.raw)
})

export default app
