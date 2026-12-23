import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import type { Context, MiddlewareHandler } from 'hono'

import type { Role, SessionUser } from '../shared/types'
import { DAY_MS, now } from './db'
import type { AppContext, AuthContext } from './env'
import { ApiError } from './lib'

export const SESSION_COOKIE = 'crewflow_session'
const SESSION_DAYS = 30
const ITERATIONS = 100_000

function b64(bytes: Uint8Array): string {
  let s = ''
  for (const b of bytes) s += String.fromCharCode(b)
  return btoa(s)
}

function unb64(value: string): Uint8Array<ArrayBuffer> {
  const bin = atob(value)
  const buffer = new ArrayBuffer(bin.length)
  const out = new Uint8Array(buffer)
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i)
  return out
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256)
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(new Uint8Array(bits))}`
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  try {
    const [scheme, iterStr, saltStr, hashStr] = stored.split('$')
    if (scheme !== 'pbkdf2') return false
    const iterations = Number(iterStr)
    const salt = unb64(saltStr)
    const expected = unb64(hashStr)
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
    const bits = new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256))
    if (bits.length !== expected.length) return false
    let diff = 0
    for (let i = 0; i < bits.length; i++) diff |= bits[i] ^ expected[i]
    return diff === 0
  } catch {
    return false
  }
}

export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32))
  return b64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function isSecure(request: Request): boolean {
  return new URL(request.url).protocol === 'https:'
}

export async function createSession(c: Context<AppContext>, userId: string, businessId: string): Promise<void> {
  const db = c.env.DB!
  const token = newToken()
  const tokenHash = await sha256Hex(token)
  const t = now()
  const expiresAt = t + SESSION_DAYS * DAY_MS
  await db
    .prepare(`INSERT INTO auth_sessions (id, user_id, business_id, expires_at, created_at) VALUES (?, ?, ?, ?, ?)`)
    .bind(tokenHash, userId, businessId, expiresAt, t)
    .run()
  setCookie(c, SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    secure: isSecure(c.req.raw),
    maxAge: SESSION_DAYS * 24 * 60 * 60,
  })
}

export async function destroySession(c: Context<AppContext>): Promise<void> {
  const token = getCookie(c, SESSION_COOKIE)
  if (token && c.env.DB) {
    const tokenHash = await sha256Hex(token)
    await c.env.DB.prepare(`DELETE FROM auth_sessions WHERE id = ?`).bind(tokenHash).run()
  }
  deleteCookie(c, SESSION_COOKIE, { path: '/' })
}

export async function userFromRequest(db: D1Database, request: Request): Promise<AuthContext | null> {
  const cookie = request.headers.get('cookie') ?? ''
  const match = cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(`${SESSION_COOKIE}=`))
  if (!match) return null
  const token = decodeURIComponent(match.slice(SESSION_COOKIE.length + 1))
  if (!token) return null
  const tokenHash = await sha256Hex(token)
  const row = await db
    .prepare(
      `SELECT s.id AS session_id, s.expires_at, u.id, u.business_id, u.name, u.email, u.role, u.technician_id, u.active
       FROM auth_sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = ?`,
    )
    .bind(tokenHash)
    .first<Record<string, unknown>>()
  if (!row) return null
  if (!row.active || Number(row.expires_at) <= now()) {
    await db.prepare(`DELETE FROM auth_sessions WHERE id = ?`).bind(tokenHash).run()
    return null
  }
  const user: SessionUser = {
    id: String(row.id),
    businessId: String(row.business_id),
    name: String(row.name),
    email: String(row.email),
    role: row.role as Role,
    technicianId: (row.technician_id as string | null) ?? null,
  }
  return { sessionId: String(row.session_id), user }
}

export const requireAuth: MiddlewareHandler<AppContext> = async (c, next) => {
  const auth = await userFromRequest(c.get('db'), c.req.raw)
  if (!auth) throw new ApiError(401, 'Sign in required.')
  c.set('auth', auth)
  await next()
}

export function requireRoles(...roles: Role[]): MiddlewareHandler<AppContext> {
  return async (c, next) => {
    const auth = c.get('auth')
    if (!auth) throw new ApiError(401, 'Sign in required.')
    if (!roles.includes(auth.user.role)) throw new ApiError(403, 'You do not have permission to do this.')
    await next()
  }
}

export const requireStaff = requireRoles('OWNER', 'MANAGER')

export function appOrigin(env: AppContext['Bindings'], request: Request): string {
  return env.APP_ORIGIN || new URL(request.url).origin
}

export function isLoopback(request: Request): boolean {
  const host = new URL(request.url).hostname
  return host === 'localhost' || host === '127.0.0.1' || host === '[::1]'
}
