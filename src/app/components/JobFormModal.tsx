import { useMemo, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Loader2 } from 'lucide-react'

import { JOB_PRIORITIES, JOB_STATUSES, type Job, type Technician } from '../../shared/types'
import { api, ApiError, errorMessage, type ScheduleConflict } from '../api'
import { useAuth } from '../auth'
import { centsToInput, formatTime } from '../format'
import { Field, InlineError, Modal, useToast } from '../ui'
import { PriceBreakdownFields, makePricingDraft, pricingPayload, validatePricingDraft, type PricingDraft } from './FinanceModals'

interface CustomerOption {
  id: string
  name: string
  companyName: string | null
  serviceAddress: string | null
  email: string | null
  phone: string | null
}

export function JobFormModal({
  job,
  defaultDate,
  defaultCustomerId,
  onClose,
  onSaved,
}: {
  job?: Job | null
  defaultDate?: string
  defaultCustomerId?: string
  onClose: () => void
  onSaved?: (job: Job) => void
}) {
  const { me } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [form, setForm] = useState({
    title: job?.title ?? '',
    customerId: job?.customerId ?? defaultCustomerId ?? '',
    serviceAddress: job?.serviceAddress ?? '',
    description: job?.description ?? '',
    technicianId: job?.technicianId ?? '',
    scheduledDate: job?.scheduledDate ?? defaultDate ?? me!.today,
    startTime: job?.startTime ?? '09:00',
    estimatedDurationMinutes: String(job?.estimatedDurationMinutes ?? me!.settings?.defaultJobDurationMinutes ?? 60),
    priority: job?.priority ?? me!.settings?.defaultPriority ?? 'Medium',
    status: job?.status ?? 'Scheduled',
    internalNotes: job?.internalNotes ?? '',
  })
  const [pricing, setPricing] = useState<PricingDraft>(() => makePricingDraft({
    service: job?.serviceChargeCents ? centsToInput(job.serviceChargeCents) : '',
    labour: job?.labourChargeCents ? centsToInput(job.labourChargeCents) : '',
    parts: job?.partsCostCents ? centsToInput(job.partsCostCents) : '',
    additional: job?.additionalChargeCents ? centsToInput(job.additionalChargeCents) : '',
    discount: job?.discountCents ? centsToInput(job.discountCents) : '',
    taxRate: String(job?.taxRatePercent ?? me!.settings?.taxRatePercent ?? 0),
    items: job?.costItems?.length ? job.costItems.map((i) => ({ key: `ci-${Math.random()}`, description: i.description, quantity: String(i.quantity), unitPrice: centsToInput(i.unitPriceCents) })) : undefined,
  }))
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [conflicts, setConflicts] = useState<ScheduleConflict[] | null>(null)
  const [busy, setBusy] = useState(false)

  const customers = useQuery({ queryKey: ['customer-options'], queryFn: () => api<{ items: CustomerOption[] }>('/customers/options') })
  const technicians = useQuery({ queryKey: ['technicians'], queryFn: () => api<{ items: Technician[] }>('/technicians') })

  const techOptions = useMemo(() => {
    const active = (technicians.data?.items ?? []).filter((t) => t.employmentStatus === 'Active')
    if (job?.technicianId && !active.some((t) => t.id === job.technicianId)) {
      const current = (technicians.data?.items ?? []).find((t) => t.id === job.technicianId)
      if (current) return [...active, current]
    }
    return active
  }, [technicians.data, job])

  const techIsInactive = (id: string) => {
    const match = (technicians.data?.items ?? []).find((t) => t.id === id)
    return match?.employmentStatus === 'Inactive'
  }

  const set = (key: keyof typeof form, value: string) => {
    setForm((f) => ({ ...f, [key]: value }))
    if (conflicts) setConflicts(null)
  }

  const changeCustomer = (customerId: string) => {
    const match = customers.data?.items.find((c) => c.id === customerId)
    setForm((f) => ({
      ...f,
      customerId,
      serviceAddress: !job || !f.serviceAddress ? (match?.serviceAddress ?? '') : f.serviceAddress,
    }))
    if (conflicts) setConflicts(null)
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (form.title.trim().length < 3) next.title = 'Enter a short job title (at least 3 characters).'
    if (!form.customerId) next.customerId = 'Choose a customer.'
    if (!form.serviceAddress.trim()) next.serviceAddress = 'Enter the service address.'
    if (!form.scheduledDate) next.scheduledDate = 'Choose a date.'
    if (!form.startTime) next.startTime = 'Choose a start time.'
    const duration = Number(form.estimatedDurationMinutes)
    if (!Number.isInteger(duration) || duration < 15 || duration > 720) next.estimatedDurationMinutes = 'Enter a duration between 15 and 720 minutes.'
    const { errors: pricingErrors } = validatePricingDraft(pricing)
    Object.assign(next, pricingErrors)
    setFields(next)
    if (Object.keys(next).length) return

    const payload: Record<string, unknown> = {
      ...pricingPayload(pricing),
      title: form.title.trim(),
      customerId: form.customerId,
      serviceAddress: form.serviceAddress.trim(),
      description: form.description,
      technicianId: form.technicianId || null,
      scheduledDate: form.scheduledDate,
      startTime: form.startTime,
      estimatedDurationMinutes: duration,
      priority: form.priority,
      status: form.status,
      internalNotes: form.internalNotes,
    }
    if (conflicts) payload.overrideConflict = true
    setBusy(true)
    try {
      const saved = job
        ? (await api<{ job: Job }>(`/jobs/${job.id}`, { method: 'PATCH', body: payload })).job
        : (await api<{ job: Job }>('/jobs', { method: 'POST', body: payload })).job
      queryClient.invalidateQueries()
      toast.push(job ? `${saved.jobNumber} updated.` : `${saved.jobNumber} created.`)
      onSaved?.(saved)
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.code === 'schedule_conflict') {
        setConflicts(err.conflicts ?? [])
        setError(null)
      } else {
        if (err instanceof ApiError && err.fields) {
          const map: Record<string, string> = { serviceChargeCents: 'service', labourChargeCents: 'labour', partsCostCents: 'parts', additionalChargeCents: 'additional', taxRatePercent: 'taxRate', discountCents: 'discount' }
          const mapped: Record<string, string> = { ...err.fields }
          for (const [serverKey, clientKey] of Object.entries(map)) if (err.fields[serverKey]) mapped[clientKey] = err.fields[serverKey]
          setFields(mapped)
        }
        setError(errorMessage(err))
      }
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={job ? `Edit ${job.jobNumber}` : 'Create job'}
      description={job ? 'Change job details, schedule or assignment.' : 'Book a job for a customer and assign it to an active technician.'}
      onClose={onClose}
      size="xl"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          {conflicts ? (
            <button type="button" className="btn btn-secondary" onClick={() => setConflicts(null)} disabled={busy}>
              Pick another time
            </button>
          ) : null}
          <button type="submit" form="job-form" className={`btn ${conflicts ? 'btn-warning' : 'btn-primary'}`} disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : null}
            {conflicts ? 'Save anyway' : job ? 'Save changes' : 'Create job'}
          </button>
        </>
      }
    >
      <form id="job-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        {conflicts ? (
          <div className="conflict-box" role="alert">
            <div className="conflict-head">
              <AlertTriangle size={18} />
              <div>
                <strong>Schedule conflict</strong>
                <p>This technician already has another job during the selected time. Change the time or technician, or choose Save anyway.</p>
              </div>
            </div>
            <ul>
              {conflicts.map((c) => (
                <li key={c.id}>
                  <strong>{c.jobNumber}</strong> · {c.title} · {formatTime(c.startTime)} – {formatTime(c.endTime)}
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="form-section-title">Job details</div>
        <Field label="Job title" error={fields.title} required>
          <input value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Kitchen sink leak repair" autoFocus />
        </Field>
        <div className="form-grid-2">
          <Field label="Customer" error={fields.customerId} required>
            <select value={form.customerId} onChange={(e) => changeCustomer(e.target.value)}>
              <option value="">Select a customer</option>
              {customers.data?.items.map((c) => (
                <option key={c.id} value={c.id}>{c.name}{c.companyName ? ` — ${c.companyName}` : ''}</option>
              ))}
            </select>
          </Field>
          <Field label="Service address" error={fields.serviceAddress} required>
            <input value={form.serviceAddress} onChange={(e) => set('serviceAddress', e.target.value)} placeholder="Where the work happens" />
          </Field>
        </div>
        <Field label="Description" error={fields.description}>
          <textarea rows={3} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="What needs to be done? Include anything the technician should know before arriving." />
        </Field>

        <div className="form-section-title">Assignment and schedule</div>
        <div className="form-grid-3">
          <Field label="Assigned technician" error={fields.technicianId} hint={techOptions.length === 0 ? 'No active technicians yet.' : undefined}>
            <select value={form.technicianId} onChange={(e) => set('technicianId', e.target.value)}>
              <option value="">Unassigned</option>
              {techOptions.map((t) => (
                <option key={t.id} value={t.id}>{t.fullName}{t.employmentStatus === 'Inactive' ? ' (inactive)' : ''}</option>
              ))}
            </select>
          </Field>
          <Field label="Scheduled date" error={fields.scheduledDate} required>
            <input type="date" value={form.scheduledDate} onChange={(e) => set('scheduledDate', e.target.value)} />
          </Field>
          <Field label="Start time" error={fields.startTime} required>
            <input type="time" value={form.startTime} onChange={(e) => set('startTime', e.target.value)} />
          </Field>
        </div>
        {form.technicianId && techIsInactive(form.technicianId) && job?.technicianId === form.technicianId ? (
          <p className="field-hint">This technician is inactive. You can keep the existing assignment, but new assignments need an active technician.</p>
        ) : null}
        <div className="form-grid-3">
          <Field label="Estimated duration (minutes)" error={fields.estimatedDurationMinutes} required>
            <input type="number" min={15} max={720} step={15} value={form.estimatedDurationMinutes} onChange={(e) => set('estimatedDurationMinutes', e.target.value)} />
          </Field>
          <Field label="Priority" error={fields.priority}>
            <select value={form.priority} onChange={(e) => set('priority', e.target.value)}>
              {JOB_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
            </select>
          </Field>
          <Field label="Status" error={fields.status}>
            <select value={form.status} onChange={(e) => set('status', e.target.value)}>
              {JOB_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-section-title">Price breakdown</div>
        <PriceBreakdownFields value={pricing} onChange={setPricing} currency={me!.business.currency} taxLabel={me!.settings?.taxLabel ?? 'Tax'} errors={fields} />
        <Field label="Internal notes" error={fields.internalNotes} hint="Visible to the office team only. Technicians do not see these notes.">
          <textarea rows={2} value={form.internalNotes} onChange={(e) => set('internalNotes', e.target.value)} placeholder="Private notes for the office" />
        </Field>
      </form>
    </Modal>
  )
}
