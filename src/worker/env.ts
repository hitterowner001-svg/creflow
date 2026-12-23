import type { Role, SessionUser } from '../shared/types'

export interface Env {
  ASSETS: Fetcher
  // Local development bindings. Freebuff Sites attaches the real DB and FILES
  // bindings on deploy, together with APP_ORIGIN when configured.
  DB?: D1Database
  FILES?: R2Bucket
  APP_ORIGIN?: string
  // Optional: when set, password reset and team invitation emails are sent through Resend.
  RESEND_API_KEY?: string
  RESET_FROM_EMAIL?: string
  // Verified sender for team invitation emails, for example "CrewFlow <invites@yourdomain.com>".
  INVITE_FROM_EMAIL?: string
  // Optional: override the Resend API base URL for local email tests. Defaults to https://api.resend.com.
  RESEND_API_BASE_URL?: string
  // Optional online card payments through Stripe Checkout. Server-side only.
  STRIPE_SECRET_KEY?: string
  STRIPE_WEBHOOK_SECRET?: string
}

export interface AuthContext {
  sessionId: string
  user: SessionUser & { role: Role }
}

export type Variables = {
  auth: AuthContext
  db: D1Database
}

export type AppContext = { Bindings: Env; Variables: Variables }
