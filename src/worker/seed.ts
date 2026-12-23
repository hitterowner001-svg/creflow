import { addDays, id, now, todayInTz } from './db'
import { hashPassword } from './auth'
import type { InvoiceStatus } from '../shared/types'
import { computeTotals, formatNumber, type LineItemInput } from './lib'

export const DEMO_PASSWORD = 'DemoPass123!'

type SeedItem = LineItemInput

function totals(items: SeedItem[], discount = 0, taxRate = 0) {
  return computeTotals(items, discount, taxRate)
}

export async function seedDemoData(db: D1Database, businessId: string, timezone: string): Promise<void> {
  const t = now()
  const today = todayInTz(timezone, t)
  const code = businessId.replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase()
  const demoHash = await hashPassword(DEMO_PASSWORD)
  const statements: D1PreparedStatement[] = []

  /* users + technicians */
  const managerId = id()
  statements.push(
    db
      .prepare(`INSERT INTO users (id, business_id, name, email, password_hash, role, active, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'MANAGER', 1, 1, ?, ?)`)
      .bind(managerId, businessId, 'Jordan Lee', `demo.${code}.manager@crewflow.demo`, demoHash, t, t),
  )

  const techSpecs = [
    { name: 'Marcus Reed', role: 'Lead plumber', skills: ['Plumbing', 'Water heaters', 'Drain cleaning'], availability: 'Mon–Fri, 08:00–17:00', status: 'Active', phone: '+1 555 0101' },
    { name: 'Elena Vasquez', role: 'Electrician', skills: ['Electrical', 'Wiring', 'Lighting'], availability: 'Mon–Sat, 09:00–18:00', status: 'Active', phone: '+1 555 0102' },
    { name: 'Jamal Carter', role: 'HVAC technician', skills: ['AC repair', 'HVAC', 'Thermostats'], availability: 'Tue–Sat, 08:00–16:00', status: 'Active', phone: '+1 555 0103' },
    { name: 'Nina Okafor', role: 'Maintenance technician', skills: ['General maintenance', 'Carpentry'], availability: 'On leave until next month', status: 'Inactive', phone: '+1 555 0104' },
  ]
  const techIds: string[] = []
  const techUserIds: string[] = []
  techSpecs.forEach((spec, i) => {
    const techId = id()
    const userId = id()
    const email = `demo.${code}.tech${i + 1}@crewflow.demo`
    const active = spec.status === 'Active' ? 1 : 0
    techIds.push(techId)
    techUserIds.push(userId)
    statements.push(
      db
        .prepare(`INSERT INTO users (id, business_id, name, email, password_hash, role, active, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'TECHNICIAN', ?, 1, ?, ?)`)
        .bind(userId, businessId, spec.name, email, demoHash, active, t, t),
    )
    statements.push(
      db
        .prepare(`INSERT INTO technicians (id, business_id, user_id, full_name, email, phone, skills, availability, employment_status, is_demo, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`)
        .bind(techId, businessId, userId, spec.name, email, spec.phone, JSON.stringify(spec.skills), spec.availability, spec.status, t, t),
    )
    statements.push(db.prepare(`UPDATE users SET technician_id = ? WHERE id = ?`).bind(techId, userId))
  })

  /* customers */
  const customerSpecs = [
    { first: 'Maya', last: 'Patel', company: 'Patel Family Home', phone: '+1 555 0201', email: 'maya.patel@example.com', billing: '18 Maple Avenue, Springfield', service: '18 Maple Avenue, Springfield', notes: 'Prefers morning appointments. Code for side gate is in the job file.' },
    { first: 'Daniel', last: 'Brooks', company: 'Brooks Bakery', phone: '+1 555 0202', email: 'daniel@brooksbakery.example', billing: '42 Harbour Street, Springfield', service: '42 Harbour Street, Springfield', notes: 'Commercial kitchen. Call the shop phone before arriving.' },
    { first: 'Priya', last: 'Nair', company: 'Nair Residence', phone: '+1 555 0203', email: 'priya.nair@example.com', billing: '7 Cedar Lane, Springfield', service: '7 Cedar Lane, Springfield', notes: 'Dog on the property. Keep the front gate closed.' },
    { first: 'Ethan', last: 'Cole', company: null, phone: '+1 555 0204', email: 'ethan.cole@example.com', billing: '91 Willow Road, Springfield', service: '91 Willow Road, Springfield', notes: 'Rental property. Send invoices to the owner.' },
    { first: 'Sofia', last: 'Reyes', company: 'Reyes Café', phone: '+1 555 0205', email: 'sofia@reyescafe.example', billing: '5 Station Square, Springfield', service: '5 Station Square, Springfield', notes: 'Service entrance is at the back alley.' },
  ]
  const customerIds: string[] = []
  customerSpecs.forEach((c, i) => {
    const cid = id()
    customerIds.push(cid)
    statements.push(
      db
        .prepare(
          `INSERT INTO customers (id, business_id, first_name, last_name, company_name, phone, email, billing_address, service_address, notes, is_demo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .bind(cid, businessId, c.first, c.last, c.company, c.phone, c.email, c.billing, c.service, c.notes, t - (12 - i) * 86_400_000, t - (12 - i) * 86_400_000),
    )
  })

  /* jobs: 12 sample records that never overlap for the same technician */
  type JobSeed = {
    title: string
    customer: number
    tech: number | null
    day: number
    time: string
    duration: number
    priority: 'Low' | 'Medium' | 'High' | 'Urgent'
    status: 'New' | 'Scheduled' | 'In Progress' | 'Completed' | 'Cancelled'
    description: string
    internal?: string
  }
  const jobSpecs: JobSeed[] = [
    { title: 'Kitchen sink leak repair', customer: 0, tech: 0, day: 0, time: '09:00', duration: 90, priority: 'High', status: 'Scheduled', description: 'Slow leak under the kitchen sink. Customer has turned off the water supply.', internal: 'Bring a replacement trap kit.' },
    { title: 'Living room socket replacement', customer: 1, tech: 1, day: 0, time: '11:00', duration: 60, priority: 'Medium', status: 'In Progress', description: 'Two damaged wall sockets near the counter. Replace and test the circuit.', internal: 'Power to the left wall is isolated.' },
    { title: 'AC unit not cooling', customer: 2, tech: 2, day: 0, time: '13:30', duration: 120, priority: 'High', status: 'Scheduled', description: 'Upstairs unit runs but blows warm air. Check refrigerant and coils.' },
    { title: 'Bathroom tap replacement', customer: 3, tech: 0, day: 1, time: '10:00', duration: 60, priority: 'Medium', status: 'Scheduled', description: 'Replace the basin mixer tap. New tap is on site.' },
    { title: 'Fuse box inspection', customer: 4, tech: 1, day: 2, time: '14:00', duration: 90, priority: 'Medium', status: 'New', description: 'Annual safety inspection for the café fuse box and emergency lighting.' },
    { title: 'Water heater installation', customer: 0, tech: 0, day: 4, time: '09:30', duration: 120, priority: 'High', status: 'Scheduled', description: 'Remove the old tank and install the new 50-gallon unit in the utility room.' },
    { title: 'Thermostat calibration', customer: 1, tech: 2, day: -1, time: '15:00', duration: 60, priority: 'Low', status: 'Completed', description: 'Recalibrate the bakery thermostat and confirm the hold temperature.' },
    { title: 'Under-sink pipe replacement', customer: 0, tech: 0, day: -3, time: '09:00', duration: 90, priority: 'High', status: 'Completed', description: 'Replace corroded trap and waste pipe in the main bathroom.' },
    { title: 'Ceiling fan installation', customer: 2, tech: 1, day: -5, time: '11:00', duration: 120, priority: 'Medium', status: 'Completed', description: 'Install two ceiling fans in the upstairs bedrooms.' },
    { title: 'AC filter service', customer: 3, tech: 2, day: -7, time: '10:00', duration: 60, priority: 'Low', status: 'Completed', description: 'Routine filter cleaning and drain check for the split unit.' },
    { title: 'Outdoor light repair', customer: 4, tech: 1, day: -2, time: '13:00', duration: 60, priority: 'Low', status: 'Cancelled', description: 'Outdoor sign light flickers. Customer asked to reschedule.' },
    { title: 'Shower drain unclogging', customer: 3, tech: 0, day: 5, time: '08:30', duration: 90, priority: 'Medium', status: 'Scheduled', description: 'Slow-draining shower. Snaking may be needed.' },
  ]
  const jobIds: string[] = []
  jobSpecs.forEach((j, i) => {
    const jid = id()
    jobIds.push(jid)
    const date = addDays(today, j.day)
    const completedAt = j.status === 'Completed' ? t + j.day * 86_400_000 + 3 * 3_600_000 : null
    statements.push(
      db
        .prepare(
          `INSERT INTO jobs (id, business_id, job_number, title, customer_id, service_address, description, technician_id, scheduled_date, start_time, estimated_duration_minutes, priority, status, internal_notes, is_demo, created_by, completed_at, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`,
        )
        .bind(
          jid,
          businessId,
          formatNumber('JOB', i + 1),
          j.title,
          customerIds[j.customer],
          customerSpecs[j.customer].service,
          j.description,
          j.tech === null ? null : techIds[j.tech],
          date,
          j.time,
          j.duration,
          j.priority,
          j.status,
          j.internal ?? null,
          managerId,
          completedAt,
          t - (14 - Math.min(i, 10)) * 86_400_000,
          t - (14 - Math.min(i, 10)) * 86_400_000,
        ),
    )
  })

  /* job notes */
  const noteSpecs = [
    { job: 0, author: techUserIds[0], note: 'Called the customer. Water is off and the area is clear. Arriving at 9:00.', at: t - 4 * 3_600_000 },
    { job: 1, author: techUserIds[1], note: 'Started work. Old sockets removed, checking wiring before fitting the new plates.', at: t - 1 * 3_600_000 },
    { job: 7, author: techUserIds[0], note: 'Replaced trap and waste pipe. Leak test passed. Customer signed off.', at: t - 3 * 86_400_000 + 4 * 3_600_000 },
  ]
  noteSpecs.forEach((n) => {
    statements.push(
      db
        .prepare(`INSERT INTO job_notes (id, business_id, job_id, author_id, note, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
        .bind(id(), businessId, jobIds[n.job], n.author, n.note, n.at),
    )
  })

  /* estimates: 5 */
  type FinSeed = {
    customer: number
    job: number | null
    issueOffset: number
    expiryOffset: number
    status: 'Draft' | 'Sent' | 'Approved' | 'Declined' | 'Expired' | InvoiceStatus
    taxRate: number
    discount: number
    notes: string
    items: SeedItem[]
  }
  const estimateSpecs: FinSeed[] = [
    {
      customer: 0, job: null, issueOffset: 0, expiryOffset: 14, status: 'Draft', taxRate: 8, discount: 0,
      notes: 'Valid for 14 days. Installation includes standard fittings.',
      items: [{ description: 'Water heater replacement (labour)', quantity: 1, unitPriceCents: 42000 }, { description: 'Expansion tank', quantity: 1, unitPriceCents: 8500 }],
    },
    {
      customer: 4, job: 4, issueOffset: 0, expiryOffset: 14, status: 'Sent', taxRate: 8, discount: 2500,
      notes: 'Annual safety inspection package. Parts are quoted separately if faults are found.',
      items: [{ description: 'Fuse box safety inspection', quantity: 1, unitPriceCents: 18500 }, { description: 'Emergency light test', quantity: 4, unitPriceCents: 3500 }],
    },
    {
      customer: 2, job: 5, issueOffset: -2, expiryOffset: 12, status: 'Approved', taxRate: 8, discount: 0,
      notes: 'Approved by customer by phone. Installation scheduled for next week.',
      items: [{ description: '50-gallon water heater', quantity: 1, unitPriceCents: 68000 }, { description: 'Installation and disposal', quantity: 1, unitPriceCents: 32000 }],
    },
    {
      customer: 3, job: null, issueOffset: -6, expiryOffset: 4, status: 'Declined', taxRate: 8, discount: 0,
      notes: 'Customer chose to postpone the panel upgrade.',
      items: [{ description: 'Electrical panel upgrade', quantity: 1, unitPriceCents: 145000 }, { description: 'Permit filing', quantity: 1, unitPriceCents: 12000 }],
    },
    {
      customer: 1, job: null, issueOffset: -30, expiryOffset: -16, status: 'Expired', taxRate: 8, discount: 0,
      notes: 'Kitchen ventilation maintenance plan.',
      items: [{ description: 'Kitchen exhaust deep clean', quantity: 1, unitPriceCents: 39000 }, { description: 'Filter replacement', quantity: 3, unitPriceCents: 4500 }],
    },
  ]
  const estimateIds: string[] = []
  estimateSpecs.forEach((e, i) => {
    const eid = id()
    estimateIds.push(eid)
    const tot = totals(e.items, e.discount, e.taxRate)
    const createdAt = t - 2 * 86_400_000 - i * 1000
    statements.push(
      db
        .prepare(
          `INSERT INTO estimates (id, business_id, estimate_number, customer_id, job_id, status, issue_date, expiration_date, tax_rate_percent, discount_cents, notes, subtotal_cents, tax_cents, total_cents, is_demo, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)`,
        )
        .bind(
          eid,
          businessId,
          formatNumber('EST', i + 1),
          customerIds[e.customer],
          e.job === null ? null : jobIds[e.job],
          e.status,
          addDays(today, e.issueOffset),
          addDays(today, e.expiryOffset),
          e.taxRate,
          tot.discountCents,
          e.notes,
          tot.subtotalCents,
          tot.taxCents,
          tot.totalCents,
          managerId,
          createdAt,
          createdAt,
        ),
    )
    e.items.forEach((item, pos) => {
      statements.push(
        db
          .prepare(`INSERT INTO estimate_items (id, business_id, estimate_id, description, quantity, unit_price_cents, position) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(id(), businessId, eid, item.description, item.quantity, item.unitPriceCents, pos),
      )
    })
  })

  /* invoices: 5 with Draft, Sent, Partially Paid, Paid, Overdue */
  type InvoiceSeed = Omit<FinSeed, 'status' | 'expiryOffset'> & { dueOffset: number; status: InvoiceStatus }
  const invoiceSpecs: InvoiceSeed[] = [
    {
      customer: 0, job: 6, issueOffset: 0, dueOffset: 14, status: 'Draft', taxRate: 8, discount: 0,
      notes: 'Recalibration visit.',
      items: [{ description: 'Thermostat calibration labour', quantity: 1, unitPriceCents: 9500 }, { description: 'Replacement sensor', quantity: 1, unitPriceCents: 3200 }],
    },
    {
      customer: 1, job: 1, issueOffset: 0, dueOffset: 14, status: 'Sent', taxRate: 8, discount: 0,
      notes: 'Payment due within 14 days. Bank transfer preferred.',
      items: [{ description: 'Socket replacement labour', quantity: 1, unitPriceCents: 14000 }, { description: 'Double wall socket', quantity: 2, unitPriceCents: 3200 }],
    },
    {
      customer: 2, job: 8, issueOffset: -5, dueOffset: 9, status: 'Partially Paid', taxRate: 8, discount: 5000,
      notes: 'Deposit of 200.00 received. Remaining balance due on completion.',
      items: [{ description: 'Ceiling fan installation labour', quantity: 1, unitPriceCents: 28000 }, { description: 'Ceiling fan (customer supplied mount kit)', quantity: 2, unitPriceCents: 9500 }],
    },
    {
      customer: 3, job: 9, issueOffset: -12, dueOffset: 2, status: 'Paid', taxRate: 8, discount: 0,
      notes: 'Paid in two instalments.',
      items: [{ description: 'AC filter service', quantity: 1, unitPriceCents: 12500 }, { description: 'Drain line flush', quantity: 1, unitPriceCents: 6500 }],
    },
    {
      customer: 4, job: 4, issueOffset: -25, dueOffset: -11, status: 'Overdue', taxRate: 8, discount: 0,
      notes: 'Second reminder sent.',
      items: [{ description: 'Emergency lighting repair', quantity: 1, unitPriceCents: 17500 }, { description: 'Replacement LED emergency unit', quantity: 1, unitPriceCents: 11800 }],
    },
  ]
  const invoiceIds: string[] = []
  const invoiceTotals: number[] = []
  invoiceSpecs.forEach((inv, i) => {
    const iid = id()
    invoiceIds.push(iid)
    const tot = totals(inv.items, inv.discount, inv.taxRate)
    invoiceTotals.push(tot.totalCents)
    const createdAt = t - 3 * 86_400_000 - i * 1000
    statements.push(
      db
        .prepare(
          `INSERT INTO invoices (id, business_id, invoice_number, customer_id, job_id, status, issue_date, due_date, tax_rate_percent, discount_cents, notes, subtotal_cents, tax_cents, total_cents, paid_amount_cents, is_demo, created_by, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 1, ?, ?, ?)`,
        )
        .bind(
          iid,
          businessId,
          formatNumber('INV', i + 1),
          customerIds[inv.customer],
          inv.job === null ? null : jobIds[inv.job],
          inv.status,
          addDays(today, inv.issueOffset),
          addDays(today, inv.dueOffset),
          inv.taxRate,
          tot.discountCents,
          inv.notes,
          tot.subtotalCents,
          tot.taxCents,
          tot.totalCents,
          managerId,
          createdAt,
          createdAt,
        ),
    )
    inv.items.forEach((item, pos) => {
      statements.push(
        db
          .prepare(`INSERT INTO invoice_items (id, business_id, invoice_id, description, quantity, unit_price_cents, position) VALUES (?, ?, ?, ?, ?, ?, ?)`)
          .bind(id(), businessId, iid, item.description, item.quantity, item.unitPriceCents, pos),
      )
    })
  })

  /* sample payments + matching paid amounts */
  const partial = 20000
  const paidTotal = invoiceTotals[3]
  const firstInstalment = 15000
  const secondInstalment = paidTotal - firstInstalment
  const paymentSpecs = [
    { invoice: 2, amount: partial, method: 'Cash', reference: null, paidOffset: -2, note: 'Deposit received on site.' },
    { invoice: 3, amount: firstInstalment, method: 'Bank Transfer', reference: 'TRX-4821', paidOffset: -10, note: 'First instalment.' },
    { invoice: 3, amount: secondInstalment, method: 'Bank Transfer', reference: 'TRX-4930', paidOffset: -8, note: 'Balance paid in full.' },
  ]
  paymentSpecs.forEach((p, i) => {
    statements.push(
      db
        .prepare(`INSERT INTO payments (id, business_id, invoice_id, amount_cents, method, reference, paid_at, note, recorded_by, is_demo, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)`)
        .bind(id(), businessId, invoiceIds[p.invoice], p.amount, p.method, p.reference, addDays(today, p.paidOffset), p.note, managerId, t - (11 - i) * 86_400_000),
    )
  })
  statements.push(db.prepare(`UPDATE invoices SET paid_amount_cents = ? WHERE id = ?`).bind(partial, invoiceIds[2]))
  statements.push(db.prepare(`UPDATE invoices SET paid_amount_cents = ? WHERE id = ?`).bind(paidTotal, invoiceIds[3]))

  /* activity history and notifications, all marked as sample data */
  const activities: [string, string, string, string, string, number][] = [
    ['job_created', 'job', jobIds[0], 'Sample job JOB-0001 was created and assigned to Marcus Reed.', 'Marcus Reed', t - 2 * 86_400_000],
    ['job_status', 'job', jobIds[1], 'Sample job JOB-0002 moved to In Progress.', 'Elena Vasquez', t - 1 * 3_600_000],
    ['payment_recorded', 'payment', invoiceIds[2], 'Sample payment of 200.00 was recorded for INV-0003.', 'Jordan Lee', t - 2 * 86_400_000 + 3_600_000],
    ['estimate_approved', 'estimate', estimateIds[2], 'Sample estimate EST-0003 was approved by the customer.', 'Jordan Lee', t - 86_400_000],
    ['job_completed', 'job', jobIds[6], 'Sample job JOB-0007 was completed.', 'Jamal Carter', t - 86_400_000 + 2 * 3_600_000],
  ]
  for (const [action, entityType, entityId, summary, userName, at] of activities) {
    statements.push(
      db
        .prepare(
          `INSERT INTO activity_logs (id, business_id, user_id, action, entity_type, entity_id, summary, is_demo, created_at)
           VALUES (?, ?, (SELECT id FROM users WHERE business_id = ? AND name = ? LIMIT 1), ?, ?, ?, ?, 1, ?)`,
        )
        .bind(id(), businessId, businessId, userName, action, entityType, entityId, summary, at),
    )
  }
  statements.push(
    db
      .prepare(`INSERT INTO notifications (id, business_id, user_id, type, title, body, link, is_demo, created_at) VALUES (?, ?, ?, 'demo', 'Sample workspace loaded', 'This workspace includes clearly marked sample records to help you try every feature.', '/app/settings', 1, ?)`)
      .bind(id(), businessId, managerId, t),
  )
  techUserIds.slice(0, 3).forEach((userId, i) => {
    const jobIdx = [0, 1, 2][i]
    statements.push(
      db
        .prepare(`INSERT INTO notifications (id, business_id, user_id, type, title, body, link, is_demo, created_at) VALUES (?, ?, ?, 'job_assigned', 'New sample job assigned', ?, ?, 1, ?)`)
        .bind(id(), businessId, userId, `${jobSpecs[jobIdx].title} is on your schedule today.`, `/app/jobs/${jobIds[jobIdx]}`, t - 2 * 3_600_000),
    )
  })

  for (let i = 0; i < statements.length; i += 40) {
    await db.batch(statements.slice(i, i + 40))
  }
  await db
    .prepare(
      `UPDATE business_settings SET next_job_number = 13, next_estimate_number = 6, next_invoice_number = 6, updated_at = ? WHERE business_id = ?`,
    )
    .bind(t, businessId)
    .run()
}

export async function clearDemoData(db: D1Database, bucket: R2Bucket | undefined, businessId: string): Promise<void> {
  if (bucket) {
    const keys = await db.prepare(`SELECT file_key FROM job_attachments WHERE business_id = ? AND job_id IN (SELECT id FROM jobs WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId).all<{ file_key: string }>()
    if (keys.results.length) await bucket.delete(keys.results.map((k) => k.file_key))
  }
  await db.batch([
    db.prepare(`DELETE FROM payment_links WHERE business_id = ? AND invoice_id IN (SELECT id FROM invoices WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId),
    db.prepare(`DELETE FROM technician_payout_items WHERE business_id = ? AND payout_id IN (SELECT id FROM technician_payouts WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId),
    db.prepare(`DELETE FROM technician_payout_items WHERE business_id = ? AND earning_id IN (SELECT id FROM technician_earnings WHERE business_id = ? AND (is_demo = 1 OR job_id IN (SELECT id FROM jobs WHERE business_id = ? AND is_demo = 1)))`).bind(businessId, businessId, businessId),
    db.prepare(`DELETE FROM technician_payouts WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM technician_earnings WHERE business_id = ? AND (is_demo = 1 OR job_id IN (SELECT id FROM jobs WHERE business_id = ? AND is_demo = 1))`).bind(businessId, businessId),
    db.prepare(`DELETE FROM expenses WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM job_cost_items WHERE business_id = ? AND job_id IN (SELECT id FROM jobs WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId),
    db.prepare(`DELETE FROM payments WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM invoice_items WHERE business_id = ? AND invoice_id IN (SELECT id FROM invoices WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId),
    db.prepare(`DELETE FROM invoices WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM estimate_items WHERE business_id = ? AND estimate_id IN (SELECT id FROM estimates WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId),
    db.prepare(`DELETE FROM estimates WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM job_attachments WHERE business_id = ? AND job_id IN (SELECT id FROM jobs WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId),
    db.prepare(`DELETE FROM job_notes WHERE business_id = ? AND job_id IN (SELECT id FROM jobs WHERE business_id = ? AND is_demo = 1)`).bind(businessId, businessId),
    db.prepare(`DELETE FROM jobs WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM notifications WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM activity_logs WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM technicians WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM users WHERE business_id = ? AND is_demo = 1`).bind(businessId),
    db.prepare(`DELETE FROM customers WHERE business_id = ? AND is_demo = 1`).bind(businessId),
  ])
}
