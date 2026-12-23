import { useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronLeft, ChevronRight, Plus } from 'lucide-react'

import { JOB_STATUSES, type CalendarJob, type Technician } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { RescheduleModal } from '../components/RescheduleModal'
import {
  addDays,
  formatDate,
  formatDateShort,
  formatDuration,
  formatLongDate,
  formatTime,
  formatWeekday,
  parseDateStr,
  slugStatus,
  startOfMonth,
  startOfWeek,
  toDateStr,
} from '../format'
import { DemoBadge, EmptyState, ErrorState, PageHeader, PageLoader, StatusBadge } from '../ui'

type CalView = 'month' | 'week' | 'day'

function rangeFor(view: CalView, anchor: string): { start: string; end: string } {
  if (view === 'day') return { start: anchor, end: anchor }
  if (view === 'week') {
    const start = startOfWeek(anchor)
    return { start, end: addDays(start, 6) }
  }
  const start = startOfWeek(startOfMonth(anchor))
  return { start, end: addDays(start, 41) }
}

function shiftAnchor(view: CalView, anchor: string, direction: number): string {
  if (view === 'day') return addDays(anchor, direction)
  if (view === 'week') return addDays(anchor, direction * 7)
  const dt = parseDateStr(startOfMonth(anchor))
  dt.setUTCMonth(dt.getUTCMonth() + direction)
  return toDateStr(dt)
}

function rangeLabel(view: CalView, anchor: string): string {
  if (view === 'day') return formatLongDate(anchor)
  if (view === 'week') {
    const { start, end } = rangeFor('week', anchor)
    const sameYear = start.slice(0, 4) === end.slice(0, 4)
    return sameYear ? `${formatDateShort(start)} – ${formatDateShort(end)}, ${end.slice(0, 4)}` : `${formatDate(start, { month: 'short', day: 'numeric', year: 'numeric' })} – ${formatDate(end, { month: 'short', day: 'numeric', year: 'numeric' })}`
  }
  return formatDate(anchor, { month: 'long', year: 'numeric' })
}

function JobChip({ job, compact, onClick }: { job: CalendarJob; compact?: boolean; onClick: () => void }) {
  return (
    <button type="button" className={`cal-chip chip-${slugStatus(job.status)}`} onClick={onClick} title={`${formatTime(job.startTime)} · ${job.title} · ${job.customerName}${job.technicianName ? ` · ${job.technicianName}` : ''} · ${job.status}`}>
      <span className="cal-chip-top">
        <span className="cal-chip-time">{formatTime(job.startTime)}</span>
        {job.isDemo ? <span className="cal-chip-demo">Demo</span> : null}
      </span>
      <span className="cal-chip-title">{job.title}</span>
      {!compact ? <span className="cal-chip-meta">{job.customerName}{job.technicianName ? ` · ${job.technicianName}` : ''}</span> : null}
    </button>
  )
}

export function CalendarPage() {
  const { me } = useAuth()
  const navigate = useNavigate()
  const isStaff = me!.user.role !== 'TECHNICIAN'
  const today = me!.today
  const [view, setView] = useState<CalView>('month')
  const [anchor, setAnchor] = useState(today)
  const [technicianId, setTechnicianId] = useState('')
  const [status, setStatus] = useState('')
  const [rescheduleJob, setRescheduleJob] = useState<CalendarJob | null>(null)

  const { start, end } = rangeFor(view, anchor)
  const queryString = useMemo(() => {
    const qs = new URLSearchParams({ start, end })
    if (isStaff && technicianId) qs.set('technicianId', technicianId)
    if (status) qs.set('status', status)
    return qs.toString()
  }, [start, end, isStaff, technicianId, status])

  const calendar = useQuery({
    queryKey: ['calendar', queryString],
    queryFn: () => api<{ items: CalendarJob[] }>(`/jobs/calendar?${queryString}`),
  })
  const technicians = useQuery({
    queryKey: ['technicians'],
    queryFn: () => api<{ items: Technician[] }>('/technicians'),
    enabled: isStaff,
  })

  const byDate = useMemo(() => {
    const map = new Map<string, CalendarJob[]>()
    for (const job of calendar.data?.items ?? []) {
      const list = map.get(job.scheduledDate) ?? []
      list.push(job)
      map.set(job.scheduledDate, list)
    }
    return map
  }, [calendar.data])

  const onJobClick = (job: CalendarJob) => {
    if (isStaff) setRescheduleJob(job)
    else navigate(`/app/jobs/${job.id}`)
  }

  const monthStart = startOfMonth(anchor)
  const days = view === 'month' ? Array.from({ length: 42 }, (_, i) => addDays(start, i)) : view === 'week' ? Array.from({ length: 7 }, (_, i) => addDays(start, i)) : [anchor]
  const dayJobs = byDate.get(anchor) ?? []

  return (
    <div>
      <PageHeader
        eyebrow={isStaff ? 'Planning' : 'My schedule'}
        title={isStaff ? 'Calendar' : 'My schedule'}
        subtitle={isStaff ? 'See every technician’s work in one place. Click a job to reschedule it and check for overlaps.' : 'Your assigned jobs, shown on the calendar.'}
        actions={isStaff ? <Link to={`/app/jobs?new=1&date=${anchor}`} className="btn btn-primary"><Plus size={16} /> New job</Link> : undefined}
      />

      <div className="calendar-toolbar panel">
        <div className="cal-nav">
          <button type="button" className="icon-btn bordered" onClick={() => setAnchor(shiftAnchor(view, anchor, -1))} aria-label="Previous period"><ChevronLeft size={18} /></button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={() => setAnchor(today)}>Today</button>
          <button type="button" className="icon-btn bordered" onClick={() => setAnchor(shiftAnchor(view, anchor, 1))} aria-label="Next period"><ChevronRight size={18} /></button>
          <h2 className="cal-title">{rangeLabel(view, anchor)}</h2>
        </div>
        <div className="cal-controls">
          <div className="segmented" role="group" aria-label="Calendar view">
            {(['month', 'week', 'day'] as CalView[]).map((v) => (
              <button key={v} type="button" className={view === v ? 'active' : ''} onClick={() => setView(v)}>{v === 'month' ? 'Month' : v === 'week' ? 'Week' : 'Day'}</button>
            ))}
          </div>
          {isStaff ? (
            <select value={technicianId} onChange={(e) => setTechnicianId(e.target.value)} aria-label="Filter by technician">
              <option value="">All technicians</option>
              {technicians.data?.items.map((t) => <option key={t.id} value={t.id}>{t.fullName}{t.employmentStatus === 'Inactive' ? ' (inactive)' : ''}</option>)}
            </select>
          ) : null}
          <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by job status">
            <option value="">All statuses</option>
            {JOB_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
          </select>
        </div>
      </div>

      {calendar.isLoading ? (
        <div className="panel"><PageLoader label="Loading schedule…" /></div>
      ) : calendar.error ? (
        <ErrorState message={errorMessage(calendar.error)} onRetry={() => calendar.refetch()} />
      ) : view === 'month' ? (
        <div className="calendar-panel panel">
          <div className="month-grid">
            {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((d) => (
              <div className="month-head" key={d}>{d}</div>
            ))}
            {days.map((date) => {
              const jobs = byDate.get(date) ?? []
              const outside = date.slice(0, 7) !== monthStart.slice(0, 7)
              return (
                <div className={`month-cell ${outside ? 'outside' : ''} ${date === today ? 'today' : ''}`} key={date}>
                  <button type="button" className="month-daynum" onClick={() => { setAnchor(date); setView('day') }} aria-label={`Open ${formatLongDate(date)}`}>
                    {Number(date.slice(8, 10))}
                  </button>
                  <div className="month-jobs">
                    {jobs.slice(0, 2).map((job) => <JobChip key={job.id} job={job} compact onClick={() => onJobClick(job)} />)}
                    {jobs.length > 2 ? (
                      <button type="button" className="cal-more" onClick={() => { setAnchor(date); setView('day') }}>+{jobs.length - 2} more</button>
                    ) : null}
                  </div>
                </div>
              )
            })}
          </div>
          <div className="cal-legend">
            {JOB_STATUSES.map((s) => <span key={s}><i className={`legend-dot chip-${slugStatus(s)}`} />{s}</span>)}
          </div>
        </div>
      ) : view === 'week' ? (
        <div className="calendar-panel panel">
          <div className="week-scroll">
            <div className="week-grid">
              {days.map((date) => {
                const jobs = byDate.get(date) ?? []
                return (
                  <div className={`week-col ${date === today ? 'today' : ''}`} key={date}>
                    <button type="button" className="week-head" onClick={() => { setAnchor(date); setView('day') }}>
                      <span>{formatWeekday(date, { weekday: 'short' })}</span>
                      <strong>{Number(date.slice(8, 10))}</strong>
                      <small>{formatDate(date, { month: 'short' })}</small>
                    </button>
                    <div className="week-jobs">
                      {jobs.length === 0 ? <span className="week-empty">No jobs</span> : jobs.map((job) => (
                        <button type="button" className={`week-job chip-${slugStatus(job.status)}`} key={job.id} onClick={() => onJobClick(job)}>
                          <span className="week-job-time">{formatTime(job.startTime)} · {formatDuration(job.estimatedDurationMinutes)}</span>
                          <strong>{job.title} {job.isDemo ? <span className="cal-chip-demo">Demo</span> : null}</strong>
                          <span>{job.customerName}</span>
                          <span>{job.technicianName ?? 'Unassigned'}</span>
                          <StatusBadge status={job.status} />
                        </button>
                      ))}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        </div>
      ) : (
        <div className="panel day-view">
          <div className="panel-head">
            <div>
              <h2>{formatLongDate(anchor)}</h2>
              <p>{dayJobs.length === 0 ? 'No jobs scheduled.' : `${dayJobs.length} job${dayJobs.length === 1 ? '' : 's'} scheduled · total ${formatDuration(dayJobs.reduce((sum, j) => sum + j.estimatedDurationMinutes, 0))}`}</p>
            </div>
            <div className="segmented">
              <button type="button" onClick={() => { setAnchor(addDays(anchor, -1)) }}><ChevronLeft size={15} /> Prev day</button>
              <button type="button" onClick={() => { setAnchor(addDays(anchor, 1)) }}>Next day <ChevronRight size={15} /></button>
            </div>
          </div>
          {dayJobs.length === 0 ? (
            <EmptyState
              title="No jobs on this day"
              text={isStaff ? 'Create a job for this date or choose another day.' : 'Nothing assigned to you for this date.'}
              action={isStaff ? <Link to={`/app/jobs?new=1&date=${anchor}`} className="btn btn-primary btn-sm"><Plus size={15} /> New job on this date</Link> : undefined}
            />
          ) : (
            <div className="agenda-list">
              {dayJobs.map((job) => (
                <article className="agenda-item" key={job.id}>
                  <div className="agenda-time">
                    <strong>{formatTime(job.startTime)}</strong>
                    <span>{formatDuration(job.estimatedDurationMinutes)}</span>
                  </div>
                  <div className="agenda-info">
                    <div className="agenda-title"><strong>{job.title}</strong><DemoBadge show={job.isDemo} /></div>
                    <span>{job.jobNumber} · {job.customerName}</span>
                    <span>{job.technicianName ?? 'Unassigned'} · {job.priority} priority</span>
                  </div>
                  <StatusBadge status={job.status} />
                  <div className="agenda-actions">
                    {isStaff ? (
                      <>
                        <button type="button" className="btn btn-secondary btn-sm" onClick={() => onJobClick(job)}>Reschedule</button>
                        <Link to={`/app/jobs/${job.id}`} className="btn btn-ghost btn-sm">Open</Link>
                      </>
                    ) : (
                      <Link to={`/app/jobs/${job.id}`} className="btn btn-teal btn-sm">Open job</Link>
                    )}
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      )}

      {rescheduleJob ? <RescheduleModal job={rescheduleJob} onClose={() => setRescheduleJob(null)} /> : null}
    </div>
  )
}
