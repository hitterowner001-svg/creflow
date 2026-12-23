import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CalendarDays, Clock, Mail, Pencil, Phone, Power, Wrench } from 'lucide-react'

import { EARNING_METHODS, type EarningMethod, type Technician } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { TechnicianFormModal } from '../components/TechnicianFormModal'
import { centsToInput, formatDate, formatDuration, formatMoney, formatTime, inputToCents } from '../format'
import { Avatar, ConfirmDialog, DemoBadge, EmptyState, ErrorState, Field, InlineError, PageLoader, StatusBadge, useToast } from '../ui'

function EarningConfigSection({ tech }: { tech: Technician }) {
  const { me } = useAuth()
  const currency = me!.business.currency
  const queryClient = useQueryClient()
  const toast = useToast()
  const [form, setForm] = useState({
    method: (tech.earningMethod ?? 'FIXED') as EarningMethod,
    fixed: centsToInput(tech.earningFixedCents ?? 0),
    percent: String(tech.earningPercent ?? 0),
    custom: centsToInput(tech.earningCustomCents ?? 0),
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const save = async (event: React.FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    const fixedCents = inputToCents(form.fixed)
    const customCents = inputToCents(form.custom)
    const percent = Number(form.percent)
    if (fixedCents === null) next.fixed = 'Enter a valid amount.'
    if (customCents === null) next.custom = 'Enter a valid amount.'
    if (!Number.isFinite(percent) || percent < 0 || percent > 100) next.percent = 'Enter a percentage between 0 and 100.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api(`/earnings/config/${tech.id}`, { method: 'PATCH', body: { method: form.method, fixedCents: fixedCents ?? 0, percent, customCents: customCents ?? 0 } })
      await queryClient.invalidateQueries()
      toast.push(`Earning settings saved for ${tech.fullName}.`)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel side-panel">
      <h2 className="panel-title">Earning configuration</h2>
      <p className="field-hint" style={{ marginTop: 0 }}>Earnings are calculated on the server when a job is completed. Technician earnings never use the full customer invoice.</p>
      <form onSubmit={save} className="form-stack" noValidate>
        <InlineError message={error} />
        <Field label="Earning method" error={fields.method} required>
          <select value={form.method} onChange={(e) => setForm((f) => ({ ...f, method: e.target.value as EarningMethod }))}>
            {EARNING_METHODS.map((m) => <option key={m} value={m}>{m === 'FIXED' ? 'Fixed amount per completed job' : m === 'PERCENT' ? 'Percentage of labour charges' : 'Custom amount per job'}</option>)}
          </select>
        </Field>
        {form.method === 'FIXED' ? (
          <Field label={`Fixed amount per job (${currency})`} error={fields.fixed} required>
            <input inputMode="decimal" value={form.fixed} onChange={(e) => setForm((f) => ({ ...f, fixed: e.target.value }))} placeholder="0.00" />
          </Field>
        ) : null}
        {form.method === 'PERCENT' ? (
          <Field label="Percentage of labour charges (%)" error={fields.percent} required>
            <input type="number" min={0} max={100} step="0.01" value={form.percent} onChange={(e) => setForm((f) => ({ ...f, percent: e.target.value }))} />
          </Field>
        ) : null}
        {form.method === 'CUSTOM' ? (
          <Field label={`Custom earning amount per job (${currency})`} error={fields.custom} required hint="The owner can adjust each earning record on the Payouts page.">
            <input inputMode="decimal" value={form.custom} onChange={(e) => setForm((f) => ({ ...f, custom: e.target.value }))} placeholder="0.00" />
          </Field>
        ) : null}
        <div className="payment-summary">
          <div><span>Current rule</span><strong>{form.method === 'FIXED' ? formatMoney(inputToCents(form.fixed) ?? 0, currency) : form.method === 'PERCENT' ? `${Number(form.percent) || 0}% of labour` : formatMoney(inputToCents(form.custom) ?? 0, currency)}</strong></div>
        </div>
        <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>{busy ? 'Saving…' : 'Save earning settings'}</button>
      </form>
    </section>
  )
}

interface TechJob {
  id: string
  jobNumber: string
  title: string
  customerName: string
  scheduledDate: string
  startTime: string
  estimatedDurationMinutes: number
  priority: string
  status: string
  isDemo: boolean
}

interface TechDetailResponse {
  technician: Technician
  upcoming: TechJob[]
  completed: TechJob[]
  jobs: TechJob[]
}

export function TechnicianDetailPage() {
  const { me } = useAuth()
  const isOwner = me!.user.role === 'OWNER'
  const { id = '' } = useParams()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [editOpen, setEditOpen] = useState(false)
  const [toggleOpen, setToggleOpen] = useState(false)
  const [toggling, setToggling] = useState(false)
  const [toggleError, setToggleError] = useState<string | null>(null)

  const detail = useQuery({ queryKey: ['technician', id], queryFn: () => api<TechDetailResponse>(`/technicians/${id}`), enabled: Boolean(id) })

  if (detail.isLoading) return <PageLoader label="Loading technician…" />
  if (detail.error) {
    return (
      <div>
        <Link to="/app/technicians" className="back-link"><ArrowLeft size={16} /> Back to technicians</Link>
        <ErrorState message={errorMessage(detail.error)} onRetry={() => detail.refetch()} />
      </div>
    )
  }
  if (!detail.data) return null
  const { technician: t, upcoming, completed, jobs } = detail.data
  const otherJobs = jobs.filter((j) => !upcoming.some((u) => u.id === j.id) && !completed.some((c) => c.id === j.id))

  const confirmToggle = async () => {
    const nextStatus = t.employmentStatus === 'Active' ? 'Inactive' : 'Active'
    setToggling(true)
    setToggleError(null)
    try {
      await api(`/technicians/${t.id}`, { method: 'PATCH', body: { employmentStatus: nextStatus } })
      queryClient.invalidateQueries()
      toast.push(nextStatus === 'Inactive' ? `${t.fullName} deactivated.` : `${t.fullName} reactivated.`)
      setToggleOpen(false)
    } catch (error) {
      setToggleError(errorMessage(error))
    } finally {
      setToggling(false)
    }
  }

  const JobList = ({ rows, emptyTitle, emptyText }: { rows: TechJob[]; emptyTitle: string; emptyText: string }) => {
    if (rows.length === 0) return <EmptyState icon={<CalendarDays size={22} />} title={emptyTitle} text={emptyText} />
    return (
      <div className="schedule-list">
        {rows.map((job) => (
          <Link to={`/app/jobs/${job.id}`} className="schedule-item" key={job.id}>
            <div className="schedule-time">
              <strong>{formatDate(job.scheduledDate, { month: 'short', day: 'numeric' })}</strong>
              <span>{formatTime(job.startTime)} · {formatDuration(job.estimatedDurationMinutes)}</span>
            </div>
            <div className="schedule-info">
              <div className="schedule-title"><strong>{job.title}</strong><DemoBadge show={job.isDemo} /></div>
              <span>{job.customerName} · {job.jobNumber}</span>
              <span className="schedule-tech">{job.priority} priority</span>
            </div>
            <StatusBadge status={job.status} />
          </Link>
        ))}
      </div>
    )
  }

  return (
    <div>
      <Link to="/app/technicians" className="back-link"><ArrowLeft size={16} /> Back to technicians</Link>
      <div className="detail-top">
        <div className="tech-detail-id">
          <Avatar name={t.fullName} size="xl" />
          <div>
            <div className="detail-number">Technician <DemoBadge show={t.isDemo} /></div>
            <h1>{t.fullName}</h1>
            <div className="detail-badges">
              <StatusBadge status={t.employmentStatus} />
              {t.employmentStatus === 'Inactive' ? <span className="muted small">Cannot sign in or take new assignments</span> : null}
            </div>
          </div>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setEditOpen(true)}><Pencil size={16} /> Edit technician</button>
          {isOwner ? (
            <button type="button" className={`btn ${t.employmentStatus === 'Active' ? 'btn-danger-outline' : 'btn-teal'}`} onClick={() => { setToggleError(null); setToggleOpen(true) }}>
              <Power size={16} /> {t.employmentStatus === 'Active' ? 'Deactivate' : 'Reactivate'}
            </button>
          ) : null}
        </div>
      </div>

      <div className="metrics-grid">
        <div className="metric-card metric-primary"><div className="metric-top"><span className="metric-label">Active jobs</span></div><div className="metric-value">{t.activeJobs ?? 0}</div><div className="metric-hint">New, scheduled or in progress</div></div>
        <div className="metric-card"><div className="metric-top"><span className="metric-label">Upcoming jobs</span></div><div className="metric-value">{t.upcomingJobs ?? 0}</div><div className="metric-hint">Scheduled from today onward</div></div>
        <div className="metric-card metric-teal"><div className="metric-top"><span className="metric-label">Completed jobs</span></div><div className="metric-value">{t.completedJobs ?? 0}</div><div className="metric-hint">All time</div></div>
        <div className="metric-card"><div className="metric-top"><span className="metric-label">Total jobs</span></div><div className="metric-value">{t.totalJobs ?? 0}</div><div className="metric-hint">Full job history</div></div>
      </div>

      <div className="detail-grid">
        <div className="detail-main">
          <section className="panel">
            <div className="panel-head">
              <div><h2>Upcoming schedule</h2><p>Assigned jobs from today onward, in time order.</p></div>
            </div>
            <JobList rows={upcoming} emptyTitle="No upcoming jobs" emptyText="Assign an active job to this technician from the Jobs page and it will appear here." />
          </section>
          <section className="panel">
            <div className="panel-head">
              <div><h2>Completed jobs</h2><p>Finished work assigned to this technician.</p></div>
            </div>
            <JobList rows={completed} emptyTitle="No completed jobs yet" emptyText="Completed jobs will be listed here." />
          </section>
          {otherJobs.length > 0 ? (
            <section className="panel">
              <div className="panel-head">
                <div><h2>Cancelled or past-due jobs</h2><p>Jobs outside the upcoming and completed lists.</p></div>
              </div>
              <JobList rows={otherJobs} emptyTitle="No other jobs" emptyText="" />
            </section>
          ) : null}
        </div>

        <aside className="detail-side">
          {isOwner ? <EarningConfigSection key={`${t.id}-${t.earningMethod}-${t.earningFixedCents}-${t.earningPercent}-${t.earningCustomCents}`} tech={t} /> : null}
          {isOwner ? (
            <section className="panel side-panel">
              <h2 className="panel-title">Earnings and payouts</h2>
              <p className="field-hint" style={{ marginTop: 0 }}>Review unpaid earnings and record payouts on the Technician payouts page.</p>
              <Link to="/app/payouts" className="btn btn-secondary btn-sm">Open payouts</Link>
            </section>
          ) : null}
          <section className="panel side-panel">
            <h2 className="panel-title">Profile</h2>
            <ul className="contact-side">
              <li><Mail size={16} /><div><span>Email (login)</span><a href={`mailto:${t.email}`} className="text-link">{t.email}</a></div></li>
              <li><Phone size={16} /><div><span>Phone</span>{t.phone ? <a href={`tel:${t.phone}`} className="text-link">{t.phone}</a> : <strong className="muted">Not added</strong>}</div></li>
              <li><Wrench size={16} /><div><span>Skills</span></div></li>
            </ul>
            <div className="skill-pills" style={{ marginTop: 0 }}>
              {t.skills.length ? t.skills.map((s) => <span className="pill" key={s}>{s}</span>) : <span className="muted small">No skills listed</span>}
            </div>
            <ul className="contact-side" style={{ marginTop: 18 }}>
              <li><Clock size={16} /><div><span>Availability</span><strong>{t.availability || 'Not set'}</strong></div></li>
              <li><CalendarDays size={16} /><div><span>Added to CrewFlow</span><strong>{formatDate(new Date(t.createdAt).toISOString().slice(0, 10))}</strong></div></li>
            </ul>
            {t.employmentStatus === 'Inactive' ? (
              <div className="notice notice-info" style={{ marginTop: 16 }}>
                <div><strong>Inactive technician</strong><p>Inactive technicians cannot sign in and cannot be assigned new jobs. Existing jobs keep their history.</p></div>
              </div>
            ) : null}
          </section>
        </aside>
      </div>

      {editOpen ? <TechnicianFormModal technician={t} isOwner={isOwner} onClose={() => setEditOpen(false)} /> : null}
      {toggleOpen ? (
        <ConfirmDialog
          title={t.employmentStatus === 'Active' ? `Deactivate ${t.fullName}?` : `Reactivate ${t.fullName}?`}
          message={
            t.employmentStatus === 'Active'
              ? 'They will be signed out everywhere and cannot sign in or be assigned new jobs. Existing jobs stay linked to them, and you can reactivate them later.'
              : 'They will be able to sign in again and can be assigned new jobs.'
          }
          confirmLabel={t.employmentStatus === 'Active' ? 'Deactivate technician' : 'Reactivate technician'}
          tone={t.employmentStatus === 'Active' ? 'danger' : 'primary'}
          busy={toggling}
          error={toggleError}
          onConfirm={confirmToggle}
          onClose={() => { if (!toggling) setToggleOpen(false) }}
        />
      ) : null}
    </div>
  )
}
