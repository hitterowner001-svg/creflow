import { Hono } from 'hono'

import { requireAuth } from '../auth'
import { now } from '../db'
import type { AppContext } from '../env'
import { ApiError } from '../lib'

export const notifications = new Hono<AppContext>()
notifications.use('*', requireAuth)

notifications.get('/', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const limit = Math.min(50, Math.max(1, Math.floor(Number(c.req.query('limit') ?? 20)) || 20))
  const rows = await db
    .prepare(`SELECT id, type, title, body, link, read_at, created_at FROM notifications WHERE business_id = ? AND user_id = ? ORDER BY created_at DESC LIMIT ?`)
    .bind(auth.user.businessId, auth.user.id, limit)
    .all<Record<string, unknown>>()
  const unread = await db
    .prepare(`SELECT COUNT(*) AS n FROM notifications WHERE business_id = ? AND user_id = ? AND read_at IS NULL`)
    .bind(auth.user.businessId, auth.user.id)
    .first<{ n: number }>()
  return c.json({
    items: rows.results.map((n) => ({
      id: String(n.id),
      type: String(n.type),
      title: String(n.title),
      body: (n.body as string | null) ?? null,
      link: (n.link as string | null) ?? null,
      readAt: n.read_at === null || n.read_at === undefined ? null : Number(n.read_at),
      createdAt: Number(n.created_at),
    })),
    unread: Number(unread?.n ?? 0),
  })
})

notifications.post('/read-all', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  await db.prepare(`UPDATE notifications SET read_at = ? WHERE business_id = ? AND user_id = ? AND read_at IS NULL`).bind(now(), auth.user.businessId, auth.user.id).run()
  return c.json({ ok: true })
})

notifications.post('/:id/read', async (c) => {
  const db = c.get('db')
  const auth = c.get('auth')
  const result = await db
    .prepare(`UPDATE notifications SET read_at = ? WHERE business_id = ? AND user_id = ? AND id = ?`)
    .bind(now(), auth.user.businessId, auth.user.id, c.req.param('id'))
    .run()
  if (!result.meta.changes) throw new ApiError(404, 'Notification not found.')
  return c.json({ ok: true })
})
