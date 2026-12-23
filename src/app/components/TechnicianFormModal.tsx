import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

import type { Technician } from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { Field, InlineError, Modal, useToast } from '../ui'

export function TechnicianFormModal({ technician, isOwner, onClose, onSaved }: { technician?: Technician | null; isOwner: boolean; onClose: () => void; onSaved?: (id: string) => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [form, setForm] = useState({
    fullName: technician?.fullName ?? '',
    email: technician?.email ?? '',
    phone: technician?.phone ?? '',
    skills: technician?.skills.join(', ') ?? '',
    availability: technician?.availability ?? '',
    employmentStatus: technician?.employmentStatus ?? 'Active',
    password: '',
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (form.fullName.trim().length < 2) next.fullName = 'Enter the technician’s full name.'
    if (isOwner && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.'
    if (isOwner && !technician && form.password.length < 8) next.password = 'Set a password of at least 8 characters so the technician can sign in.'
    if (isOwner && technician && form.password && (form.password.length < 8 || form.password.length > 128)) next.password = 'Password must be between 8 and 128 characters.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    const payload: Record<string, unknown> = {
      fullName: form.fullName.trim(),
      phone: form.phone,
      skills: form.skills.split(',').map((s) => s.trim()).filter(Boolean),
      availability: form.availability,
    }
    if (isOwner) {
      payload.email = form.email.trim().toLowerCase()
      payload.employmentStatus = form.employmentStatus
      if (form.password) payload.password = form.password
    }
    try {
      if (technician) {
        await api(`/technicians/${technician.id}`, { method: 'PATCH', body: payload })
        queryClient.invalidateQueries()
        toast.push('Technician updated.')
        onSaved?.(technician.id)
      } else {
        const res = await api<{ id: string }>('/technicians', { method: 'POST', body: payload })
        queryClient.invalidateQueries()
        toast.push('Technician added. They can now sign in with the email and password you set.')
        onSaved?.(res.id)
      }
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={technician ? 'Edit technician' : 'Add technician'}
      description={technician ? 'Update profile, skills, availability or access.' : 'Adding a technician also creates their login account.'}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="technician-form" className="btn btn-primary" disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : null}
            {technician ? 'Save changes' : 'Add technician'}
          </button>
        </>
      }
    >
      <form id="technician-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <div className="form-grid-2">
          <Field label="Full name" error={fields.fullName} required>
            <input value={form.fullName} onChange={(e) => set('fullName', e.target.value)} autoFocus />
          </Field>
          <Field label="Email (login)" error={fields.email} hint={!isOwner ? 'Only the business owner can change the login email.' : undefined} required>
            <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} autoComplete="off" disabled={!isOwner} />
          </Field>
        </div>
        <div className="form-grid-2">
          <Field label="Phone" error={fields.phone}>
            <input value={form.phone} onChange={(e) => set('phone', e.target.value)} />
          </Field>
          <Field label="Employment status" error={fields.employmentStatus} hint={!isOwner ? 'Only the business owner can activate or deactivate a technician account.' : undefined}>
            <select value={form.employmentStatus} onChange={(e) => set('employmentStatus', e.target.value)} disabled={!isOwner}>
              <option value="Active">Active — can be assigned jobs</option>
              <option value="Inactive">Inactive — cannot be assigned new jobs</option>
            </select>
          </Field>
        </div>
        <Field label="Skills" error={fields.skills} hint="Separate skills with commas, e.g. Plumbing, Water heaters, Drain cleaning.">
          <input value={form.skills} onChange={(e) => set('skills', e.target.value)} placeholder="Plumbing, Drain cleaning" />
        </Field>
        <Field label="Availability" error={fields.availability} hint="Shown on the technician profile, e.g. Mon–Fri, 08:00–17:00.">
          <input value={form.availability} onChange={(e) => set('availability', e.target.value)} placeholder="Mon–Fri, 08:00–17:00" />
        </Field>
        {isOwner ? (
          <Field
            label={technician ? 'Reset password (optional)' : 'Login password'}
            error={fields.password}
            hint={technician ? 'Leave blank to keep the current password. Changing it signs the technician out everywhere.' : 'At least 8 characters. Share it with the technician so they can sign in.'}
            required={!technician}
          >
            <input type="password" value={form.password} onChange={(e) => set('password', e.target.value)} autoComplete="new-password" placeholder={technician ? 'Leave blank to keep current password' : 'At least 8 characters'} />
          </Field>
        ) : null}
      </form>
    </Modal>
  )
}
