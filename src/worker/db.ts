import type { MiddlewareHandler } from 'hono'

import type { AppContext } from './env'

// The schema lives with the Worker and is created on the first request of each
// isolate. Every business-owned table carries business_id so queries can
// always scope rows to the signed-in workspace.
const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS businesses (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    business_type TEXT NOT NULL,
    country TEXT NOT NULL,
    currency TEXT NOT NULL,
    timezone TEXT NOT NULL,
    email TEXT,
    phone TEXT,
    address TEXT,
    website TEXT,
    logo_key TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL COLLATE NOCASE UNIQUE,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('OWNER','MANAGER','TECHNICIAN')),
    technician_id TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    is_demo INTEGER NOT NULL DEFAULT 0,
    last_login_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS users_business ON users(business_id, role)`,
  `CREATE TABLE IF NOT EXISTS technicians (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    full_name TEXT NOT NULL,
    email TEXT NOT NULL,
    phone TEXT,
    skills TEXT NOT NULL DEFAULT '[]',
    availability TEXT,
    employment_status TEXT NOT NULL DEFAULT 'Active' CHECK (employment_status IN ('Active','Inactive')),
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS technicians_business ON technicians(business_id, employment_status)`,
  `CREATE TABLE IF NOT EXISTS customers (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    first_name TEXT NOT NULL,
    last_name TEXT NOT NULL,
    company_name TEXT,
    phone TEXT,
    email TEXT,
    billing_address TEXT,
    service_address TEXT,
    notes TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS customers_business ON customers(business_id, last_name, first_name)`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    job_number TEXT NOT NULL,
    title TEXT NOT NULL,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
    service_address TEXT NOT NULL,
    description TEXT,
    technician_id TEXT REFERENCES technicians(id) ON DELETE SET NULL,
    scheduled_date TEXT NOT NULL,
    start_time TEXT NOT NULL,
    estimated_duration_minutes INTEGER NOT NULL DEFAULT 60,
    priority TEXT NOT NULL DEFAULT 'Medium' CHECK (priority IN ('Low','Medium','High','Urgent')),
    status TEXT NOT NULL DEFAULT 'New' CHECK (status IN ('New','Scheduled','In Progress','Completed','Cancelled')),
    internal_notes TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    completed_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (business_id, job_number)
  )`,
  `CREATE INDEX IF NOT EXISTS jobs_business_date ON jobs(business_id, scheduled_date, start_time)`,
  `CREATE INDEX IF NOT EXISTS jobs_business_tech ON jobs(business_id, technician_id, scheduled_date)`,
  `CREATE INDEX IF NOT EXISTS jobs_business_customer ON jobs(business_id, customer_id)`,
  `CREATE INDEX IF NOT EXISTS jobs_business_status ON jobs(business_id, status)`,
  `CREATE TABLE IF NOT EXISTS job_notes (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    note TEXT NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS job_notes_job ON job_notes(business_id, job_id, created_at)`,
  `CREATE TABLE IF NOT EXISTS job_attachments (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    file_key TEXT NOT NULL,
    file_name TEXT NOT NULL,
    content_type TEXT NOT NULL,
    size INTEGER NOT NULL,
    uploaded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS job_attachments_job ON job_attachments(business_id, job_id)`,
  `CREATE TABLE IF NOT EXISTS estimates (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    estimate_number TEXT NOT NULL,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
    job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Sent','Approved','Declined','Expired')),
    issue_date TEXT NOT NULL,
    expiration_date TEXT NOT NULL,
    tax_rate_percent REAL NOT NULL DEFAULT 0,
    discount_cents INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    subtotal_cents INTEGER NOT NULL DEFAULT 0,
    tax_cents INTEGER NOT NULL DEFAULT 0,
    total_cents INTEGER NOT NULL DEFAULT 0,
    converted_invoice_id TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (business_id, estimate_number)
  )`,
  `CREATE INDEX IF NOT EXISTS estimates_business_customer ON estimates(business_id, customer_id)`,
  `CREATE TABLE IF NOT EXISTS estimate_items (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    estimate_id TEXT NOT NULL REFERENCES estimates(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    quantity REAL NOT NULL,
    unit_price_cents INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS estimate_items_estimate ON estimate_items(business_id, estimate_id, position)`,
  `CREATE TABLE IF NOT EXISTS invoices (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    invoice_number TEXT NOT NULL,
    customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
    job_id TEXT REFERENCES jobs(id) ON DELETE SET NULL,
    status TEXT NOT NULL DEFAULT 'Draft' CHECK (status IN ('Draft','Sent','Partially Paid','Paid','Overdue','Cancelled')),
    issue_date TEXT NOT NULL,
    due_date TEXT NOT NULL,
    tax_rate_percent REAL NOT NULL DEFAULT 0,
    discount_cents INTEGER NOT NULL DEFAULT 0,
    notes TEXT,
    subtotal_cents INTEGER NOT NULL DEFAULT 0,
    tax_cents INTEGER NOT NULL DEFAULT 0,
    total_cents INTEGER NOT NULL DEFAULT 0,
    paid_amount_cents INTEGER NOT NULL DEFAULT 0,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (business_id, invoice_number)
  )`,
  `CREATE INDEX IF NOT EXISTS invoices_business_customer ON invoices(business_id, customer_id)`,
  `CREATE INDEX IF NOT EXISTS invoices_business_status ON invoices(business_id, status, due_date)`,
  `CREATE TABLE IF NOT EXISTS invoice_items (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    quantity REAL NOT NULL,
    unit_price_cents INTEGER NOT NULL,
    position INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS invoice_items_invoice ON invoice_items(business_id, invoice_id, position)`,
  `CREATE TABLE IF NOT EXISTS payments (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    method TEXT NOT NULL,
    reference TEXT,
    paid_at TEXT NOT NULL,
    note TEXT,
    recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS payments_invoice ON payments(business_id, invoice_id, paid_at)`,
  `CREATE INDEX IF NOT EXISTS payments_business_date ON payments(business_id, paid_at)`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT,
    link TEXT,
    read_at INTEGER,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS notifications_user ON notifications(business_id, user_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS activity_logs (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
    action TEXT NOT NULL,
    entity_type TEXT NOT NULL,
    entity_id TEXT,
    summary TEXT NOT NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS activity_business ON activity_logs(business_id, created_at DESC)`,
  `CREATE TABLE IF NOT EXISTS business_settings (
    business_id TEXT PRIMARY KEY REFERENCES businesses(id) ON DELETE CASCADE,
    default_job_duration_minutes INTEGER NOT NULL DEFAULT 60,
    default_priority TEXT NOT NULL DEFAULT 'Medium',
    job_prefix TEXT NOT NULL DEFAULT 'JOB',
    estimate_prefix TEXT NOT NULL DEFAULT 'EST',
    invoice_prefix TEXT NOT NULL DEFAULT 'INV',
    next_job_number INTEGER NOT NULL DEFAULT 1,
    next_estimate_number INTEGER NOT NULL DEFAULT 1,
    next_invoice_number INTEGER NOT NULL DEFAULT 1,
    payment_terms_days INTEGER NOT NULL DEFAULT 14,
    tax_rate_percent REAL NOT NULL DEFAULT 0,
    tax_label TEXT NOT NULL DEFAULT 'Tax',
    payment_instructions TEXT,
    invoice_footer TEXT,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS auth_sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    business_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS auth_sessions_user ON auth_sessions(user_id)`,
  `CREATE TABLE IF NOT EXISTS password_reset_tokens (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    business_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS reset_tokens_user ON password_reset_tokens(user_id)`,
  `CREATE TABLE IF NOT EXISTS job_cost_items (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
    description TEXT NOT NULL,
    quantity REAL NOT NULL,
    unit_price_cents INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT 'custom',
    position INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX IF NOT EXISTS job_cost_items_job ON job_cost_items(business_id, job_id, position)`,
  `CREATE TABLE IF NOT EXISTS technician_earnings (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    technician_id TEXT NOT NULL REFERENCES technicians(id) ON DELETE CASCADE,
    job_id TEXT,
    invoice_id TEXT,
    method TEXT NOT NULL CHECK (method IN ('FIXED','PERCENT','CUSTOM')),
    gross_earning_cents INTEGER NOT NULL DEFAULT 0,
    adjustment_cents INTEGER NOT NULL DEFAULT 0,
    final_earning_cents INTEGER NOT NULL DEFAULT 0,
    paid_amount_cents INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Partially Paid','Paid')),
    earning_date TEXT NOT NULL,
    note TEXT,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    UNIQUE (business_id, job_id)
  )`,
  `CREATE INDEX IF NOT EXISTS earnings_business_tech ON technician_earnings(business_id, technician_id, earning_date)`,
  `CREATE TABLE IF NOT EXISTS technician_payouts (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    technician_id TEXT NOT NULL REFERENCES technicians(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    method TEXT NOT NULL CHECK (method IN ('Cash','UPI','Bank Transfer')),
    reference TEXT,
    payout_date TEXT NOT NULL,
    note TEXT,
    idempotency_key TEXT,
    recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    is_demo INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS payouts_business_tech ON technician_payouts(business_id, technician_id, payout_date)`,
  `CREATE TABLE IF NOT EXISTS technician_payout_items (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    payout_id TEXT NOT NULL REFERENCES technician_payouts(id) ON DELETE CASCADE,
    earning_id TEXT NOT NULL REFERENCES technician_earnings(id) ON DELETE CASCADE,
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0)
  )`,
  `CREATE INDEX IF NOT EXISTS payout_items_payout ON technician_payout_items(business_id, payout_id)`,
  `CREATE TABLE IF NOT EXISTS expenses (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('Materials','Fuel','Tools','Transport','Office','Other')),
    amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
    expense_date TEXT NOT NULL,
    payment_method TEXT NOT NULL,
    description TEXT,
    receipt_key TEXT,
    receipt_name TEXT,
    receipt_content_type TEXT,
    receipt_size INTEGER,
    is_demo INTEGER NOT NULL DEFAULT 0,
    recorded_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS expenses_business_date ON expenses(business_id, expense_date)`,
  `CREATE TABLE IF NOT EXISTS payment_links (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    invoice_id TEXT NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS payment_links_invoice ON payment_links(business_id, invoice_id)`,
  `CREATE TABLE IF NOT EXISTS webhook_events (
    id TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    event_id TEXT NOT NULL,
    business_id TEXT,
    created_at INTEGER NOT NULL,
    UNIQUE (provider, event_id)
  )`,
  `CREATE TABLE IF NOT EXISTS team_invitations (
    id TEXT PRIMARY KEY,
    business_id TEXT NOT NULL REFERENCES businesses(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    full_name TEXT,
    role TEXT NOT NULL CHECK (role IN ('MANAGER','TECHNICIAN')),
    inviter_user_id TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    message TEXT,
    status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Accepted','Expired','Revoked')),
    expires_at INTEGER NOT NULL,
    accepted_at INTEGER,
    accepted_user_id TEXT,
    resend_count INTEGER NOT NULL DEFAULT 0,
    last_sent_at INTEGER,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS team_invitations_business ON team_invitations(business_id, created_at DESC)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS team_invitations_active_unique ON team_invitations(business_id, email) WHERE status = 'Pending'`,
  `CREATE TABLE IF NOT EXISTS rate_limits (
    bucket TEXT PRIMARY KEY,
    count INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  )`,
]

// Columns added after the first release. Existing rows keep safe defaults.
const COLUMN_MIGRATIONS: [string, string, string][] = [
  ['technicians', 'earning_method', "TEXT NOT NULL DEFAULT 'FIXED'"],
  ['technicians', 'earning_fixed_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['technicians', 'earning_percent', 'REAL NOT NULL DEFAULT 0'],
  ['technicians', 'earning_custom_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['jobs', 'service_charge_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['jobs', 'labour_charge_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['jobs', 'parts_cost_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['jobs', 'additional_charge_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['jobs', 'discount_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['jobs', 'tax_rate_percent', 'REAL NOT NULL DEFAULT 0'],
  ['jobs', 'tax_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['jobs', 'total_price_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['estimates', 'service_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['estimates', 'labour_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['estimates', 'parts_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['estimates', 'additional_cents', 'INTEGER NOT NULL DEFAULT 0'],
  ['estimate_items', 'category', "TEXT NOT NULL DEFAULT 'custom'"],
  ['invoice_items', 'category', "TEXT NOT NULL DEFAULT 'custom'"],
  ['payments', 'idempotency_key', 'TEXT'],
  ['payments', 'gateway_ref', 'TEXT'],
]

const POST_MIGRATION_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS payments_gateway_unique ON payments(business_id, gateway_ref) WHERE gateway_ref IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_unique ON payments(business_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
  `CREATE UNIQUE INDEX IF NOT EXISTS payouts_idempotency_unique ON technician_payouts(business_id, idempotency_key) WHERE idempotency_key IS NOT NULL`,
]

async function migrateColumns(db: D1Database): Promise<void> {
  for (const [table, column, definition] of COLUMN_MIGRATIONS) {
    const info = await db.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>()
    if (info.results.some((c) => c.name === column)) continue
    try {
      await db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run()
    } catch (error) {
      const message = String(error)
      if (!message.includes('duplicate column')) throw error
    }
  }
  for (const sql of POST_MIGRATION_INDEXES) {
    await db.prepare(sql).run()
  }
}

const ready = new WeakMap<D1Database, Promise<void>>()

export function ensureSchema(db: D1Database): Promise<void> {
  let pending = ready.get(db)
  if (!pending) {
    pending = db
      .batch(SCHEMA.map((sql) => db.prepare(sql)))
      .then(() => migrateColumns(db))
      .catch((error) => {
        ready.delete(db)
        throw error
      })
    ready.set(db, pending)
  }
  return pending
}

export const requireDb: MiddlewareHandler<AppContext> = async (c, next) => {
  const db = c.env.DB
  if (!db) {
    throw new Error('No database is attached. Add D1 storage named DB.')
  }
  await ensureSchema(db)
  c.set('db', db)
  await next()
}

export const id = () => crypto.randomUUID()
export const now = () => Date.now()
export const DAY_MS = 86_400_000

export function todayInTz(timezone: string, at: number = now()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).formatToParts(new Date(at))
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
    return `${get('year')}-${get('month')}-${get('day')}`
  } catch {
    return new Date(at).toISOString().slice(0, 10)
  }
}

export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number)
  const dt = new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1))
  dt.setUTCDate(dt.getUTCDate() + days)
  return dt.toISOString().slice(0, 10)
}

export function dateOfTimestamp(at: number, timezone: string): string {
  return todayInTz(timezone, at)
}

export function numberOr<T>(value: unknown, fallback: T): number | T {
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}
