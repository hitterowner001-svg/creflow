// CrewFlow API smoke test. Run against a local dev server only:
//   node scripts/smoke.mjs
// It creates temporary workspaces in local D1, so do not point it at production data.
import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { resolve } from 'node:path'

const BASE = 'http://127.0.0.1:5173'
const stamp = Date.now()
const results = []
let failed = 0

function ok(name, cond, detail = '') {
  if (cond) {
    results.push(`PASS  ${name}`)
  } else {
    failed++
    results.push(`FAIL  ${name}${detail ? ` — ${detail}` : ''}`)
  }
}

function eq(name, actual, expected) {
  ok(name, actual === expected, `expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

function monthRange(dateStr) {
  const [y, m] = dateStr.split('-').map(Number)
  const first = `${y}-${String(m).padStart(2, '0')}-01`
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate()
  const last = `${y}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`
  return { from: first, to: last }
}

class Client {
  constructor(label) {
    this.label = label
    this.cookie = ''
    this.log = []
  }
  async req(method, path, body, opts = {}) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const headers = { Origin: opts.origin ?? BASE, Connection: 'close' }
      if (this.cookie && !opts.noCookie) headers.Cookie = this.cookie
      let payload
      if (body !== undefined) {
        if (body instanceof FormData) payload = body
        else {
          headers['Content-Type'] = 'application/json'
          payload = JSON.stringify(body)
        }
      }
      const res = await fetch(BASE + path, { method, headers, body: payload })
      const setCookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [res.headers.get('set-cookie')].filter(Boolean)
      for (const sc of setCookies) {
        const m = sc.match(/crewflow_session=([^;]*)/)
        if (m) this.cookie = m[1] ? `crewflow_session=${m[1]}` : ''
      }
      let data = null
      const textBody = await res.text()
      if (res.status === 500 && textBody.includes('ErrorOverlay')) {
        await new Promise((r) => setTimeout(r, 250 * (attempt + 1)))
        continue
      }
      try { data = textBody ? JSON.parse(textBody) : null } catch { data = textBody }
      this.log.push(`${method} ${path} -> ${res.status}${attempt ? ` (after ${attempt} relay retry)` : ''}`)
      return { status: res.status, data, headers: res.headers }
    }
    throw new Error(`Dev relay failed repeatedly for ${method} ${path}`)
  }
  get(p, opts) { return this.req('GET', p, undefined, opts) }
  post(p, b, opts) { return this.req('POST', p, b ?? {}, opts) }
  patch(p, b, opts) { return this.req('PATCH', p, b ?? {}, opts) }
  put(p, b, opts) { return this.req('PUT', p, b, opts) }
  del(p, opts) { return this.req('DELETE', p, undefined, opts) }
}

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9ZQmcAAAAASUVORK5CYII=', 'base64')

async function main() {
  // ---- health & unauthenticated protection ----
  const health = await fetch(BASE + '/api/health').then((r) => r.json())
  eq('health endpoint', health.app, 'CrewFlow')

  const anon = new Client('anon')
  eq('protected /api/jobs needs auth', (await anon.get('/api/jobs')).status, 401)
  eq('protected /api/auth/me needs auth', (await anon.get('/api/auth/me')).status, 401)
  eq('cross-origin mutation refused', (await anon.post('/api/auth/login', { email: 'x@y.com', password: 'whatever' }, { origin: 'https://evil.example' })).status, 403)

  // ---- signup validation + workspace creation ----
  const ownerA = new Client('ownerA')
  const badSignup = await ownerA.post('/api/auth/signup', { businessName: 'A', ownerName: '', email: 'bad', password: 'short' })
  eq('signup validation rejects bad input', badSignup.status, 422)
  ok('signup validation returns field errors', Boolean(badSignup.data?.fields?.email && badSignup.data?.fields?.password))

  const emailA = `owner.a.${stamp}@example.com`
  const signupA = await ownerA.post('/api/auth/signup', {
    businessName: 'Alder Plumbing', ownerName: 'Alice Alder', email: emailA, password: 'StrongPass123!',
    businessType: 'Plumbing', country: 'United States', currency: 'USD', timezone: 'America/New_York',
  })
  eq('owner signup succeeds', signupA.status, 201)
  const meA = (await ownerA.get('/api/auth/me')).data
  eq('signed-in owner role', meA?.user?.role, 'OWNER')
  eq('signup collected business type', meA?.business?.businessType, 'Plumbing')
  eq('signup collected country', meA?.business?.country, 'United States')
  eq('signup collected timezone', meA?.business?.timezone, 'America/New_York')
  ok('demo data seeded on signup', meA.demo.hasDemo === true)
  ok('demo login accounts listed', Array.isArray(meA.demo.accounts) && meA.demo.accounts.length === 4, `got ${meA.demo.accounts?.length}`)
  eq('today computed in business timezone', typeof meA.today, 'string')
  const today = meA.today
  const bidA = meA.business.id

  // ---- demo counts ----
  const listCustomers = (await ownerA.get('/api/customers?pageSize=50')).data
  eq('demo customers count', listCustomers.total, 5)
  const listTechs = (await ownerA.get('/api/technicians')).data
  eq('demo technicians count', listTechs.items.length, 4)
  ok('one demo technician is inactive', listTechs.items.filter((t) => t.employmentStatus === 'Inactive').length === 1)
  const listJobs0 = (await ownerA.get('/api/jobs?pageSize=50')).data
  eq('demo jobs count', listJobs0.total, 12)
  const listEst0 = (await ownerA.get('/api/estimates?pageSize=50')).data
  eq('demo estimates count', listEst0.total, 5)
  const listInv0 = (await ownerA.get('/api/invoices?pageSize=50')).data
  eq('demo invoices count', listInv0.total, 5)
  const demoOne = listJobs0.items.find((j) => j.isDemo)
  ok('demo jobs are marked isDemo', Boolean(demoOne?.isDemo))
  const demoInvoice = listInv0.items.find((i) => i.isDemo && i.outstandingCents > 0 && !['Draft', 'Cancelled', 'Paid'].includes(i.status))

  const dash0 = (await ownerA.get('/api/dashboard')).data
  eq('dashboard total jobs counts DB', dash0.metrics.totalJobs, 12)
  eq('dashboard active jobs counts DB', dash0.metrics.activeJobs, 7)
  eq('dashboard completed jobs counts DB', dash0.metrics.completedJobs, 4)
  ok('dashboard has today schedule', Array.isArray(dash0.todaySchedule))
  ok('dashboard has status overview', dash0.statusOverview.reduce((s, r) => s + r.count, 0) === 12)
  ok('dashboard has technician workload', dash0.technicianWorkload.length === 4)
  ok('dashboard has recent activity', dash0.recentActivity.length > 0)
  const pendingBaseline = dash0.metrics.pendingPaymentsCents

  // ---- demo technician account can sign in and only sees assigned jobs ----
  const demoTechAccount = meA.demo.accounts.find((a) => a.role === 'Technician')
  ok('demo tech account present', Boolean(demoTechAccount))
  const demoTech = new Client('demoTech')
  eq('demo technician login works', (await demoTech.post('/api/auth/login', { email: demoTechAccount.email, password: demoTechAccount.password })).status, 200)
  const demoMe = (await demoTech.get('/api/auth/me')).data
  eq('demo technician role', demoMe.user.role, 'TECHNICIAN')
  eq('technician settings are null', demoMe.settings, null)
  const demoJobs = (await demoTech.get('/api/jobs?pageSize=50')).data
  ok('technician jobs list only assigned jobs', demoJobs.items.every((j) => j.technicianId === demoMe.user.technicianId), 'unexpected job assigned to someone else')
  eq('technician cannot list customers', (await demoTech.get('/api/customers')).status, 403)
  eq('technician cannot list technicians', (await demoTech.get('/api/technicians')).status, 403)
  eq('technician cannot list estimates', (await demoTech.get('/api/estimates')).status, 403)
  eq('technician cannot list invoices', (await demoTech.get('/api/invoices')).status, 403)
  eq('technician cannot view reports', (await demoTech.get('/api/reports?from=2026-01-01&to=2026-01-31')).status, 403)
  eq('technician cannot create jobs', (await demoTech.post('/api/jobs', { title: 'Nope' })).status, 403)
  eq('technician cannot create customers', (await demoTech.post('/api/customers', { firstName: 'No', lastName: 'Way' })).status, 403)
  eq('technician cannot change settings', (await demoTech.patch('/api/settings/business', { name: 'Hacked' })).status, 403)
  if (demoJobs.items.length > 0) {
    const own = demoJobs.items[0]
    const detailRes = await demoTech.get(`/api/jobs/${own.id}`)
    if (detailRes.status !== 200) console.log('DEBUG detail', own.id, detailRes.status, JSON.stringify(detailRes.data))
    const detail = detailRes.data
    eq('technician job detail loads', detailRes.status, 200)
    eq('technician job detail hides internal notes', detail?.job ? detail.job.internalNotes : '__missing__', null)
    ok('technician job detail hides financial records', detail?.estimates?.length === 0 && detail?.invoices?.length === 0)
    eq('technician cannot edit job fields', (await demoTech.patch(`/api/jobs/${own.id}`, { title: 'Changed by tech' })).status, 403)
  }

  // ---- Workflow C prep: real technician ----
  const techEmail = `tech.real.${stamp}@example.com`
  const createTech = await ownerA.post('/api/technicians', {
    fullName: 'Tom Rivers', email: techEmail, phone: '555-0111', skills: ['Plumbing', 'Drainage'],
    availability: 'Mon–Fri 8:00–17:00', employmentStatus: 'Active', password: 'TechPass123!',
  })
  eq('create technician', createTech.status, 201)
  const techId = createTech.data.id
  ok('new technician id returned', Boolean(techId))
  eq('duplicate technician email rejected', (await ownerA.post('/api/technicians', { fullName: 'Dup', email: techEmail, password: 'TechPass123!' })).status, 409)
  const techsAfter = (await ownerA.get('/api/technicians')).data.items
  ok('new technician listed with real (non-demo) flag', techsAfter.some((t) => t.id === techId && t.isDemo === false))

  // ---- Workflow A: customer -> job -> assign -> tech sees -> status -> owner sees ----
  const createCust = await ownerA.post('/api/customers', {
    firstName: 'Rosa', lastName: 'Martinez', companyName: 'Rosa Bakery', phone: '555-0100', email: 'rosa@example.com',
    billingAddress: '10 Main St, Springfield', serviceAddress: '12 Main St, Springfield', notes: 'Ring the back bell.',
  })
  eq('create customer', createCust.status, 201)
  const custId = createCust.data.customer.id
  const custSearch = (await ownerA.get('/api/customers?search=Rosa')).data
  ok('customer search finds created record', custSearch.items.some((c) => c.id === custId))
  eq('customer search filters out others', (await ownerA.get('/api/customers?search=zzzznotfound')).data.total, 0)

  const jobPayload = {
    title: 'Kitchen sink leak repair', customerId: custId, serviceAddress: '12 Main St, Springfield',
    description: 'Leak under the double sink.', technicianId: techId, scheduledDate: today, startTime: '09:00',
    estimatedDurationMinutes: 60, priority: 'High', status: 'Scheduled', internalNotes: 'Customer has a dog.',
  }
  const createJob = await ownerA.post('/api/jobs', jobPayload)
  eq('create job', createJob.status, 201)
  const jobId = createJob.data.job.id
  ok('job gets a job number', typeof createJob.data.job.jobNumber === 'string' && createJob.data.job.jobNumber.length > 0)
  eq('job stored with assigned technician', createJob.data.job.technicianId, techId)
  eq('job is not marked demo', createJob.data.job.isDemo, false)
  eq('job number follows demo counter (JOB-0013)', createJob.data.job.jobNumber, 'JOB-0013')

  const tech = new Client('tech')
  eq('real technician can log in', (await tech.post('/api/auth/login', { email: techEmail, password: 'TechPass123!' })).status, 200)
  const techList = (await tech.get('/api/jobs?pageSize=50')).data
  eq('technician sees only their assigned real job', techList.total, 1)
  eq('assigned job appears for technician', techList.items[0]?.id, jobId)
  eq('technician cannot open another demo job', (await tech.get(`/api/jobs/${demoOne.id}`)).status, 404)
  const techJob = (await tech.get(`/api/jobs/${jobId}`)).data
  eq('technician sees customer service address', techJob.job.serviceAddress, '12 Main St, Springfield')
  eq('technician detail hides internal notes', techJob.job.internalNotes, null)
  ok('technician detail hides estimates and invoices', techJob.estimates.length === 0 && techJob.invoices.length === 0)

  const noteRes = await tech.post(`/api/jobs/${jobId}/notes`, { note: 'Found a split gasket under the sink.' })
  eq('technician adds job note', noteRes.status, 201)
  eq('empty note rejected', (await tech.post(`/api/jobs/${jobId}/notes`, { note: '   ' })).status, 422)
  eq('technician updates status to In Progress', (await tech.patch(`/api/jobs/${jobId}`, { status: 'In Progress' })).status, 200)
  eq('technician cannot change title via status call', (await tech.patch(`/api/jobs/${jobId}`, { status: 'In Progress', title: 'Hacked' })).status, 403)
  const ownerSees = (await ownerA.get(`/api/jobs/${jobId}`)).data
  eq('owner sees technician status update', ownerSees.job.status, 'In Progress')
  ok('owner sees technician note', ownerSees.notes.some((n) => n.note.includes('split gasket') && n.authorName === 'Tom Rivers'))
  ok('job activity history includes status change', ownerSees.activity.some((a) => a.summary.includes('In Progress')))
  const notifs = (await ownerA.get('/api/notifications')).data
  const notifItems = notifs.items ?? notifs.notifications ?? notifs
  ok('owner notifications include technician update', Array.isArray(notifItems) && notifItems.some((n) => String(n.title ?? '').includes('In Progress') || String(n.body ?? '').includes('Tom Rivers')))

  // ---- Workflow C: technician with multiple jobs, calendar, conflict warnings ----
  const conflictJob = await ownerA.post('/api/jobs', { ...jobPayload, title: 'Overlapping bathroom job', startTime: '09:30', estimatedDurationMinutes: 60 })
  eq('overlapping job rejected with 409', conflictJob.status, 409)
  eq('conflict error code', conflictJob.data.code, 'schedule_conflict')
  ok('conflict lists clashing job', Array.isArray(conflictJob.data.conflicts) && conflictJob.data.conflicts.length === 1 && conflictJob.data.conflicts[0].jobNumber === 'JOB-0013')

  const forced = await ownerA.post('/api/jobs', { ...jobPayload, title: 'Overlapping bathroom job', startTime: '09:30', estimatedDurationMinutes: 60, overrideConflict: true })
  eq('save anyway with overrideConflict succeeds', forced.status, 201)
  const job2Id = forced.data.job.id
  const nonOverlap = await ownerA.post('/api/jobs', { ...jobPayload, title: 'Afternoon water heater check', startTime: '11:00', estimatedDurationMinutes: 60, priority: 'Medium' })
  eq('non-overlapping job for same technician succeeds', nonOverlap.status, 201)
  const job3Id = nonOverlap.data.job.id

  const todayRes = await ownerA.post('/api/jobs', { ...jobPayload, title: 'Unassigned urgent call', technicianId: '', startTime: '14:00', priority: 'Urgent', status: 'New' })
  eq('unassigned job can be created', todayRes.status, 201)
  const job4Id = todayRes.data.job.id

  const cal = (await ownerA.get(`/api/jobs/calendar?start=${addDays(today, -7)}&end=${addDays(today, 7)}&technicianId=${techId}`)).data
  eq('calendar shows all technician jobs', cal.items.length, 3)
  ok('calendar entries include time, customer, technician and status', cal.items.every((j) => j.startTime && j.customerName && j.technicianName && j.status))
  const calToday = (await ownerA.get(`/api/jobs/calendar?start=${today}&end=${today}&status=Scheduled`)).data
  ok('calendar status filter works', calToday.items.length >= 2 && calToday.items.every((j) => j.status === 'Scheduled'))

  // Reschedule job3 into job2 -> conflict warning
  const badMove = await ownerA.patch(`/api/jobs/${job3Id}`, { scheduledDate: today, startTime: '09:45', estimatedDurationMinutes: 60 })
  eq('reschedule into overlap is rejected', badMove.status, 409)
  eq('reschedule conflict code', badMove.data.code, 'schedule_conflict')
  const goodMove = await ownerA.patch(`/api/jobs/${job3Id}`, { scheduledDate: addDays(today, 1), startTime: '11:00', estimatedDurationMinutes: 90 })
  eq('reschedule to free slot succeeds', goodMove.status, 200)
  eq('rescheduled date saved', goodMove.data.job.scheduledDate, addDays(today, 1))
  eq('job view shows updated schedule', (await tech.get(`/api/jobs/${job3Id}`)).data.job.scheduledDate, addDays(today, 1))

  // Complete the first job from technician side; owner dashboard reflects it
  eq('technician marks job Completed', (await tech.patch(`/api/jobs/${jobId}`, { status: 'Completed' })).status, 200)
  const dashA1 = (await ownerA.get('/api/dashboard')).data
  eq('owner dashboard completed count increased', dashA1.metrics.completedJobs, 5)
  eq('owner dashboard total jobs increased', dashA1.metrics.totalJobs, 16)

  // Deactivate technician -> cannot be newly assigned; reactivate
  eq('manager can deactivate technician', (await ownerA.patch(`/api/technicians/${techId}`, { employmentStatus: 'Inactive' })).status, 200)
  const assignInactive = await ownerA.post('/api/jobs', { ...jobPayload, title: 'Assign to inactive tech', startTime: '15:00' })
  eq('inactive technician cannot receive new assignment', assignInactive.status, 422)
  ok('inactive assignment error names field', Boolean(assignInactive.data?.fields?.technicianId))
  eq('deactivated technician session signed out', (await tech.get('/api/auth/me')).status, 401)
  eq('deactivated technician cannot log in', (await tech.post('/api/auth/login', { email: techEmail, password: 'TechPass123!' })).status, 403)
  eq('owner reactivates technician', (await ownerA.patch(`/api/technicians/${techId}`, { employmentStatus: 'Active' })).status, 200)
  eq('reactivated technician can log in again', (await tech.post('/api/auth/login', { email: techEmail, password: 'TechPass123!' })).status, 200)
  eq('owner resets technician password', (await ownerA.patch(`/api/technicians/${techId}`, { password: 'TechNewPass123!' })).status, 200)
  eq('old technician session revoked after password reset', (await tech.get('/api/auth/me')).status, 401)
  eq('technician logs in with new password', (await tech.post('/api/auth/login', { email: techEmail, password: 'TechNewPass123!' })).status, 200)
  const techDetail = (await ownerA.get(`/api/technicians/${techId}`)).data
  ok('technician profile has upcoming, completed and job history', techDetail.upcoming.length === 2 && techDetail.completed.length === 1 && techDetail.jobs.length === 3)

  // ---- photo upload (R2 binding) ----
  const meCap = (await ownerA.get('/api/auth/me')).data.capabilities
  if (meCap.files) {
    const fd = new FormData()
    fd.append('file', new Blob([png], { type: 'image/png' }), 'sink.png')
    const up = await tech.post(`/api/jobs/${jobId}/attachments`, fd)
    eq('technician uploads job photo', up.status, 201)
    const attId = up.data?.attachment?.id
    if (attId) {
      const fetchPhoto = await fetch(`${BASE}/api/jobs/${jobId}/attachments/${attId}`, { headers: { Cookie: tech.cookie } })
      eq('job photo can be fetched', fetchPhoto.status, 200)
      const afterPhoto = (await ownerA.get(`/api/jobs/${jobId}`)).data
      ok('owner sees uploaded job photo', afterPhoto.attachments.length === 1)
      eq('technician deletes job photo', (await tech.del(`/api/jobs/${jobId}/attachments/${attId}`)).status, 200)
    }
    const logoFd = new FormData()
    logoFd.append('file', new Blob([png], { type: 'image/png' }), 'logo.png')
    eq('owner uploads business logo', (await ownerA.put('/api/settings/logo', logoFd)).status, 200)
    const logoFetch = await fetch(`${BASE}/api/settings/logo`, { headers: { Cookie: ownerA.cookie } })
    eq('business logo can be fetched', logoFetch.status, 200)
    const settingsAfterLogo = (await ownerA.get('/api/settings')).data
    ok('business reports hasLogo', settingsAfterLogo.business.hasLogo === true)
  } else {
    results.push('SKIP  photo/logo upload — FILES binding not attached')
  }

  // ---- Workflow B: estimate -> approve -> convert -> payment -> dashboard balance ----
  // ---- Sample (Demo) invoices cannot take payments ----
  ok('a sample invoice with a balance is available', Boolean(demoInvoice))
  if (demoInvoice) {
    const demoPayPartial = await ownerA.post(`/api/invoices/${demoInvoice.id}/payments`, { amountCents: 100, method: 'Cash', paidAt: today })
    eq('partial payment on demo invoice rejected with 409', demoPayPartial.status, 409)
    eq('demo invoice payment error code', demoPayPartial.data.code, 'demo_invoice')
    ok('demo invoice payment error explains the problem', String(demoPayPartial.data.error ?? '').includes('Sample invoices cannot take payments'))
    const demoPayFull = await ownerA.post(`/api/invoices/${demoInvoice.id}/payments`, { amountCents: demoInvoice.outstandingCents, method: 'Cash', paidAt: today })
    eq('full payment on demo invoice rejected with 409', demoPayFull.status, 409)
    const demoAfterPay = (await ownerA.get(`/api/invoices/${demoInvoice.id}`)).data.invoice
    eq('demo invoice paid amount unchanged after rejected payments', demoAfterPay.paidAmountCents, demoInvoice.paidAmountCents)
    eq('demo invoice has no new payments', demoAfterPay.payments.length, 0)
  }

  const reportsBefore = (await ownerA.get(`/api/reports?from=${today}&to=${today}`)).data
  const estRes = await ownerA.post('/api/estimates', {
    customerId: custId, jobId, issueDate: today, expirationDate: addDays(today, 30), status: 'Draft', taxRatePercent: 10,
    discountCents: 0, notes: 'Parts and labour.', items: [
      { description: 'Sink gasket replacement', quantity: 2, unitPriceCents: 5000 },
      { description: 'Call-out fee', quantity: 1, unitPriceCents: 2500 },
    ],
  })
  eq('create estimate', estRes.status, 201)
  const est = estRes.data.estimate
  const estId = est.id
  eq('estimate number assigned (EST-0006)', est.estimateNumber, 'EST-0006')
  eq('estimate subtotal calculated', est.subtotalCents, 12500)
  eq('estimate tax calculated', est.taxCents, 1250)
  eq('estimate total calculated', est.totalCents, 13750)
  eq('estimate stored with line items', est.items.length, 2)
  eq('invalid estimate items rejected', (await ownerA.post('/api/estimates', { customerId: custId, issueDate: today, expirationDate: addDays(today, 5), items: [{ description: '', quantity: 0, unitPriceCents: -1 }] })).status, 422)

  const approve = await ownerA.patch(`/api/estimates/${estId}`, { status: 'Approved' })
  eq('approve estimate', approve.status, 200)
  eq('estimate status is Approved', approve.data.estimate.status, 'Approved')
  const convert = await ownerA.post(`/api/estimates/${estId}/convert`, {})
  eq('convert approved estimate to invoice', convert.status, 201)
  const invId = convert.data.invoiceId
  eq('converted invoice number (INV-0006)', convert.data.invoiceNumber, 'INV-0006')
  eq('converted estimate cannot be approved/deleted', (await ownerA.del(`/api/estimates/${estId}`)).status, 409)
  eq('converted estimate locked from edit', (await ownerA.patch(`/api/estimates/${estId}`, { status: 'Declined' })).status, 409)

  let inv = (await ownerA.get(`/api/invoices/${invId}`)).data.invoice
  eq('invoice starts as Draft', inv.status, 'Draft')
  eq('invoice copied customer', inv.customerId, custId)
  eq('invoice copied line items and total', inv.totalCents, 13750)
  eq('invoice paid amount starts at zero', inv.paidAmountCents, 0)
  eq('invoice outstanding equals total', inv.outstandingCents, 13750)
  eq('draft invoice cannot take payment', (await ownerA.post(`/api/invoices/${invId}/payments`, { amountCents: 1000, method: 'Cash', paidAt: today })).status, 409)

  eq('send invoice', (await ownerA.patch(`/api/invoices/${invId}`, { status: 'Sent' })).status, 200)
  const dashSent = (await ownerA.get('/api/dashboard')).data
  eq('pending payments increases by invoice total when sent', dashSent.metrics.pendingPaymentsCents, pendingBaseline + 13750)

  const overpay = await ownerA.post(`/api/invoices/${invId}/payments`, { amountCents: 999999, method: 'Cash', paidAt: today })
  eq('overpayment rejected', overpay.status, 422)
  eq('future-dated payment rejected', (await ownerA.post(`/api/invoices/${invId}/payments`, { amountCents: 1000, method: 'Cash', paidAt: addDays(today, 1) })).status, 422)
  const partial = await ownerA.post(`/api/invoices/${invId}/payments`, { amountCents: 5000, method: 'Bank Transfer', reference: 'TRX-1', paidAt: today })
  eq('partial payment recorded', partial.status, 201)
  eq('partial payment sets Partially Paid', partial.data.status, 'Partially Paid')
  eq('partial payment outstanding', partial.data.outstandingCents, 8750)
  eq('dashboard pending reflects partial payment', (await ownerA.get('/api/dashboard')).data.metrics.pendingPaymentsCents, pendingBaseline + 8750)
  inv = (await ownerA.get(`/api/invoices/${invId}`)).data.invoice
  eq('invoice shows payment history', inv.payments.length, 1)

  const full = await ownerA.post(`/api/invoices/${invId}/payments`, { amountCents: 8750, method: 'Cash', paidAt: today })
  eq('final payment recorded', full.status, 201)
  eq('invoice becomes Paid', full.data.status, 'Paid')
  eq('paid outstanding zero', full.data.outstandingCents, 0)
  inv = (await ownerA.get(`/api/invoices/${invId}`)).data.invoice
  eq('invoice paid amount equals total', inv.paidAmountCents, 13750)
  eq('payment history has two records', inv.payments.length, 2)
  eq('invoice locks after payment', (await ownerA.patch(`/api/invoices/${invId}`, { status: 'Draft' })).status, 409)
  eq('invoice with payments cannot be deleted', (await ownerA.del(`/api/invoices/${invId}`)).status, 409)
  eq('paid invoice does not count in pending payments', (await ownerA.get('/api/dashboard')).data.metrics.pendingPaymentsCents, pendingBaseline)

  const reportsAfter = (await ownerA.get(`/api/reports?from=${today}&to=${today}`)).data
  eq('report invoiced revenue increased by new invoice', reportsAfter.summary.invoicedCents - reportsBefore.summary.invoicedCents, 13750)
  eq('report collected payments increased by recorded payments', reportsAfter.summary.collectedCents - reportsBefore.summary.collectedCents, 13750)
  eq('report outstanding balance unchanged after paid invoice', reportsAfter.summary.outstandingCents, reportsBefore.summary.outstandingCents)
  ok('report separates invoiced revenue from collected payments', typeof reportsAfter.summary.invoicedCents === 'number' && typeof reportsAfter.summary.collectedCents === 'number')

  const month = monthRange(today)
  const reportMonth = await ownerA.get(`/api/reports?from=${month.from}&to=${month.to}`)
  eq('report this-month range works', reportMonth.status, 200)
  ok('report includes completion time series', Array.isArray(reportMonth.data.jobsCompletedOverTime) && reportMonth.data.jobsCompletedOverTime.length > 0)
  ok('report includes jobs by status', reportMonth.data.jobsByStatus.length === 5)
  ok('report includes technician workload', reportMonth.data.technicianWorkload.some((t) => t.id === techId))
  ok('report includes payments by method', reportMonth.data.paymentsByMethod.some((p) => p.method === 'Cash'))
  eq('report last-30 range works', (await ownerA.get(`/api/reports?from=${addDays(today, -29)}&to=${today}`)).status, 200)
  eq('report invalid range rejected', (await ownerA.get(`/api/reports?from=${today}&to=${addDays(today, -1)}`)).status, 422)
  eq('report rejects range over 366 days', (await ownerA.get(`/api/reports?from=${addDays(today, -400)}&to=${today}`)).status, 422)

  // ---- customer detail aggregates ----
  const custDetail = (await ownerA.get(`/api/customers/${custId}`)).data
  ok('customer detail includes job history', custDetail.jobs.length === 4)
  ok('customer detail includes estimate and invoice', custDetail.estimates.some((e) => e.id === estId) && custDetail.invoices.some((i) => i.id === invId))
  eq('customer total invoiced matches', custDetail.invoices.reduce((s, i) => s + i.totalCents, 0), 13750)
  eq('customer outstanding balance zero after payment', custDetail.invoices.reduce((s, i) => s + i.outstandingCents, 0), 0)

  // ---- canonical invoice edit conflict etc. ----
  eq('cannot delete customer with linked jobs', (await ownerA.del(`/api/customers/${custId}`)).status, 409)

  // ---- Manager role ----
  const mgrEmail = `manager.real.${stamp}@example.com`
  const addMgr = await ownerA.post('/api/team', { name: 'Maya Manager', email: mgrEmail, password: 'ManagerPass123!', role: 'MANAGER' })
  eq('owner adds manager', addMgr.status, 201)
  const mgrId = addMgr.data.id
  eq('manager cannot be added as OWNER', (await ownerA.post('/api/team', { name: 'Evil Owner', email: `evil.${stamp}@example.com`, password: 'ManagerPass123!', role: 'OWNER' })).status, 422)
  const mgr = new Client('manager')
  eq('manager can log in', (await mgr.post('/api/auth/login', { email: mgrEmail, password: 'ManagerPass123!' })).status, 200)
  const mgrMe = (await mgr.get('/api/auth/me')).data
  eq('manager role', mgrMe.user.role, 'MANAGER')
  eq('manager can manage a customer', (await mgr.post('/api/customers', { firstName: 'Mina', lastName: 'Client', phone: '555-0122' })).status, 201)
  eq('manager can view reports', (await mgr.get(`/api/reports?from=${today}&to=${today}`)).status, 200)
  eq('manager can view settings', (await mgr.get('/api/settings')).status, 200)
  eq('manager cannot edit business settings', (await mgr.patch('/api/settings/business', { name: 'Manager Edit' })).status, 403)
  eq('manager cannot edit job settings', (await mgr.patch('/api/settings/job', { defaultJobDurationMinutes: 30 })).status, 403)
  eq('manager cannot add team members', (await mgr.post('/api/team', { name: 'Another', email: `m2.${stamp}@example.com`, password: 'ManagerPass123!', role: 'MANAGER' })).status, 403)
  eq('manager cannot edit owner account', (await mgr.patch(`/api/team/${meA.user.id}`, { name: 'Owned' })).status, 403)
  eq('manager cannot clear sample data', (await mgr.post('/api/settings/clear-demo', {})).status, 403)
  eq('owner cannot deactivate owner via team endpoint', (await ownerA.patch(`/api/team/${meA.user.id}`, { active: false })).status, 409)
  const mgrSettings = (await mgr.get('/api/settings')).data
  eq('manager settings hides complete team list', mgrSettings.team.length, 0)
  eq('manager cannot list team endpoint', (await mgr.get('/api/team')).status, 403)
  eq('manager cannot create a technician login', (await mgr.post('/api/technicians', {
    fullName: 'Managed Tech', email: `managed.tech.${stamp}@example.com`, password: 'TechPass123!', employmentStatus: 'Active',
  })).status, 403)
  eq('manager cannot reset a technician password', (await mgr.patch(`/api/technicians/${techId}`, { password: 'HackedPass123!' })).status, 403)
  eq('manager cannot deactivate a technician', (await mgr.patch(`/api/technicians/${techId}`, { employmentStatus: 'Inactive' })).status, 403)
  eq('manager cannot change a technician login email', (await mgr.patch(`/api/technicians/${techId}`, { email: `changed.${stamp}@example.com` })).status, 403)
  eq('manager cannot reset another user password via team', (await mgr.patch(`/api/team/${meA.user.id}`, { password: 'HackedPass123!' })).status, 403)
  eq('manager cannot deactivate a team member via team', (await mgr.patch(`/api/team/${meA.user.id}`, { active: false })).status, 403)
  eq('manager can still edit technician profile details', (await mgr.patch(`/api/technicians/${techId}`, { skills: ['Plumbing', 'Drainage', 'Heating'] })).status, 200)
  const mgrAssign = await mgr.patch(`/api/jobs/${job4Id}`, { technicianId: techId })
  eq('manager can still assign a technician to a job', mgrAssign.status, 200)
  eq('manager assignment saved on job', mgrAssign.data?.job?.technicianId, techId)
  eq('owner can reset manager password', (await ownerA.patch(`/api/team/${mgrId}`, { password: 'NewMgrPass123!' })).status, 200)
  eq('manager old session revoked after password reset', (await mgr.get('/api/auth/me')).status, 401)
  eq('manager old password rejected', (await mgr.post('/api/auth/login', { email: mgrEmail, password: 'ManagerPass123!' })).status, 401)
  eq('manager new password works', (await mgr.post('/api/auth/login', { email: mgrEmail, password: 'NewMgrPass123!' })).status, 200)
  eq('owner deactivates manager', (await ownerA.patch(`/api/team/${mgrId}`, { active: false })).status, 200)
  eq('deactivated manager cannot log in', (await mgr.post('/api/auth/login', { email: mgrEmail, password: 'NewMgrPass123!' })).status, 403)
  eq('owner reactivates manager', (await ownerA.patch(`/api/team/${mgrId}`, { active: true })).status, 200)

  // ---- Settings (owner A) ----
  const badBiz = await ownerA.patch('/api/settings/business', { name: 'Alder Plumbing', businessType: 'Plumbing', currency: 'USD', timezone: 'America/New_York', website: 'not-a-url' })
  eq('invalid business website rejected', badBiz.status, 422)
  const bizSave = await ownerA.patch('/api/settings/business', {
    name: 'Alder Plumbing & Heating', businessType: 'Plumbing', email: 'office@alderplumbing.example', phone: '555-0199',
    address: '88 Oak Street, Springfield', website: 'https://alderplumbing.example', currency: 'USD', timezone: 'America/New_York',
  })
  eq('owner updates business profile', bizSave.status, 200)
  eq('business name saved', bizSave.data.business.name, 'Alder Plumbing & Heating')
  const jobSet = await ownerA.patch('/api/settings/job', { defaultJobDurationMinutes: 90, defaultPriority: 'High', jobPrefix: 'JOB', nextJobNumber: 20 })
  eq('owner updates job settings', jobSet.status, 200)
  const invSet = await ownerA.patch('/api/settings/invoice', {
    invoicePrefix: 'INV', estimatePrefix: 'EST', nextInvoiceNumber: 10, nextEstimateNumber: 10, paymentTermsDays: 21,
    taxRatePercent: 8.5, taxLabel: 'Sales Tax', paymentInstructions: 'Bank transfer to Alder Plumbing, ref: invoice number.', invoiceFooter: 'Thank you for your business.',
  })
  eq('owner updates invoice settings', invSet.status, 200)
  const settingsA = (await ownerA.get('/api/settings')).data
  eq('job default duration persisted', settingsA.settings.defaultJobDurationMinutes, 90)
  eq('job default priority persisted', settingsA.settings.defaultPriority, 'High')
  eq('invoice terms persisted', settingsA.settings.paymentTermsDays, 21)
  eq('invoice prefix persisted', settingsA.settings.invoicePrefix, 'INV')
  const newJobDefaults = await ownerA.post('/api/jobs', { title: 'Check default job settings', customerId: custId, serviceAddress: '12 Main St', technicianId: '', scheduledDate: addDays(today, 2), startTime: '10:00' })
  eq('new job uses default duration from settings', newJobDefaults.data?.job?.estimatedDurationMinutes, 90)
  eq('new job uses default priority from settings', newJobDefaults.data?.job?.priority, 'High')
  ok('new job numbering continues at JOB-0020', newJobDefaults.data?.job?.jobNumber === 'JOB-0020')

  // ---- Business isolation: second workspace ----
  const ownerB = new Client('ownerB')
  const emailB = `owner.b.${stamp}@example.com`
  eq('second owner signup succeeds', (await ownerB.post('/api/auth/signup', {
    businessName: 'Bright Electric', ownerName: 'Ben Bright', email: emailB, password: 'BrightPass123!',
    businessType: 'Electrical', country: 'United Kingdom', currency: 'GBP', timezone: 'Europe/London',
  })).status, 201)
  const meB = (await ownerB.get('/api/auth/me')).data
  ok('second workspace has different business id', meB.business.id !== bidA)
  const dashB = (await ownerB.get('/api/dashboard')).data
  eq('second workspace dashboard only counts own demo data', dashB.metrics.totalJobs, 12)
  eq('cross-business job detail blocked', (await ownerB.get(`/api/jobs/${jobId}`)).status, 404)
  eq('cross-business job update blocked', (await ownerB.patch(`/api/jobs/${jobId}`, { title: 'Cross-tenant edit' })).status, 404)
  eq('cross-business job delete blocked', (await ownerB.del(`/api/jobs/${jobId}`)).status, 404)
  eq('cross-business customer blocked', (await ownerB.get(`/api/customers/${custId}`)).status, 404)
  eq('cross-business estimate blocked', (await ownerB.get(`/api/estimates/${estId}`)).status, 404)
  eq('cross-business invoice blocked', (await ownerB.get(`/api/invoices/${invId}`)).status, 404)
  eq('cross-business invoice payment blocked', (await ownerB.post(`/api/invoices/${invId}/payments`, { amountCents: 100, method: 'Cash', paidAt: today })).status, 404)
  eq('cross-business technician blocked', (await ownerB.get(`/api/technicians/${techId}`)).status, 404)
  eq('cross-business team change blocked', (await ownerB.patch(`/api/team/${mgrId}`, { active: false })).status, 404)
  eq('cross-business estimate convert blocked', (await ownerB.post(`/api/estimates/${estId}/convert`, {})).status, 404)
  ok('lists do not leak cross-business rows', (await ownerB.get('/api/customers?search=Rosa')).data.total === 0 && (await ownerB.get('/api/jobs?search=Rosa%20Martinez')).data.total === 0)

  // ---- Account profile / password / forgot-reset / logout (workspace B) ----
  eq('account profile update', (await ownerB.patch('/api/settings/account/profile', { name: 'Benjamin Bright' })).status, 200)
  eq('profile name reflected in me', (await ownerB.get('/api/auth/me')).data.user.name, 'Benjamin Bright')
  eq('password change rejects wrong current password', (await ownerB.post('/api/settings/account/password', { currentPassword: 'wrong', newPassword: 'NewBright123!' })).status, 422)
  eq('password change succeeds', (await ownerB.post('/api/settings/account/password', { currentPassword: 'BrightPass123!', newPassword: 'NewBright123!' })).status, 200)
  eq('old password fails after change', (await new Client('b-old').post('/api/auth/login', { email: emailB, password: 'BrightPass123!' })).status, 401)
  const ownerB2 = new Client('ownerB2')
  eq('new password logs in', (await ownerB2.post('/api/auth/login', { email: emailB, password: 'NewBright123!' })).status, 200)

  const resetEmailConfigured = Boolean((await fetch(BASE + '/api/auth/status').then((r) => r.json())).emailConfigured)
  const resetMailbox = process.env.INVITE_TEST_MAILBOX || 'http://127.0.0.1:8799'
  if (resetEmailConfigured) await fetch(resetMailbox + '/messages', { method: 'DELETE' })
  const forgot = await anon.post('/api/auth/forgot-password', { email: emailB })
  let resetToken = ''
  if (resetEmailConfigured) {
    ok('forgot password hides reset link when email is configured', forgot.status === 200 && !('resetUrl' in (forgot.data ?? {})))
    const resetMessages = (await fetch(resetMailbox + '/messages').then((r) => r.json())).messages ?? []
    const resetMail = resetMessages.find((m) => Array.isArray(m.to) && m.to.includes(emailB))
    ok('forgot password sends reset email through Resend', Boolean(resetMail) && /reset-password\?token=/.test(String(resetMail?.text ?? '')))
    const match = String(resetMail?.text ?? '').match(/reset-password\?token=([A-Za-z0-9_-]+)/)
    resetToken = match ? match[1] : ''
  } else {
    eq('forgot password on localhost returns reset link', forgot.status, 200)
    ok('local reset link provided', typeof forgot.data.resetUrl === 'string' && forgot.data.resetUrl.includes('/reset-password?token='))
    if (forgot.data?.resetUrl) resetToken = new URL(forgot.data.resetUrl).searchParams.get('token') ?? ''
  }
  ok('forgot password does not reveal unknown emails', !('resetUrl' in (await anon.post('/api/auth/forgot-password', { email: 'nobody@example.com' })).data))
  eq('forgot password validates email', (await anon.post('/api/auth/forgot-password', { email: 'bad' })).status, 422)
  if (resetToken) {
    eq('reset password with token succeeds', (await anon.post('/api/auth/reset-password', { token: resetToken, password: 'ResetBright123!' })).status, 200)
    eq('reset token cannot be reused', (await anon.post('/api/auth/reset-password', { token: resetToken, password: 'AgainBright123!' })).status, 400)
    eq('reset password invalidates old sessions', (await ownerB2.get('/api/auth/me')).status, 401)
    eq('login with reset password works', (await ownerB2.post('/api/auth/login', { email: emailB, password: 'ResetBright123!' })).status, 200)
  }

  // ---- Demo clear / load (workspace B, no real records) ----
  const clearB = await ownerB2.post('/api/settings/clear-demo', {})
  eq('owner clears sample data', clearB.status, 200)
  const afterClear = await ownerB2.get('/api/auth/me')
  eq('cleared workspace has no demo flag', afterClear.data.demo.hasDemo, false)
  eq('cleared workspace removes sample accounts', afterClear.data.demo.accounts.length, 0)
  ok('cleared workspace has zero jobs/customers/techs', (await ownerB2.get('/api/jobs')).data.total === 0 && (await ownerB2.get('/api/customers')).data.total === 0 && (await ownerB2.get('/api/technicians')).data.items.length === 0)
  ok('cleared workspace has zero estimates/invoices', (await ownerB2.get('/api/estimates')).data.total === 0 && (await ownerB2.get('/api/invoices')).data.total === 0)
  eq('loading sample data back succeeds', (await ownerB2.post('/api/settings/load-demo', {})).status, 200)
  eq('sample data restored (jobs)', (await ownerB2.get('/api/jobs')).data.total, 12)
  eq('sample data restored (accounts)', (await ownerB2.get('/api/auth/me')).data.demo.accounts.length, 4)
  eq('cannot load sample data twice', (await ownerB2.post('/api/settings/load-demo', {})).status, 409)
  eq('logout succeeds', (await ownerB2.post('/api/auth/logout', {})).status, 200)
  eq('session invalid after logout', (await ownerB2.get('/api/auth/me')).status, 401)

  // ---- Workspace A: clearing sample data keeps real records; reload rejected ----
  eq('owner A clears sample data', (await ownerA.post('/api/settings/clear-demo', {})).status, 200)
  const meA2 = (await ownerA.get('/api/auth/me')).data
  eq('workspace A demo flag off', meA2.demo.hasDemo, false)
  eq('real customer kept after clearing demo', (await ownerA.get('/api/customers')).data.total, 2)
  eq('real technician kept after clearing demo', (await ownerA.get('/api/technicians')).data.items.length, 1)
  eq('real jobs kept after clearing demo', (await ownerA.get('/api/jobs?pageSize=50')).data.total, 5)
  eq('real estimates kept after clearing demo', (await ownerA.get('/api/estimates')).data.total, 1)
  eq('real invoices kept after clearing demo', (await ownerA.get('/api/invoices')).data.total, 1)
  const realInvAfterClear = (await ownerA.get(`/api/invoices/${invId}`)).data.invoice
  eq('real payments kept after clearing demo', realInvAfterClear.payments.length, 2)
  ok('real payments are not marked demo', realInvAfterClear.payments.every((p) => p.isDemo === false))
  eq('real paid amount kept after clearing demo', realInvAfterClear.paidAmountCents, 13750)
  eq('sample reload blocked when real records exist', (await ownerA.post('/api/settings/load-demo', {})).status, 409)
  const dashA2 = (await ownerA.get('/api/dashboard')).data
  eq('dashboard metrics recomputed after clearing demo', dashA2.metrics.totalJobs, 5)
  eq('dashboard completed after clearing demo', dashA2.metrics.completedJobs, 1)
  eq('dashboard pending after clearing demo (paid invoice = 0)', dashA2.metrics.pendingPaymentsCents, 0)
  const rptA2 = (await ownerA.get(`/api/reports?from=${today}&to=${today}`)).data
  eq('report after clearing demo counts only real invoiced revenue', rptA2.summary.invoicedCents, 13750)
  eq('report after clearing demo counts only real collected payments', rptA2.summary.collectedCents, 13750)
  ok('real and sample data are separated', rptA2.summary.collectedCents === 13750 && rptA2.technicianWorkload.length === 1)

  // ---- final cleanup paths ----
  const delJob = await ownerA.del(`/api/jobs/${job4Id}`)
  eq('delete unassigned job', delJob.status, 200)
  eq('deleted job no longer accessible', (await ownerA.get(`/api/jobs/${job4Id}`)).status, 404)

  // ================= Prompt 5: financial management =================
  const ownerC = new Client('ownerC')
  const emailC = `owner.c.${stamp}@example.com`
  eq('financial workspace signup succeeds', (await ownerC.post('/api/auth/signup', {
    businessName: 'Cedar Finance Co', ownerName: 'Cara Cedar', email: emailC, password: 'CedarPass123!',
    businessType: 'Plumbing', country: 'United States', currency: 'USD', timezone: 'America/New_York',
  })).status, 201)
  eq('financial workspace starts with sample data', (await ownerC.post('/api/settings/clear-demo', {})).status, 200)
  const meC = (await ownerC.get('/api/auth/me')).data
  const todayC = meC.today
  const custCRes = await ownerC.post('/api/customers', { firstName: 'Nora', lastName: 'Stone', phone: '555-0300', email: 'nora@example.com', serviceAddress: '4 Pine Road' })
  eq('test 1: create customer for financial flow', custCRes.status, 201)
  const custC = custCRes.data.customer.id

  const techCEmail = `tech.c.${stamp}@example.com`
  const techCRes = await ownerC.post('/api/technicians', { fullName: 'Sam Field', email: techCEmail, password: 'TechPass123!', employmentStatus: 'Active' })
  eq('create financial test technician', techCRes.status, 201)
  const techC = techCRes.data.id
  const techCClient = new Client('techC')
  eq('financial test technician logs in', (await techCClient.post('/api/auth/login', { email: techCEmail, password: 'TechPass123!' })).status, 200)

  // test 2: job with labour and material charges + pricing breakdown
  const jobCRes = await ownerC.post('/api/jobs', {
    title: 'Main bathroom refit', customerId: custC, serviceAddress: '4 Pine Road', technicianId: techC,
    scheduledDate: todayC, startTime: '09:00', estimatedDurationMinutes: 120, priority: 'High', status: 'Scheduled',
    serviceChargeCents: 10000, labourChargeCents: 20000, partsCostCents: 5000, additionalChargeCents: 2000,
    discountCents: 1000, taxRatePercent: 10, customItems: [{ description: 'Extra valve', quantity: 1, unitPriceCents: 3000 }],
  })
  eq('test 2: create job with full price breakdown', jobCRes.status, 201)
  const jobC = jobCRes.data.job.id
  eq('job stores service charge', jobCRes.data.job.serviceChargeCents, 10000)
  eq('job stores labour charge', jobCRes.data.job.labourChargeCents, 20000)
  eq('job stores parts cost', jobCRes.data.job.partsCostCents, 5000)
  eq('job stores additional charge', jobCRes.data.job.additionalChargeCents, 2000)
  eq('job stores discount', jobCRes.data.job.discountCents, 1000)
  eq('job calculates tax automatically', jobCRes.data.job.taxCents, 3900)
  eq('job calculates total customer price automatically', jobCRes.data.job.totalPriceCents, 42900)
  ok('job stores custom line items', jobCRes.data.job.costItems.length === 1 && jobCRes.data.job.costItems[0].description === 'Extra valve')
  eq('technician cannot change customer prices', (await techCClient.patch(`/api/jobs/${jobC}`, { serviceChargeCents: 1 })).status, 403)
  eq('technician job view hides customer price', (await techCClient.get(`/api/jobs/${jobC}`)).data.job.totalPriceCents, undefined)

  // test 3: estimate with price breakdown
  const estCRes = await ownerC.post('/api/estimates', {
    customerId: custC, jobId: jobC, issueDate: todayC, expirationDate: addDays(todayC, 14), status: 'Draft',
    serviceChargeCents: 5000, labourChargeCents: 15000, partsCostCents: 4000, additionalChargeCents: 0,
    discountCents: 0, taxRatePercent: 10, customItems: [{ description: 'Valve kit', quantity: 2, unitPriceCents: 1000 }],
  })
  eq('test 3: generate estimate with pricing breakdown', estCRes.status, 201)
  const estC = estCRes.data.estimate
  eq('estimate stores service charge', estC.serviceCents, 5000)
  eq('estimate stores labour charge', estC.labourCents, 15000)
  eq('estimate stores parts cost', estC.partsCents, 4000)
  eq('estimate calculates subtotal', estC.subtotalCents, 26000)
  eq('estimate calculates tax', estC.taxCents, 2600)
  eq('estimate calculates total customer price', estC.totalCents, 28600)
  ok('estimate stores custom line item and categories', estC.items.some((i) => i.category === 'labour' && i.unitPriceCents === 15000) && estC.items.some((i) => i.category === 'custom' && i.description === 'Valve kit'))
  eq('estimate linked to job and customer', estC.jobId, jobC)
  eq('invalid breakdown charge rejected', (await ownerC.post('/api/estimates', { customerId: custC, serviceChargeCents: -5, labourChargeCents: 100 })).status, 422)

  // test 4: approve and convert to invoice
  eq('approve estimate for conversion', (await ownerC.patch(`/api/estimates/${estC.id}`, { status: 'Approved' })).status, 200)
  const convC = await ownerC.post(`/api/estimates/${estC.id}/convert`, {})
  eq('test 4: convert approved estimate to invoice', convC.status, 201)
  const invC = convC.data.invoiceId
  eq('converted invoice when sent updates working flow', (await ownerC.patch(`/api/invoices/${invC}`, { status: 'Sent' })).status, 200)
  const invCLoaded = (await ownerC.get(`/api/invoices/${invC}`)).data.invoice
  eq('converted invoice keeps estimate total', invCLoaded.totalCents, 28600)
  eq('converted invoice linked to job', invCLoaded.jobId, jobC)

  // test 5: partial payment with UPI and duplicate idempotency protection
  eq('manual Online payment method rejected', (await ownerC.post(`/api/invoices/${invC}/payments`, { amountCents: 1000, method: 'Online', paidAt: todayC })).status, 422)
  const partialKey = `pay-key-${stamp}-1`
  const partC = await ownerC.post(`/api/invoices/${invC}/payments`, { amountCents: 10000, method: 'UPI', reference: 'UPI-1', paidAt: todayC, idempotencyKey: partialKey })
  eq('test 5: record partial payment by UPI', partC.status, 201)
  eq('partial payment sets Partially Paid', partC.data.status, 'Partially Paid')
  eq('partial payment outstanding balance', partC.data.outstandingCents, 18600)
  const dupPay = await ownerC.post(`/api/invoices/${invC}/payments`, { amountCents: 10000, method: 'UPI', reference: 'UPI-1', paidAt: todayC, idempotencyKey: partialKey })
  eq('test 13: duplicate payment with same key is not recorded again', dupPay.status, 200)
  ok('duplicate payment returns original payment', dupPay.data.duplicate === true && dupPay.data.payment.id === partC.data.payment.id)
  const invAfterDup = (await ownerC.get(`/api/invoices/${invC}`)).data.invoice
  eq('duplicate payment does not change paid amount', invAfterDup.paidAmountCents, 10000)
  eq('duplicate payment does not add payment row', invAfterDup.payments.length, 1)

  // test 6: remaining payment with Card
  const fullC = await ownerC.post(`/api/invoices/${invC}/payments`, { amountCents: 18600, method: 'Card', reference: 'CARD-1', paidAt: todayC })
  eq('test 6: record remaining payment by card', fullC.status, 201)
  eq('remaining payment marks invoice Paid', fullC.data.status, 'Paid')
  eq('paid invoice outstanding zero', fullC.data.outstandingCents, 0)
  eq('payment on already paid invoice rejected', (await ownerC.post(`/api/invoices/${invC}/payments`, { amountCents: 100, method: 'Cash', paidAt: todayC })).status, 409)
  const invPayC = (await ownerC.get(`/api/invoices/${invC}`)).data.invoice
  ok('invoice payment history has UPI and Card methods', invPayC.payments.length === 2 && invPayC.payments.some((p) => p.method === 'UPI') && invPayC.payments.some((p) => p.method === 'Card'))

  // test 7: technician earning calculation (percentage of labour only)
  eq('owner configures technician percentage earning rule', (await ownerC.patch(`/api/earnings/config/${techC}`, { method: 'PERCENT', fixedCents: 0, percent: 30, customCents: 0 })).status, 200)
  eq('complete job to trigger server earning calculation', (await ownerC.patch(`/api/jobs/${jobC}`, { status: 'Completed' })).status, 200)
  const payoutsC = (await ownerC.get('/api/payouts')).data
  const techCEntry = payoutsC.technicians.find((t) => t.id === techC)
  const earningC = techCEntry.earnings.find((e) => e.jobId === jobC)
  ok('test 7: server creates technician earning record', Boolean(earningC))
  eq('earning uses percentage of labour charges only', earningC.finalEarningCents, 6000)
  eq('earning method stored', earningC.method, 'PERCENT')
  eq('earning links to job and invoice', earningC.jobId, jobC)
  eq('earning links invoice when applicable', earningC.invoiceId, invC)
  ok('earning is not the full customer invoice amount', earningC.finalEarningCents !== invCLoaded.totalCents)
  eq('earning starts pending', earningC.status, 'Pending')
  eq('technician cannot modify own earning', (await techCClient.patch(`/api/earnings/${earningC.id}`, { adjustmentCents: 50000 })).status, 403)
  eq('technician cannot change earning config', (await techCClient.patch(`/api/earnings/config/${techC}`, { method: 'CUSTOM', customCents: 999999 })).status, 403)

  // test 8: owner payout management including partial payout and duplicate protection
  const payoutKey = `payout-key-${stamp}-1`
  const pay1 = await ownerC.post('/api/payouts', { technicianId: techC, earningIds: [earningC.id], amountCents: 2000, method: 'Cash', reference: 'CASH-1', payoutDate: todayC, idempotencyKey: payoutKey })
  eq('test 8: record partial technician payout', pay1.status, 201)
  ok('payout stores separate transaction and allocation', pay1.data.allocations.length === 1 && pay1.data.allocations[0].amountCents === 2000)
  const dupPayout = await ownerC.post('/api/payouts', { technicianId: techC, earningIds: [earningC.id], amountCents: 2000, method: 'Cash', payoutDate: todayC, idempotencyKey: payoutKey })
  eq('duplicate payout request is not recorded twice', dupPayout.status, 200)
  ok('duplicate payout returns original payout', dupPayout.data.duplicate === true && dupPayout.data.payout.id === pay1.data.payout.id)
  const afterPay1 = (await ownerC.get('/api/payouts')).data
  eq('duplicate payout does not increase payout history', afterPay1.payouts.filter((p) => p.technicianId === techC).length, 1)
  eq('partial payout marks earning Partially Paid', afterPay1.technicians.find((t) => t.id === techC).earnings.find((e) => e.id === earningC.id).status, 'Partially Paid')
  const overPayout = await ownerC.post('/api/payouts', { technicianId: techC, earningIds: [earningC.id], amountCents: 999999, method: 'Cash', payoutDate: todayC })
  eq('overpayment payout rejected', overPayout.status, 422)
  const pay2 = await ownerC.post('/api/payouts', { technicianId: techC, earningIds: [earningC.id], amountCents: 4000, method: 'Bank Transfer', reference: 'BANK-1', payoutDate: todayC })
  eq('record remaining technician payout', pay2.status, 201)
  const afterPay2 = (await ownerC.get('/api/payouts')).data
  const techCFinal = afterPay2.technicians.find((t) => t.id === techC)
  eq('earning becomes Paid after full payout', techCFinal.earnings.find((e) => e.id === earningC.id).status, 'Paid')
  eq('technician total earned shown on payout page', techCFinal.totalEarnedCents, 6000)
  eq('technician paid total shown on payout page', techCFinal.paidCents, 6000)
  eq('technician pending payout is zero', techCFinal.pendingCents, 0)
  eq('technician cannot record payout', (await techCClient.post('/api/payouts', { technicianId: techC, earningIds: [earningC.id], amountCents: 100, method: 'Cash', payoutDate: todayC })).status, 403)
  eq('technician cannot open payout page API', (await techCClient.get('/api/payouts')).status, 403)

  // test 9: technician earnings dashboard (read-only)
  const earnMe = await techCClient.get('/api/earnings/me')
  eq('test 9: technician earnings dashboard loads', earnMe.status, 200)
  eq('dashboard shows total earnings', earnMe.data.summary.totalEarnedCents, 6000)
  eq('dashboard shows pending earnings', earnMe.data.summary.pendingCents, 0)
  eq('dashboard shows paid earnings', earnMe.data.summary.paidCents, 6000)
  eq('dashboard shows earnings this month', earnMe.data.summary.thisMonthCents, 6000)
  ok('dashboard shows job-wise history with payout dates and references', earnMe.data.earnings.length === 1 && earnMe.data.earnings[0].payouts.length === 2 && earnMe.data.earnings[0].payouts.some((p) => p.reference === 'BANK-1' && p.payoutDate === todayC))
  eq('dashboard lists payout history', earnMe.data.payouts.length, 2)
  eq('manager and owner accounts cannot use technician dashboard', (await ownerC.get('/api/earnings/me')).status, 403)

  // test 10: business expenses (owner and manager)
  const exp1 = await ownerC.post('/api/expenses', { title: 'Pipe fittings', category: 'Materials', amountCents: 2500, expenseDate: todayC, paymentMethod: 'UPI', description: 'Copper fittings' })
  eq('test 10: owner records business expense', exp1.status, 201)
  const expId = exp1.data.expense.id
  const exp2 = await ownerC.post('/api/expenses', { title: 'Van fuel', category: 'Fuel', amountCents: 1500, expenseDate: todayC, paymentMethod: 'Cash' })
  eq('record second expense', exp2.status, 201)
  eq('expense validation rejects zero amount', (await ownerC.post('/api/expenses', { title: 'Bad', category: 'Fuel', amountCents: 0, expenseDate: todayC, paymentMethod: 'Cash' })).status, 422)
  eq('expense validation rejects unknown category', (await ownerC.post('/api/expenses', { title: 'Bad', category: 'Travel', amountCents: 100, expenseDate: todayC, paymentMethod: 'Cash' })).status, 422)
  const expListC = (await ownerC.get(`/api/expenses?from=${todayC}&to=${todayC}`)).data
  eq('expense date-range total is correct', expListC.totalCents, 4000)
  ok('expense category filter and summary work', (await ownerC.get(`/api/expenses?category=Materials`)).data.items.every((x) => x.category === 'Materials') && expListC.byCategory.some((c) => c.category === 'Fuel' && c.totalCents === 1500))
  const expTemp = await ownerC.post('/api/expenses', { title: 'Temporary bus fare', category: 'Transport', amountCents: 500, expenseDate: todayC, paymentMethod: 'Card' })
  eq('delete expense removes it from range report', (await ownerC.del(`/api/expenses/${expTemp.data.expense.id}`)).status, 200)
  eq('deleted expense no longer counts in totals', (await ownerC.get(`/api/expenses?from=${todayC}&to=${todayC}`)).data.totalCents, 4000)
  if (meC.capabilities?.files) {
    const rfd = new FormData()
    rfd.append('file', new Blob([png], { type: 'image/png' }), 'receipt.png')
    const up = await ownerC.post(`/api/expenses/${expId}/receipt`, rfd)
    eq('expense receipt upload works', up.status, 200)
    const recFetch = await fetch(`${BASE}/api/expenses/${expId}/receipt`, { headers: { Cookie: ownerC.cookie } })
    eq('expense receipt downloads', recFetch.status, 200)
  } else {
    results.push('SKIP  expense receipt upload — FILES binding not attached')
  }
  const mgrCEmail = `manager.c.${stamp}@example.com`
  eq('owner adds manager in financial workspace', (await ownerC.post('/api/team', { name: 'Mina Oaks', email: mgrCEmail, password: 'ManagerPass123!', role: 'MANAGER' })).status, 201)
  const mgrC = new Client('mgrC')
  eq('financial manager logs in', (await mgrC.post('/api/auth/login', { email: mgrCEmail, password: 'ManagerPass123!' })).status, 200)
  eq('manager can record business expense', (await mgrC.post('/api/expenses', { title: 'Office paper', category: 'Office', amountCents: 800, expenseDate: todayC, paymentMethod: 'Card' })).status, 201)
  eq('manager can view financial summary', (await mgrC.get('/api/finance/summary')).status, 200)
  eq('manager cannot access owner payouts', (await mgrC.get('/api/payouts')).status, 403)
  eq('manager cannot change technician earning config', (await mgrC.patch(`/api/earnings/config/${techC}`, { method: 'FIXED', fixedCents: 1 })).status, 403)
  await ownerC.del(`/api/expenses/${(await ownerC.get('/api/expenses?category=Office')).data.items[0].id}`)

  // test 11: financial dashboard totals (no double counting)
  const financeC = (await ownerC.get('/api/finance/summary')).data.summary
  eq('test 11: total invoiced is separate from collected cash', financeC.invoicedCents, 28600)
  eq('total collected counts recorded payments', financeC.collectedCents, 28600)
  eq('outstanding customer balances correct', financeC.outstandingCents, 0)
  eq('technician earnings total correct', financeC.technicianEarningsCents, 6000)
  eq('technician payouts total correct', financeC.technicianPayoutsCents, 6000)
  eq('business expenses total correct', financeC.expensesCents, 4000)
  eq('operating balance subtracts expenses and payouts from collected cash', financeC.operatingBalanceCents, 18600)
  const draftC = await ownerC.post('/api/invoices', { customerId: custC, issueDate: todayC, dueDate: addDays(todayC, 14), taxRatePercent: 0, discountCents: 0, items: [{ description: 'Draft quote', quantity: 1, unitPriceCents: 5000 }] })
  eq('draft invoice created for count test', draftC.status, 201)
  const financeDraft = (await ownerC.get('/api/finance/summary')).data.summary
  eq('draft invoice is not counted as invoiced revenue or collected cash', financeDraft.invoicedCents, 28600)
  eq('draft invoice not counted in collected', financeDraft.collectedCents, 28600)

  // test 12: business isolation for financial records
  eq('cross-business expense read blocked', (await ownerA.get(`/api/expenses/${expId}`)).status, 404)
  eq('cross-business expense edit blocked', (await ownerA.patch(`/api/expenses/${expId}`, { amountCents: 1 })).status, 404)
  eq('cross-business expense delete blocked', (await ownerA.del(`/api/expenses/${expId}`)).status, 404)
  eq('cross-business earning config blocked', (await ownerA.patch(`/api/earnings/config/${techC}`, { method: 'FIXED', fixedCents: 100 })).status, 404)
  eq('cross-business payout creation blocked', (await ownerA.post('/api/payouts', { technicianId: techC, earningIds: [earningC.id], amountCents: 100, method: 'Cash', payoutDate: todayC })).status, 404)
  eq('cross-business paid invoice read blocked', (await ownerA.get(`/api/invoices/${invC}`)).status, 404)
  eq('cross-business payment blocked', (await ownerA.post(`/api/invoices/${invC}/payments`, { amountCents: 100, method: 'Cash', paidAt: todayC })).status, 404)
  eq('cross-business finance summary does not include other workspace expenses', (await ownerA.get('/api/expenses?from=2000-01-01&to=2100-01-01')).data.totalCents, 0)
  ok('other workspace finance summary is different', (await ownerA.get('/api/finance/summary')).data.summary.collectedCents !== financeC.collectedCents)

  // test 13 extra: secure customer online payment link (provider not configured here)
  const sentDraft = await ownerC.patch(`/api/invoices/${draftC.data.invoice.id}`, { status: 'Sent' })
  eq('draft invoice sent for payment link test', sentDraft.status, 200)
  const draftId = draftC.data.invoice.id
  const paidLinkBlocked = await ownerC.post(`/api/invoices/${invC}/payment-link`, {})
  eq('payment link blocked for paid invoice', paidLinkBlocked.status, 409)
  const linkRes = await ownerC.post(`/api/invoices/${draftId}/payment-link`, { expiresInDays: 7 })
  eq('owner creates expiring customer payment link', linkRes.status, 201)
  const payToken = String(linkRes.data.path).replace('/pay/', '')
  const anonPay = new Client('anonPay')
  const publicView = await anonPay.get(`/api/public/pay/${payToken}`)
  eq('public payment page API loads without login', publicView.status, 200)
  eq('public payment shows invoice number', publicView.data.invoiceNumber, draftC.data.invoice.invoiceNumber)
  eq('public payment shows business name', publicView.data.businessName, 'Cedar Finance Co')
  eq('public payment shows amount due', publicView.data.amountDueCents, 5000)
  eq('public payment shows payment status', publicView.data.status, 'Unpaid')
  ok('public payment does not expose private customer or business records', !('email' in publicView.data) && !('phone' in publicView.data) && !('address' in publicView.data) && !('customerEmail' in publicView.data) && !('customerName' in publicView.data) && !('notes' in publicView.data))
  const checkoutNoKey = await anonPay.post(`/api/public/pay/${payToken}/checkout`, {})
  ok('online payment returns gateway not configured without provider key', checkoutNoKey.status === 503 && checkoutNoKey.data.code === 'gateway_not_configured')
  eq('invalid payment token rejected', (await anonPay.get('/api/public/pay/not-a-real-token')).status, 404)
  eq('unconfigured stripe webhook rejected', (await anonPay.post('/api/public/stripe/webhook', {})).status, 503)
  eq('invoice not marked paid by frontend-only claim', (await ownerC.get(`/api/invoices/${draftId}`)).data.invoice.status !== 'Paid', true)

  // ---- Prompt 6: secure team invitations ----
  eq('manager logs in again for invitation checks', (await mgr.post('/api/auth/login', { email: mgrEmail, password: 'NewMgrPass123!' })).status, 200)
  const inviteListEmpty = await ownerA.get('/api/team/invitations')
  eq('owner can list team invitations', inviteListEmpty.status, 200)
  eq('manager cannot list team invitations', (await mgr.get('/api/team/invitations')).status, 403)
  eq('technician cannot list team invitations', (await tech.get('/api/team/invitations')).status, 403)
  eq('manager cannot create invitations', (await mgr.post('/api/team/invitations', { email: `mgr.invite.${stamp}@example.com`, role: 'MANAGER' })).status, 403)
  eq('technician cannot create invitations', (await tech.post('/api/team/invitations', { email: `tech.invite.${stamp}@example.com`, role: 'TECHNICIAN' })).status, 403)
  eq('invitation cannot grant owner access', (await ownerA.post('/api/team/invitations', { email: `owner.invite.${stamp}@example.com`, role: 'OWNER' })).status, 422)
  eq('invitation validation rejects bad email', (await ownerA.post('/api/team/invitations', { email: 'not-an-email', role: 'MANAGER' })).status, 422)

  const inviteStatus = await fetch(BASE + '/api/auth/status').then((r) => r.json())
  const inviteEmailConfigured = Boolean(inviteStatus.emailConfigured)
  const MAILBOX = process.env.INVITE_TEST_MAILBOX || 'http://127.0.0.1:8799'
  const mail = async (path, opts = {}) => {
    const r = await fetch(MAILBOX + path, opts)
    return r.json()
  }
  const clearMail = () => mail('/messages', { method: 'DELETE' })
  const tokenFromMessage = (message) => {
    const match = String(message?.text ?? '').match(/\/invite\?token=([A-Za-z0-9_-]+)/)
    return match ? match[1] : ''
  }

  if (!inviteEmailConfigured) {
    // Test 13: missing Resend configuration produces a clear error and no invitation.
    const noConfigEmail = `noconfig.${stamp}@example.com`
    const noConfig = await ownerA.post('/api/team/invitations', { email: noConfigEmail, role: 'MANAGER' })
    eq('invitation without Resend config returns 503', noConfig.status, 503)
    eq('invitation without Resend config returns clear code', noConfig.data?.code, 'email_not_configured')
    ok('invitation config error explains what is missing', /RESEND_API_KEY/i.test(String(noConfig.data?.error ?? '')) && /not set up/i.test(String(noConfig.data?.error ?? '')))
    const afterNoConfig = (await ownerA.get('/api/team/invitations')).data.items ?? []
    ok('failed send does not create an invitation row', !afterNoConfig.some((i) => i.email === noConfigEmail))
    const settingsNoConfig = (await ownerA.get('/api/settings')).data
    eq('settings reports email not configured', settingsNoConfig.capabilities.email, false)
  } else {
    const settingsConfigured = (await ownerA.get('/api/settings')).data
    eq('settings reports email configured', settingsConfigured.capabilities.email, true)
    const ownerMeBefore = (await ownerA.get('/api/auth/me')).data
    const ownerEmail = ownerMeBefore.user.email

    // Test 1: Owner sends a Manager invitation.
    await clearMail()
    const mgrInviteEmail = `invite.mgr.${stamp}@example.com`
    const beforeInvite = Date.now()
    const mgrInviteRes = await ownerA.post('/api/team/invitations', {
      fullName: 'Morgan Manager', email: mgrInviteEmail, role: 'MANAGER', message: 'Welcome to the Alder team.',
    })
    eq('owner sends manager invitation', mgrInviteRes.status, 201, JSON.stringify(mgrInviteRes.data))
    const mgrInvite = mgrInviteRes.data?.invitation
    eq('manager invitation has manager role', mgrInvite?.role, 'MANAGER')
    eq('new invitation starts Pending', mgrInvite?.status, 'Pending')
    ok('new invitation expires in about 72 hours', Math.abs((Number(mgrInvite?.expiresAt) - beforeInvite) - 72 * 3600 * 1000) < 60_000)
    ok('invitation API response does not expose token or token hash', !('token' in (mgrInvite ?? {})) && !('tokenHash' in (mgrInvite ?? {})))
    const mailbox1 = (await mail('/messages')).messages
    eq('manager invitation sends one email', mailbox1.length, 1)
    const mail1 = mailbox1[0]
    eq('invitation email subject', mail1?.subject, 'You have been invited to join Alder Plumbing & Heating on CrewFlow')
    ok('invitation email addressed to recipient', Array.isArray(mail1?.to) && mail1.to.includes(mgrInviteEmail))
    eq('invitation email Reply-To is owner email', mail1?.reply_to, ownerEmail)
    ok('invitation email uses configured CrewFlow sender', String(mail1?.from).includes('invites@crewflow.test'))
    ok('invitation email includes business, inviter and role', mail1.text.includes('Alder Plumbing & Heating') && mail1.text.includes('Alice Alder') && mail1.text.includes('Manager'))
    ok('invitation email includes HTML and plain text with secure link', mail1.html.includes('/invite?token=') && mail1.text.includes('/invite?token='))
    ok('invitation email explains 72 hour expiry and instructions', /72 hours/i.test(mail1.text) && /accept/i.test(mail1.text))
    ok('invitation email includes personal message', mail1.text.includes('Welcome to the Alder team.'))
    ok('invitation email never contains passwords', !/temporary password|password:/i.test(mail1.text))
    const mgrToken = tokenFromMessage(mail1)
    ok('manager invitation email carries a secure random token', mgrToken.length >= 40)
    ok('token is not exposed in invitation list', !JSON.stringify((await ownerA.get('/api/team/invitations')).data).includes(mgrToken))
    const dupInvite = await ownerA.post('/api/team/invitations', { email: mgrInviteEmail, role: 'MANAGER' })
    eq('duplicate active invitation blocked', dupInvite.status, 409)
    eq('duplicate active invitation code', dupInvite.data?.code, 'invitation_active')

    // Test 2: Owner sends a Technician invitation.
    await clearMail()
    const techInviteEmail = `invite.tech.${stamp}@example.com`
    const techInviteRes = await ownerA.post('/api/team/invitations', { fullName: 'Tina Tech', email: techInviteEmail, role: 'TECHNICIAN' })
    eq('owner sends technician invitation', techInviteRes.status, 201, JSON.stringify(techInviteRes.data))
    eq('technician invitation has technician role', techInviteRes.data?.invitation?.role, 'TECHNICIAN')
    const techMail = (await mail('/messages')).messages[0]
    ok('technician invitation email names the Technician role', String(techMail?.text).includes('Technician') && String(techMail?.subject).includes('Alder Plumbing & Heating'))
    const techToken = tokenFromMessage(techMail)
    ok('technician invitation token present', techToken.length >= 40)

    // Public invitation page data and wrong-email protection (Test 7).
    const anonInvite = new Client('anonInvite')
    const inviteViewRes = await anonInvite.get(`/api/public/invitations/${mgrToken}`)
    eq('public invitation page loads without login', inviteViewRes.status, 200)
    eq('public invitation shows business name', inviteViewRes.data?.businessName, 'Alder Plumbing & Heating')
    eq('public invitation shows assigned role', inviteViewRes.data?.roleLabel, 'Manager')
    eq('public invitation shows invited email', inviteViewRes.data?.email, mgrInviteEmail)
    eq('public invitation is not for an existing account', inviteViewRes.data?.existingAccount, false)
    ok('public invitation does not expose token hash or passwords', !JSON.stringify(inviteViewRes.data).toLowerCase().includes('token') && !JSON.stringify(inviteViewRes.data).toLowerCase().includes('password'))
    eq('invalid invitation token rejected', (await anonInvite.get('/api/public/invitations/not-a-real-token')).status, 404)
    const wrongEmailAccept = await anonInvite.post(`/api/public/invitations/${mgrToken}/accept`, {
      email: `someone.else.${stamp}@example.com`, fullName: 'Wrong Person', password: 'WrongEmailPass123!',
    })
    eq('wrong email cannot accept an invitation', wrongEmailAccept.status, 422)
    eq('wrong email rejection code', wrongEmailAccept.data?.code, 'email_mismatch')
    eq('wrong email acceptance creates no account', (await anonInvite.post('/api/auth/login', { email: `someone.else.${stamp}@example.com`, password: 'WrongEmailPass123!' })).status, 401)

    // Test 8, 9, 15: New user accepts, gets correct role and business, owner is notified.
    const notifBefore = (await ownerA.get('/api/notifications')).data.items ?? []
    const notifCountBefore = notifBefore.filter((n) => String(n.title ?? '').includes('Morgan Manager')).length
    const invMgr = new Client('invitedManager')
    const acceptMgr = await invMgr.post(`/api/public/invitations/${mgrToken}/accept`, {
      email: mgrInviteEmail, fullName: 'Morgan Manager', password: 'InvitedPass123!',
    })
    eq('new manager accepts invitation', acceptMgr.status, 200, JSON.stringify(acceptMgr.data))
    eq('accepted manager receives manager role on server', acceptMgr.data?.role, 'MANAGER')
    eq('manager acceptance redirects to main dashboard', acceptMgr.data?.redirect, '/app')
    const invMgrMe = await invMgr.get('/api/auth/me')
    eq('invited manager has a secure session', invMgrMe.status, 200)
    eq('invited manager joined the inviting business', invMgrMe.data?.user?.businessId, bidA)
    eq('invited manager business is Alder Plumbing & Heating', invMgrMe.data?.business?.name, 'Alder Plumbing & Heating')
    eq('invited manager stored with manager role', invMgrMe.data?.user?.role, 'MANAGER')
    const invMgrLogin = new Client('invitedManagerLogin')
    eq('invited manager can sign in with their own password', (await invMgrLogin.post('/api/auth/login', { email: mgrInviteEmail, password: 'InvitedPass123!' })).status, 200)
    const teamAfterMgr = (await ownerA.get('/api/settings')).data.team
    ok('accepted manager appears in team list', teamAfterMgr.some((m) => m.email === mgrInviteEmail && m.role === 'MANAGER'))
    const notifAfter = (await ownerA.get('/api/notifications')).data.items ?? []
    const acceptanceNotifs = notifAfter.filter((n) => String(n.title ?? '').includes('Morgan Manager'))
    eq('owner receives one acceptance notification', acceptanceNotifs.length - notifCountBefore, 1)
    ok('acceptance notification names the role', String(acceptanceNotifs[0]?.body ?? '').includes('Manager'))
    const dashAccept = (await ownerA.get('/api/dashboard')).data
    ok('acceptance recorded in activity log', Array.isArray(dashAccept.recentActivity) && dashAccept.recentActivity.some((a) => String(a.summary ?? '').includes(mgrInviteEmail) || (a.action === 'team_invitation_accepted' && String(a.summary ?? '').includes('Morgan Manager'))))

    // Test 6: Used token cannot be reused; no duplicate notifications.
    const reuseAccept = await anonInvite.post(`/api/public/invitations/${mgrToken}/accept`, {
      email: mgrInviteEmail, password: 'AnotherPass123!',
    })
    eq('used invitation token cannot be reused', reuseAccept.status, 410)
    eq('used token code', reuseAccept.data?.code, 'invitation_accepted')
    eq('used token view is rejected', (await anonInvite.get(`/api/public/invitations/${mgrToken}`)).status, 410)
    const notifAfterRetry = (await ownerA.get('/api/notifications')).data.items ?? []
    eq('acceptance retry sends no duplicate notification', notifAfterRetry.filter((n) => String(n.title ?? '').includes('Morgan Manager')).length, 1)
    const mgrInviteList = (await ownerA.get('/api/team/invitations')).data.items.find((i) => i.id === mgrInvite.id)
    eq('accepted invitation status is Accepted', mgrInviteList?.status, 'Accepted')

    // Technician acceptance.
    const invTech = new Client('invitedTechnician')
    const acceptTech = await invTech.post(`/api/public/invitations/${techToken}/accept`, {
      email: techInviteEmail, fullName: 'Tina Tech', password: 'InvitedTechPass123!',
    })
    eq('new technician accepts invitation', acceptTech.status, 200, JSON.stringify(acceptTech.data))
    eq('technician acceptance redirects to jobs dashboard', acceptTech.data?.redirect, '/app/jobs')
    const invTechMe = (await invTech.get('/api/auth/me')).data
    eq('invited technician has technician role', invTechMe?.user?.role, 'TECHNICIAN')
    eq('invited technician joined the inviting business', invTechMe?.user?.businessId, bidA)
    ok('invited technician has a technician profile', Boolean(invTechMe?.user?.technicianId))
    const techListAfter = (await ownerA.get('/api/technicians')).data.items
    ok('accepted technician appears in technicians list', techListAfter.some((x) => x.email === techInviteEmail && x.fullName === 'Tina Tech'))
    eq('invited technician cannot create invitations', (await invTech.post('/api/team/invitations', { email: 'x@example.com', role: 'MANAGER' })).status, 403)

    // Test 4 and 3: Revoked invitation cannot be accepted; resend creates a valid new token.
    await clearMail()
    const revokeEmail = `invite.revoke.${stamp}@example.com`
    const revokeInviteRes = await ownerA.post('/api/team/invitations', { email: revokeEmail, role: 'MANAGER' })
    eq('owner sends invitation for revoke test', revokeInviteRes.status, 201)
    const revokeInviteId = revokeInviteRes.data.invitation.id
    const oldRevokeToken = tokenFromMessage((await mail('/messages')).messages[0])
    const revokeRes = await ownerA.post(`/api/team/invitations/${revokeInviteId}/revoke`, {})
    eq('owner cancels pending invitation', revokeRes.status, 200)
    eq('cancelled invitation status is Revoked', revokeRes.data?.invitation?.status, 'Revoked')
    const revokedView = await anonInvite.get(`/api/public/invitations/${oldRevokeToken}`)
    eq('revoked invitation cannot be viewed', revokedView.status, 410)
    eq('revoked invitation code', revokedView.data?.code, 'invitation_revoked')
    const revokedAccept = await anonInvite.post(`/api/public/invitations/${oldRevokeToken}/accept`, { email: revokeEmail, password: 'RevokedPass123!' })
    eq('revoked invitation cannot be accepted', revokedAccept.status, 410)
    eq('revoked invitation cannot log in', (await anonInvite.post('/api/auth/login', { email: revokeEmail, password: 'RevokedPass123!' })).status, 401)
    await clearMail()
    const resendRes = await ownerA.post(`/api/team/invitations/${revokeInviteId}/resend`, {})
    eq('owner resends revoked invitation', resendRes.status, 200, JSON.stringify(resendRes.data))
    eq('resent invitation returns to Pending', resendRes.data?.invitation?.status, 'Pending')
    eq('resend increments resend count', resendRes.data?.invitation?.resentCount, 1)
    const resendMail = (await mail('/messages')).messages[0]
    ok('resend sends a fresh email', Boolean(resendMail) && resendMail.to.includes(revokeEmail))
    const newRevokeToken = tokenFromMessage(resendMail)
    ok('resend generates a new token', newRevokeToken.length >= 40 && newRevokeToken !== oldRevokeToken)
    eq('resend invalidates the old token', (await anonInvite.get(`/api/public/invitations/${oldRevokeToken}`)).status, 404)
    eq('new resent token is valid', (await anonInvite.get(`/api/public/invitations/${newRevokeToken}`)).status, 200)

    // Test 5: Expired invitation cannot be accepted.
    await clearMail()
    const expiredEmail = `invite.expired.${stamp}@example.com`
    const expiredInviteRes = await ownerA.post('/api/team/invitations', { email: expiredEmail, role: 'TECHNICIAN' })
    eq('owner sends invitation for expiry test', expiredInviteRes.status, 201)
    const expiredToken = tokenFromMessage((await mail('/messages')).messages[0])
    try {
      const { DatabaseSync } = await import('node:sqlite')
      const dir = resolve('.wrangler/state/v3/d1/miniflare-D1DatabaseObject')
      const dbFile = readdirSync(dir).find((f) => f.endsWith('.sqlite') && f !== 'metadata.sqlite')
      const sqlite = new DatabaseSync(resolve(dir, dbFile))
      const hash = createHash('sha256').update(expiredToken).digest('hex')
      const result = sqlite.prepare('UPDATE team_invitations SET expires_at = ? WHERE token_hash = ?').run(Date.now() - 60_000, hash)
      sqlite.close()
      eq('expiry test moved invitation past its expiry date', Number(result.changes), 1)
      const expiredView = await anonInvite.get(`/api/public/invitations/${expiredToken}`)
      eq('expired invitation cannot be viewed', expiredView.status, 410)
      eq('expired invitation code', expiredView.data?.code, 'invitation_expired')
      const expiredAccept = await anonInvite.post(`/api/public/invitations/${expiredToken}/accept`, { email: expiredEmail, password: 'ExpiredPass123!' })
      eq('expired invitation cannot be accepted', expiredAccept.status, 410)
      eq('expired invitation cannot log in', (await anonInvite.post('/api/auth/login', { email: expiredEmail, password: 'ExpiredPass123!' })).status, 401)
      const expiredRow = (await ownerA.get('/api/team/invitations')).data.items.find((i) => i.id === expiredInviteRes.data.invitation.id)
      eq('expired invitation listed with Expired status', expiredRow?.status, 'Expired')
    } catch (error) {
      ok('expiry test could update local D1 state', false, String(error?.message ?? error))
    }

    // Test 10: Existing account can accept an invitation without a duplicate account.
    const existingEmail = `existing.member.${stamp}@example.com`
    const existingRes = await ownerA.post('/api/team', { name: 'Eddie Existing', email: existingEmail, password: 'ExistingPass123!', role: 'MANAGER' })
    eq('existing manager created for re-invite test', existingRes.status, 201)
    eq('existing manager deactivated before invite', (await ownerA.patch(`/api/team/${existingRes.data.id}`, { active: false })).status, 200)
    await clearMail()
    const existingInviteRes = await ownerA.post('/api/team/invitations', { email: existingEmail, role: 'TECHNICIAN' })
    eq('owner can invite a deactivated existing account', existingInviteRes.status, 201, JSON.stringify(existingInviteRes.data))
    const existingToken = tokenFromMessage((await mail('/messages')).messages[0])
    const existingView = await anonInvite.get(`/api/public/invitations/${existingToken}`)
    eq('public invitation flags an existing account', existingView.data?.existingAccount, true)
    const existingWrongPw = await anonInvite.post(`/api/public/invitations/${existingToken}/accept`, { email: existingEmail, password: 'WrongExistingPass!' })
    eq('existing account acceptance requires its real password', existingWrongPw.status, 401)
    const invExisting = new Client('existingAccount')
    const existingAccept = await invExisting.post(`/api/public/invitations/${existingToken}/accept`, { email: existingEmail, password: 'ExistingPass123!' })
    eq('existing account accepts invitation with its own password', existingAccept.status, 200, JSON.stringify(existingAccept.data))
    eq('existing account keeps the same user id', existingAccept.data?.user?.id, existingRes.data.id)
    eq('existing account gets invited role on server', existingAccept.data?.role, 'TECHNICIAN')
    const existingMe = (await invExisting.get('/api/auth/me')).data
    eq('existing account keeps the same business', existingMe?.user?.businessId, bidA)
    ok('existing account linked to a technician profile', Boolean(existingMe?.user?.technicianId))
    const teamAfterExisting = (await ownerA.get('/api/settings')).data.team
    eq('existing account is not duplicated in team list', teamAfterExisting.filter((m) => m.email === existingEmail).length, 1)

    // Test 14: Resend failure does not show a false success message or change the invitation.
    await clearMail()
    const failEmail = `bounce.fail.${stamp}@example.com`
    const failRes = await ownerA.post('/api/team/invitations', { email: failEmail, role: 'MANAGER' })
    eq('Resend failure on create returns 502', failRes.status, 502, JSON.stringify(failRes.data))
    eq('Resend failure on create returns failure code', failRes.data?.code, 'email_send_failed')
    ok('Resend failure on create reports the email was not sent', /not/i.test(String(failRes.data?.error ?? '')) && /sent|changed/i.test(String(failRes.data?.error ?? '')))
    const failList = (await ownerA.get('/api/team/invitations')).data.items
    ok('Resend failure on create leaves no invitation row', !failList.some((i) => i.email === failEmail))
    await mail('/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fail: true }) })
    const resendFail = await ownerA.post(`/api/team/invitations/${revokeInviteId}/resend`, {})
    eq('Resend failure on resend returns 502', resendFail.status, 502, JSON.stringify(resendFail.data))
    eq('Resend failure on resend returns failure code', resendFail.data?.code, 'email_send_failed')
    await mail('/mode', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fail: false }) })
    const afterResendFail = (await ownerA.get('/api/team/invitations')).data.items.find((i) => i.id === revokeInviteId)
    eq('failed resend keeps invitation Pending', afterResendFail?.status, 'Pending')
    eq('failed resend does not increment resend count', afterResendFail?.resentCount, 1)
    eq('failed resend keeps the previous token valid', (await anonInvite.get(`/api/public/invitations/${newRevokeToken}`)).status, 200)
  }

  console.log(results.join('\n'))
  console.log(`\nSUMMARY: ${results.filter((r) => r.startsWith('PASS')).length} passed, ${failed} failed, ${results.filter((r) => r.startsWith('SKIP')).length} skipped`)
  if (failed) process.exitCode = 1
}

main().catch((err) => {
  console.error('SMOKE RUNNER ERROR:', err)
  console.log(results.join('\n'))
  process.exitCode = 1
})
