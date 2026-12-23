import { useState, type FormEvent } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

import type { Customer } from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { Field, InlineError, Modal, useToast } from '../ui'

export function CustomerFormModal({ customer, onClose, onSaved }: { customer?: Customer | null; onClose: () => void; onSaved?: (customer: Customer) => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [form, setForm] = useState({
    firstName: customer?.firstName ?? '',
    lastName: customer?.lastName ?? '',
    companyName: customer?.companyName ?? '',
    phone: customer?.phone ?? '',
    email: customer?.email ?? '',
    billingAddress: customer?.billingAddress ?? '',
    serviceAddress: customer?.serviceAddress ?? '',
    notes: customer?.notes ?? '',
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (!form.firstName.trim()) next.firstName = 'First name is required.'
    if (!form.lastName.trim()) next.lastName = 'Last name is required.'
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address or leave it blank.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      if (customer) {
        const res = await api<{ customer: Customer }>(`/customers/${customer.id}`, { method: 'PATCH', body: form })
        queryClient.invalidateQueries()
        toast.push('Customer updated.')
        onSaved?.(res.customer)
      } else {
        const res = await api<{ customer: Customer }>('/customers', { method: 'POST', body: form })
        queryClient.invalidateQueries()
        toast.push('Customer added.')
        onSaved?.(res.customer)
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
      title={customer ? 'Edit customer' : 'Add customer'}
      description={customer ? 'Update contact and address details.' : 'Add a customer so you can create jobs, estimates and invoices for them.'}
      onClose={onClose}
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="customer-form" className="btn btn-primary" disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : null}
            {customer ? 'Save changes' : 'Add customer'}
          </button>
        </>
      }
    >
      <form id="customer-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <div className="form-grid-2">
          <Field label="First name" error={fields.firstName} required>
            <input value={form.firstName} onChange={(e) => set('firstName', e.target.value)} autoFocus />
          </Field>
          <Field label="Last name" error={fields.lastName} required>
            <input value={form.lastName} onChange={(e) => set('lastName', e.target.value)} />
          </Field>
        </div>
        <Field label="Company name" error={fields.companyName}>
          <input value={form.companyName} onChange={(e) => set('companyName', e.target.value)} placeholder="Optional" />
        </Field>
        <div className="form-grid-2">
          <Field label="Phone" error={fields.phone}>
            <input value={form.phone} onChange={(e) => set('phone', e.target.value)} placeholder="Phone number" />
          </Field>
          <Field label="Email" error={fields.email}>
            <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="name@example.com" />
          </Field>
        </div>
        <Field label="Billing address" error={fields.billingAddress}>
          <textarea rows={2} value={form.billingAddress} onChange={(e) => set('billingAddress', e.target.value)} />
        </Field>
        <Field label="Service address" error={fields.serviceAddress} hint="Used as the default address when you create a job for this customer.">
          <textarea rows={2} value={form.serviceAddress} onChange={(e) => set('serviceAddress', e.target.value)} />
        </Field>
        <Field label="Notes" error={fields.notes}>
          <textarea rows={3} value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Access details, preferences, anything the team should know." />
        </Field>
      </form>
    </Modal>
  )
}
