import { useMemo, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Loader2 } from 'lucide-react'

import type { CalendarJob, Technician } from '../../shared/types'
import { api, ApiError, errorMessage, type ScheduleConflict } from '../api'
import { formatDate, formatDuration, formatTime, formatTimeRange } from '../format'
import { DemoBadge, Field, InlineError, Modal, StatusBadge, useToast } from '../ui'

export function RescheduleModal({ job, onClose, onSaved }: { job: CalendarJob; onClose: () => void; onSaved?: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [form, setForm] = useState({
    technicianId: job.technicianId ?? '',
    scheduledDate: job.scheduledDate,
    startTime: job.startTime,
    estimatedDurationMinutes: String(job.estimatedDurationMinutes),
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<ScheduleConflict[] | null>(null)
  const [busy, setBusy] = useState(false)

  const technicians = useQuery({ queryKey: ['technicians'], queryFn: () => api<{ items: Technician[] }>('/technicians') })
  const options = useMemo(() => {
    const active = (technicians.data?.items ?? []).filter((t) => t.employmentStatus === 'Active')
    if (job.technicianId && !active.some((t) => t.id === job.technicianId)) {
      const current = (technicians.data?.items ?? []).find((t) => t.id === job.technicianId)
      if (current) return [...active, current]
    }
    return active
  }, [technicians.data, job.technicianId])

  const locked = job.status === 'Completed' || job.status === 'Cancelled'

  const set = (key: keyof typeof form, value: string) => {
    setForm((f) => ({ ...f, [key]: value }))
    if (conflicts) setConflicts(null)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (!form.scheduledDate) next.scheduledDate = 'Choose a date.'
    if (!form.startTime) next.startTime = 'Choose a start time.'
    const duration = Number(form.estimatedDurationMinutes)
    if (!Number.isInteger(duration) || duration < 15 || duration > 720) next.estimatedDurationMinutes = 'Enter a duration between 15 and 720 minutes.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api(`/jobs/${job.id}`, {
        method: 'PATCH',
        body: {
          technicianId: form.technicianId || null,
          scheduledDate: form.scheduledDate,
          startTime: form.startTime,
          estimatedDurationMinutes: duration,
          ...(conflicts ? { overrideConflict: true } : {}),
        },
      })
      queryClient.invalidateQueries()
      toast.push(`${job.jobNumber} rescheduled to ${formatDate(form.scheduledDate)} at ${formatTime(form.startTime)}.`)
      onSaved?.()
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'schedule_conflict') {
        setConflicts(err.conflicts ?? [])
      } else {
        if (err instanceof ApiError && err.fields) setFields(err.fields)
        setError(errorMessage(err))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={`${job.jobNumber} · ${job.title}`}
      description={`${job.customerName}${job.technicianName ? ` · ${job.technicianName}` : ''}`}
      onClose={onClose}
      size="md"
      footer={
        <>
          <Link to={`/app/jobs/${job.id}`} className="btn btn-ghost" onClick={onClose}>Open full job</Link>
          <span className="footer-spacer" />
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Close</button>
          {!locked ? (
            <button type="submit" form="reschedule-form" className={`btn ${conflicts ? 'btn-warning' : 'btn-primary'}`} disabled={busy}>
              {busy ? <Loader2 size={16} className="spin" /> : null}
              {conflicts ? 'Save anyway' : 'Reschedule job'}
            </button>
          ) : null}
        </>
      }
    >
      <div className="reschedule-summary">
        <div><span>Current schedule</span><strong>{formatDate(job.scheduledDate, { weekday: 'short', month: 'short', day: 'numeric' })} · {formatTimeRange(job.startTime, job.estimatedDurationMinutes)}</strong></div>
        <div><span>Status</span><StatusBadge status={job.status} /> <DemoBadge show={job.isDemo} /></div>
      </div>
      {locked ? (
        <div className="notice notice-info">
          <div>
            <strong>This job is {job.status.toLowerCase()}</strong>
            <p>Completed and cancelled jobs cannot be rescheduled. Open the full job to change its status first.</p>
          </div>
        </div>
      ) : (
        <form id="reschedule-form" onSubmit={submit} className="form-stack" noValidate>
          <InlineError message={error} />
          {conflicts ? (
            <div className="conflict-box" role="alert">
              <div className="conflict-head">
                <AlertTriangle size={18} />
                <div>
                  <strong>Schedule conflict</strong>
                  <p>This technician already has another job at that time. Choose a different time or technician, or save anyway.</p>
                </div>
              </div>
              <ul>
                {conflicts.map((c) => (
                  <li key={c.id}><strong>{c.jobNumber}</strong> · {c.title} · {formatTime(c.startTime)} – {formatTime(c.endTime)}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <Field label="Technician" error={fields.technicianId} hint="Inactive technicians cannot take new assignments.">
            <select value={form.technicianId} onChange={(e) => set('technicianId', e.target.value)}>
              <option value="">Unassigned</option>
              {options.map((t) => <option key={t.id} value={t.id}>{t.fullName}{t.employmentStatus === 'Inactive' ? ' (inactive)' : ''}</option>)}
            </select>
          </Field>
          <div className="form-grid-2">
            <Field label="Date" error={fields.scheduledDate} required>
              <input type="date" value={form.scheduledDate} onChange={(e) => set('scheduledDate', e.target.value)} />
            </Field>
            <Field label="Start time" error={fields.startTime} required>
              <input type="time" value={form.startTime} onChange={(e) => set('startTime', e.target.value)} />
            </Field>
          </div>
          <Field label="Estimated duration (minutes)" error={fields.estimatedDurationMinutes} hint={`Currently ${formatDuration(job.estimatedDurationMinutes)}.`} required>
            <input type="number" min={15} max={720} step={15} value={form.estimatedDurationMinutes} onChange={(e) => set('estimatedDurationMinutes', e.target.value)} />
          </Field>
        </form>
      )}
    </Modal>
  )
}
