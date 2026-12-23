import { useMemo, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Loader2, Plus, Trash2 } from 'lucide-react'

import {
  ESTIMATE_STATUSES,
  PAYMENT_METHODS,
  type Estimate,
  type Invoice,
  type LineItem,
} from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { useAuth } from '../auth'
import { addDays, centsToInput, formatMoney, inputToCents } from '../format'
import { Field, InlineError, Modal, useToast } from '../ui'

export interface DraftItem {
  key: string
  description: string
  quantity: string
  unitPrice: string
}

let draftKey = 0
export function makeDraftItem(partial?: Partial<Omit<DraftItem, 'key'>>): DraftItem {
  draftKey += 1
  return { key: `item-${draftKey}`, description: partial?.description ?? '', quantity: partial?.quantity ?? '1', unitPrice: partial?.unitPrice ?? '' }
}

export function itemsToDraft(items?: LineItem[]): DraftItem[] {
  if (!items || items.length === 0) return [makeDraftItem()]
  return items.map((item) => makeDraftItem({ description: item.description, quantity: String(item.quantity), unitPrice: centsToInput(item.unitPriceCents) }))
}

export function computeDraftTotals(items: DraftItem[], discountCents: number, taxRatePercent: number) {
  const subtotalCents = items.reduce((sum, item) => {
    const q = Number(item.quantity)
    const unit = inputToCents(item.unitPrice) ?? 0
    if (!Number.isFinite(q) || q <= 0) return sum
    return sum + Math.round(q * unit)
  }, 0)
  const discount = Math.max(0, Math.min(Math.round(discountCents || 0), subtotalCents))
  const tax = Number.isFinite(taxRatePercent) ? Math.round(((subtotalCents - discount) * taxRatePercent) / 100) : 0
  return { subtotalCents, discountCents: discount, taxCents: tax, totalCents: subtotalCents - discount + tax }
}

export interface PricingDraft {
  service: string
  labour: string
  parts: string
  additional: string
  discount: string
  taxRate: string
  items: DraftItem[]
}

export function makePricingDraft(initial?: Partial<PricingDraft>): PricingDraft {
  return {
    service: initial?.service ?? '',
    labour: initial?.labour ?? '',
    parts: initial?.parts ?? '',
    additional: initial?.additional ?? '',
    discount: initial?.discount ?? '',
    taxRate: initial?.taxRate ?? '',
    items: initial?.items ?? [makeDraftItem()],
  }
}

export function computePricingDraft(p: PricingDraft) {
  const serviceCents = inputToCents(p.service) ?? 0
  const labourCents = inputToCents(p.labour) ?? 0
  const partsCents = inputToCents(p.parts) ?? 0
  const additionalCents = inputToCents(p.additional) ?? 0
  const itemsCents = p.items.reduce((sum, item) => {
    const q = Number(item.quantity)
    const unit = inputToCents(item.unitPrice) ?? 0
    if (!Number.isFinite(q) || q <= 0) return sum
    return sum + Math.round(q * unit)
  }, 0)
  const subtotalCents = serviceCents + labourCents + partsCents + additionalCents + itemsCents
  const discount = Math.max(0, Math.min(inputToCents(p.discount) ?? 0, subtotalCents))
  const taxRate = Number(p.taxRate) || 0
  const taxCents = Number.isFinite(taxRate) ? Math.round(((subtotalCents - discount) * taxRate) / 100) : 0
  return { serviceCents, labourCents, partsCents, additionalCents, itemsCents, subtotalCents, discountCents: discount, taxCents, totalCents: subtotalCents - discount + taxCents }
}

export function validatePricingDraft(p: PricingDraft): { errors: Record<string, string>; cleanedItems: { description: string; quantity: number; unitPriceCents: number }[] } {
  const errors: Record<string, string> = {}
  for (const key of ['service', 'labour', 'parts', 'additional', 'discount'] as const) {
    if (inputToCents(p[key]) === null) errors[key] = 'Enter a valid amount (zero or more).'
  }
  const taxRate = Number(p.taxRate || 0)
  if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) errors.taxRate = 'Tax rate must be between 0 and 100.'
  const cleanedItems = p.items
    .map((item) => ({ description: item.description.trim(), quantity: Number(item.quantity), unitPriceCents: inputToCents(item.unitPrice) }))
    .filter((item) => item.description || item.unitPriceCents || Number(item.quantity) !== 1)
  if (cleanedItems.some((item) => !item.description)) errors.items = 'Each custom line item needs a description.'
  else if (cleanedItems.some((item) => !Number.isFinite(item.quantity) || item.quantity <= 0)) errors.items = 'Each custom line item needs a quantity greater than zero.'
  else if (cleanedItems.some((item) => item.unitPriceCents === null)) errors.items = 'Enter a valid unit price (zero or more).'
  return { errors, cleanedItems: cleanedItems.map((item) => ({ description: item.description, quantity: item.quantity, unitPriceCents: item.unitPriceCents ?? 0 })) }
}

export function pricingPayload(p: PricingDraft) {
  const { cleanedItems } = validatePricingDraft(p)
  return {
    serviceChargeCents: inputToCents(p.service) ?? 0,
    labourChargeCents: inputToCents(p.labour) ?? 0,
    partsCostCents: inputToCents(p.parts) ?? 0,
    additionalChargeCents: inputToCents(p.additional) ?? 0,
    discountCents: inputToCents(p.discount) ?? 0,
    taxRatePercent: Number(p.taxRate || 0),
    customItems: cleanedItems,
  }
}

export function PriceBreakdownFields({
  value,
  onChange,
  currency,
  taxLabel,
  errors,
}: {
  value: PricingDraft
  onChange: (next: PricingDraft) => void
  currency: string
  taxLabel: string
  errors: Record<string, string>
}) {
  const set = (key: keyof Omit<PricingDraft, 'items'>, v: string) => onChange({ ...value, [key]: v })
  const totals = computePricingDraft(value)
  return (
    <div className="form-stack">
      <div className="form-grid-2">
        <Field label={`Service charges (${currency})`} error={errors.service}>
          <input inputMode="decimal" value={value.service} onChange={(e) => set('service', e.target.value)} placeholder="0.00" />
        </Field>
        <Field label={`Labour charges (${currency})`} error={errors.labour}>
          <input inputMode="decimal" value={value.labour} onChange={(e) => set('labour', e.target.value)} placeholder="0.00" />
        </Field>
      </div>
      <div className="form-grid-2">
        <Field label={`Parts / material costs (${currency})`} error={errors.parts}>
          <input inputMode="decimal" value={value.parts} onChange={(e) => set('parts', e.target.value)} placeholder="0.00" />
        </Field>
        <Field label={`Additional charges (${currency})`} error={errors.additional}>
          <input inputMode="decimal" value={value.additional} onChange={(e) => set('additional', e.target.value)} placeholder="0.00" />
        </Field>
      </div>
      <div className="form-section-title">Custom line items</div>
      <LineItemsEditor items={value.items} onChange={(items) => onChange({ ...value, items })} error={errors.items} />
      <div className="finance-bottom-grid">
        <div className="form-grid-2">
          <Field label={`Discount (${currency})`} error={errors.discount}>
            <input inputMode="decimal" value={value.discount} onChange={(e) => set('discount', e.target.value)} placeholder="0.00" />
          </Field>
          <Field label={`${taxLabel} rate (%)`} error={errors.taxRate}>
            <input type="number" min={0} max={100} step="0.01" value={value.taxRate} onChange={(e) => set('taxRate', e.target.value)} placeholder="0" />
          </Field>
        </div>
        <div className="totals-preview">
          <div><span>Service + labour + parts + extras</span><strong>{formatMoney(totals.subtotalCents, currency)}</strong></div>
          {totals.discountCents > 0 ? <div><span>Discount</span><strong>−{formatMoney(totals.discountCents, currency)}</strong></div> : null}
          <div><span>{taxLabel} ({Number.isFinite(Number(value.taxRate)) ? Number(value.taxRate) || 0 : 0}%)</span><strong>{formatMoney(totals.taxCents, currency)}</strong></div>
          <div className="totals-grand"><span>Total customer price</span><strong>{formatMoney(totals.totalCents, currency)}</strong></div>
        </div>
      </div>
    </div>
  )
}

export function LineItemsEditor({ items, onChange, error }: { items: DraftItem[]; onChange: (items: DraftItem[]) => void; error?: string }) {
  const update = (key: string, field: 'description' | 'quantity' | 'unitPrice', value: string) => {
    onChange(items.map((item) => (item.key === key ? { ...item, [field]: value } : item)))
  }
  const remove = (key: string) => onChange(items.length <= 1 ? [makeDraftItem()] : items.filter((item) => item.key !== key))
  return (
    <div className="line-items-editor">
      <div className="line-items-head">
        <span>Description</span>
        <span>Qty</span>
        <span>Unit price</span>
        <span>Amount</span>
        <span />
      </div>
      {items.map((item) => {
        const q = Number(item.quantity)
        const unit = inputToCents(item.unitPrice) ?? 0
        const amount = Number.isFinite(q) && q > 0 ? Math.round(q * unit) : 0
        return (
          <div className="line-item-row" key={item.key}>
            <input aria-label="Item description" value={item.description} onChange={(e) => update(item.key, 'description', e.target.value)} placeholder="e.g. Labour — sink repair" />
            <input aria-label="Quantity" type="number" min="0.01" step="0.25" value={item.quantity} onChange={(e) => update(item.key, 'quantity', e.target.value)} />
            <input aria-label="Unit price" inputMode="decimal" value={item.unitPrice} onChange={(e) => update(item.key, 'unitPrice', e.target.value)} placeholder="0.00" />
            <span className="line-item-amount">{formatMoney(amount, 'USD').replace('$', '')}</span>
            <button type="button" className="icon-btn danger" onClick={() => remove(item.key)} aria-label="Remove line item">
              <Trash2 size={16} />
            </button>
          </div>
        )
      })}
      {error ? <div className="field-error">{error}</div> : null}
      <button type="button" className="btn btn-secondary btn-sm line-add-btn" onClick={() => onChange([...items, makeDraftItem()])}>
        <Plus size={15} /> Add line item
      </button>
      <p className="field-hint">Amounts show in the workspace currency when you save. Quantity can be a fraction, e.g. 1.5 hours.</p>
    </div>
  )
}

function TotalsPreview({ items, discount, taxRate, taxLabel, currency }: { items: DraftItem[]; discount: number; taxRate: number; taxLabel: string; currency: string }) {
  const totals = computeDraftTotals(items, discount, taxRate)
  return (
    <div className="totals-preview">
      <div><span>Subtotal</span><strong>{formatMoney(totals.subtotalCents, currency)}</strong></div>
      {totals.discountCents > 0 ? <div><span>Discount</span><strong>−{formatMoney(totals.discountCents, currency)}</strong></div> : null}
      <div><span>{taxLabel} ({Number.isFinite(taxRate) ? taxRate : 0}%)</span><strong>{formatMoney(totals.taxCents, currency)}</strong></div>
      <div className="totals-grand"><span>Total</span><strong>{formatMoney(totals.totalCents, currency)}</strong></div>
    </div>
  )
}

interface CustomerOption {
  id: string
  name: string
  companyName: string | null
}

interface JobOption {
  id: string
  jobNumber: string
  title: string
  customerId: string
  customerName: string
}

function useFinanceOptions(customerId: string) {
  const customers = useQuery({ queryKey: ['customer-options'], queryFn: () => api<{ items: CustomerOption[] }>('/customers/options') })
  const jobs = useQuery({ queryKey: ['job-options'], queryFn: () => api<{ items: JobOption[] }>('/jobs/options') })
  const jobOptions = useMemo(() => (jobs.data?.items ?? []).filter((j) => j.customerId === customerId), [jobs.data, customerId])
  return { customers, jobOptions }
}

/* ---------- estimate form ---------- */

export function EstimateFormModal({
  estimate,
  initialCustomerId,
  initialJobId,
  onClose,
  onSaved,
}: {
  estimate?: Estimate | null
  initialCustomerId?: string
  initialJobId?: string
  onClose: () => void
  onSaved?: (estimate: Estimate) => void
}) {
  const { me } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const currency = me!.business.currency
  const taxLabel = me!.settings?.taxLabel ?? 'Tax'
  const [form, setForm] = useState({
    customerId: estimate?.customerId ?? initialCustomerId ?? '',
    jobId: estimate?.jobId ?? initialJobId ?? '',
    issueDate: estimate?.issueDate ?? me!.today,
    expirationDate: estimate?.expirationDate ?? addDays(me!.today, 14),
    notes: estimate?.notes ?? '',
    status: estimate?.status ?? 'Draft',
  })
  const [pricing, setPricing] = useState<PricingDraft>(() => {
    if (estimate) {
      const colsTotal = (estimate.serviceCents ?? 0) + (estimate.labourCents ?? 0) + (estimate.partsCents ?? 0) + (estimate.additionalCents ?? 0)
      const allItems = estimate.items ?? []
      const custom = allItems.filter((i) => (i.category ?? 'custom') === 'custom')
      const chosen = colsTotal > 0 ? custom : allItems
      return makePricingDraft({
        service: estimate.serviceCents ? centsToInput(estimate.serviceCents) : '',
        labour: estimate.labourCents ? centsToInput(estimate.labourCents) : '',
        parts: estimate.partsCents ? centsToInput(estimate.partsCents) : '',
        additional: estimate.additionalCents ? centsToInput(estimate.additionalCents) : '',
        discount: centsToInput(estimate.discountCents ?? 0),
        taxRate: String(estimate.taxRatePercent ?? 0),
        items: itemsToDraft(chosen.length ? chosen : undefined),
      })
    }
    return makePricingDraft({ taxRate: String(me!.settings?.taxRatePercent ?? 0) })
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { customers, jobOptions } = useFinanceOptions(form.customerId)

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const changeCustomer = (customerId: string) => {
    setForm((f) => ({ ...f, customerId, jobId: '' }))
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (!form.customerId) next.customerId = 'Choose a customer.'
    if (!form.issueDate) next.issueDate = 'Choose the issue date.'
    if (!form.expirationDate) next.expirationDate = 'Choose the expiration date.'
    if (form.issueDate && form.expirationDate && form.expirationDate < form.issueDate) next.expirationDate = 'Expiration date cannot be before the issue date.'
    const { errors: pricingErrors } = validatePricingDraft(pricing)
    Object.assign(next, pricingErrors)
    const p = pricingPayload(pricing)
    if (p.serviceChargeCents + p.labourChargeCents + p.partsCostCents + p.additionalChargeCents + p.customItems.reduce((s, i) => s + Math.round(i.quantity * i.unitPriceCents), 0) <= 0) {
      next.items = 'Add a service, labour, parts, additional charge or custom line item.'
    }
    setFields(next)
    if (Object.keys(next).length) return
    const payload = {
      customerId: form.customerId,
      jobId: form.jobId || null,
      issueDate: form.issueDate,
      expirationDate: form.expirationDate,
      notes: form.notes,
      status: form.status,
      ...p,
    }
    setBusy(true)
    try {
      const saved = estimate
        ? (await api<{ estimate: Estimate }>(`/estimates/${estimate.id}`, { method: 'PATCH', body: payload })).estimate
        : (await api<{ estimate: Estimate }>('/estimates', { method: 'POST', body: payload })).estimate
      queryClient.invalidateQueries()
      toast.push(estimate ? `${saved.estimateNumber} updated.` : `${saved.estimateNumber} created.`)
      onSaved?.(saved)
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.fields) {
        const map: Record<string, string> = { serviceChargeCents: 'service', labourChargeCents: 'labour', partsCostCents: 'parts', additionalChargeCents: 'additional', taxRatePercent: 'taxRate', discountCents: 'discount' }
        const mapped: Record<string, string> = { ...err.fields }
        for (const [serverKey, clientKey] of Object.entries(map)) if (err.fields[serverKey]) mapped[clientKey] = err.fields[serverKey]
        setFields(mapped)
      }
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal
      title={estimate ? `Edit ${estimate.estimateNumber}` : 'Create estimate'}
      description={estimate ? 'Update line items, dates or status.' : 'Build an estimate with line items. Totals are calculated for you.'}
      onClose={onClose}
      size="xl"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="estimate-form" className="btn btn-primary" disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : null}
            {estimate ? 'Save changes' : 'Create estimate'}
          </button>
        </>
      }
    >
      <form id="estimate-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <div className="form-grid-3">
          <Field label="Customer" error={fields.customerId} required>
            <select value={form.customerId} onChange={(e) => changeCustomer(e.target.value)}>
              <option value="">Select a customer</option>
              {customers.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}{c.companyName ? ` — ${c.companyName}` : ''}</option>)}
            </select>
          </Field>
          <Field label="Related job (optional)" error={fields.jobId} hint={!form.customerId ? 'Choose a customer first.' : jobOptions.length === 0 ? 'No jobs for this customer yet.' : undefined}>
            <select value={form.jobId} onChange={(e) => set('jobId', e.target.value)} disabled={!form.customerId}>
              <option value="">No linked job</option>
              {jobOptions.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} · {j.title}</option>)}
            </select>
          </Field>
          <Field label="Status" error={fields.status} hint="Approved estimates can be converted to invoices.">
            <select value={form.status} onChange={(e) => set('status', e.target.value)}>
              {ESTIMATE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-grid-2">
          <Field label="Issue date" error={fields.issueDate} required>
            <input type="date" value={form.issueDate} onChange={(e) => set('issueDate', e.target.value)} />
          </Field>
          <Field label="Expiration date" error={fields.expirationDate} required>
            <input type="date" value={form.expirationDate} onChange={(e) => set('expirationDate', e.target.value)} />
          </Field>
        </div>

        <div className="form-section-title">Price breakdown</div>
        <PriceBreakdownFields value={pricing} onChange={setPricing} currency={currency} taxLabel={taxLabel} errors={fields} />
        <Field label="Notes" error={fields.notes}>
          <textarea rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Terms, scope notes or a short message for the customer." />
        </Field>
      </form>
    </Modal>
  )
}

/* ---------- invoice form ---------- */

export function InvoiceFormModal({
  invoice,
  initialCustomerId,
  initialJobId,
  onClose,
  onSaved,
}: {
  invoice?: Invoice | null
  initialCustomerId?: string
  initialJobId?: string
  onClose: () => void
  onSaved?: (invoice: Invoice) => void
}) {
  const { me } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const currency = me!.business.currency
  const taxLabel = me!.settings?.taxLabel ?? 'Tax'
  const terms = me!.settings?.paymentTermsDays ?? 14
  const [form, setForm] = useState({
    customerId: invoice?.customerId ?? initialCustomerId ?? '',
    jobId: invoice?.jobId ?? initialJobId ?? '',
    issueDate: invoice?.issueDate ?? me!.today,
    dueDate: invoice?.dueDate ?? addDays(me!.today, terms),
    taxRatePercent: String(invoice?.taxRatePercent ?? me!.settings?.taxRatePercent ?? 0),
    discount: centsToInput(invoice?.discountCents ?? 0),
    notes: invoice?.notes ?? '',
    status: invoice?.status ?? 'Draft',
  })
  const [items, setItems] = useState<DraftItem[]>(() => itemsToDraft(invoice?.items))
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { customers, jobOptions } = useFinanceOptions(form.customerId)

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const changeCustomer = (customerId: string) => setForm((f) => ({ ...f, customerId, jobId: '' }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (!form.customerId) next.customerId = 'Choose a customer.'
    if (!form.issueDate) next.issueDate = 'Choose the issue date.'
    if (!form.dueDate) next.dueDate = 'Choose the due date.'
    if (form.issueDate && form.dueDate && form.dueDate < form.issueDate) next.dueDate = 'Due date cannot be before the issue date.'
    const cleaned = items
      .map((item) => ({ description: item.description.trim(), quantity: Number(item.quantity), unitPriceCents: inputToCents(item.unitPrice) }))
      .filter((item) => item.description || item.unitPriceCents || Number(item.quantity) !== 1)
    if (cleaned.length === 0 || cleaned.some((item) => !item.description)) next.items = 'Each line item needs a description.'
    else if (cleaned.some((item) => !Number.isFinite(item.quantity) || item.quantity <= 0)) next.items = 'Each line item needs a quantity greater than zero.'
    else if (cleaned.some((item) => item.unitPriceCents === null)) next.items = 'Enter a valid unit price (zero or more).'
    const discountCents = inputToCents(form.discount)
    if (discountCents === null) next.discountCents = 'Enter a valid discount (zero or more).'
    const taxRate = Number(form.taxRatePercent)
    if (!Number.isFinite(taxRate) || taxRate < 0 || taxRate > 100) next.taxRatePercent = 'Tax rate must be between 0 and 100.'
    setFields(next)
    if (Object.keys(next).length) return
    const payload: Record<string, unknown> = {
      customerId: form.customerId,
      jobId: form.jobId || null,
      issueDate: form.issueDate,
      dueDate: form.dueDate,
      taxRatePercent: taxRate,
      discountCents: discountCents ?? 0,
      notes: form.notes,
      items: cleaned.map((item) => ({ description: item.description, quantity: item.quantity, unitPriceCents: item.unitPriceCents })),
    }
    if (invoice) payload.status = form.status
    setBusy(true)
    try {
      const saved = invoice
        ? (await api<{ invoice: Invoice }>(`/invoices/${invoice.id}`, { method: 'PATCH', body: payload })).invoice
        : (await api<{ invoice: Invoice }>('/invoices', { method: 'POST', body: payload })).invoice
      queryClient.invalidateQueries()
      toast.push(invoice ? `${saved.invoiceNumber} updated.` : `${saved.invoiceNumber} created as a draft.`)
      onSaved?.(saved)
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const statusOptions = invoice?.status === 'Overdue' ? ['Overdue', 'Sent', 'Cancelled'] : ['Draft', 'Sent', 'Cancelled']

  return (
    <Modal
      title={invoice ? `Edit ${invoice.invoiceNumber}` : 'Create invoice'}
      description={invoice ? 'Update line items, dates or status.' : 'New invoices are saved as drafts. Send the invoice when you are ready.'}
      onClose={onClose}
      size="xl"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="invoice-form" className="btn btn-primary" disabled={busy}>
            {busy ? <Loader2 size={16} className="spin" /> : null}
            {invoice ? 'Save changes' : 'Save draft invoice'}
          </button>
        </>
      }
    >
      <form id="invoice-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <div className="form-grid-3">
          <Field label="Customer" error={fields.customerId} required>
            <select value={form.customerId} onChange={(e) => changeCustomer(e.target.value)}>
              <option value="">Select a customer</option>
              {customers.data?.items.map((c) => <option key={c.id} value={c.id}>{c.name}{c.companyName ? ` — ${c.companyName}` : ''}</option>)}
            </select>
          </Field>
          <Field label="Related job (optional)" error={fields.jobId} hint={!form.customerId ? 'Choose a customer first.' : jobOptions.length === 0 ? 'No jobs for this customer yet.' : undefined}>
            <select value={form.jobId} onChange={(e) => set('jobId', e.target.value)} disabled={!form.customerId}>
              <option value="">No linked job</option>
              {jobOptions.map((j) => <option key={j.id} value={j.id}>{j.jobNumber} · {j.title}</option>)}
            </select>
          </Field>
          {invoice ? (
            <Field label="Status" error={fields.status} hint="Paid and Partially Paid are set only by recording payments.">
              <select value={form.status} onChange={(e) => set('status', e.target.value)}>
                {statusOptions.map((s) => <option key={s} value={s}>{s === 'Overdue' ? 'Overdue (by due date)' : s}</option>)}
              </select>
            </Field>
          ) : (
            <div className="field">
              <span className="field-label">Invoice number</span>
              <div className="readonly-value">Assigned automatically when you save</div>
            </div>
          )}
        </div>
        <div className="form-grid-2">
          <Field label="Issue date" error={fields.issueDate} required>
            <input type="date" value={form.issueDate} onChange={(e) => set('issueDate', e.target.value)} />
          </Field>
          <Field label="Due date" error={fields.dueDate} hint={`Default payment terms: ${terms} day${terms === 1 ? '' : 's'}.`} required>
            <input type="date" value={form.dueDate} onChange={(e) => set('dueDate', e.target.value)} />
          </Field>
        </div>

        <div className="form-section-title">Line items</div>
        <LineItemsEditor items={items} onChange={setItems} error={fields.items} />

        <div className="finance-bottom-grid">
          <div className="form-grid-2">
            <Field label={`Discount (${currency})`} error={fields.discountCents}>
              <input inputMode="decimal" value={form.discount} onChange={(e) => set('discount', e.target.value)} placeholder="0.00" />
            </Field>
            <Field label={`${taxLabel} rate (%)`} error={fields.taxRatePercent}>
              <input type="number" min={0} max={100} step="0.01" value={form.taxRatePercent} onChange={(e) => set('taxRatePercent', e.target.value)} />
            </Field>
          </div>
          <TotalsPreview items={items} discount={inputToCents(form.discount) ?? 0} taxRate={Number(form.taxRatePercent)} taxLabel={taxLabel} currency={currency} />
        </div>
        <Field label="Notes" error={fields.notes}>
          <textarea rows={2} value={form.notes} onChange={(e) => set('notes', e.target.value)} placeholder="Notes shown to the customer on the invoice." />
        </Field>
      </form>
    </Modal>
  )
}

/* ---------- payment modal ---------- */

export function PaymentModal({ invoice, onClose, onSaved }: { invoice: Invoice; onClose: () => void; onSaved?: () => void }) {
  const { me } = useAuth()
  const queryClient = useQueryClient()
  const toast = useToast()
  const currency = me!.business.currency
  const idempotencyKey = useMemo(() => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `pay-${Date.now()}-${Math.random()}`), [])
  const [form, setForm] = useState({
    amount: centsToInput(invoice.outstandingCents),
    method: 'Bank Transfer',
    paidAt: me!.today,
    reference: '',
    note: '',
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const demoBlocked = Boolean(invoice.isDemo)
  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (demoBlocked) return
    setError(null)
    const next: Record<string, string> = {}
    const amountCents = inputToCents(form.amount)
    if (amountCents === null || amountCents <= 0) next.amountCents = 'Enter a payment amount greater than zero.'
    else if (amountCents > invoice.outstandingCents) next.amountCents = `Payment cannot be more than the outstanding balance (${formatMoney(invoice.outstandingCents, currency)}).`
    if (!form.method) next.method = 'Choose a payment method.'
    if (!form.paidAt) next.paidAt = 'Choose the payment date.'
    else if (form.paidAt > me!.today) next.paidAt = 'Payment date cannot be in the future.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api(`/invoices/${invoice.id}/payments`, {
        method: 'POST',
        body: { amountCents, method: form.method, paidAt: form.paidAt, reference: form.reference, note: form.note, idempotencyKey },
      })
      queryClient.invalidateQueries()
      toast.push(`Payment of ${formatMoney(amountCents!, currency)} recorded on ${invoice.invoiceNumber}.`)
      onSaved?.()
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
      title={`Record payment — ${invoice.invoiceNumber}`}
      description="Record money you have already received by Cash, UPI, Card, Bank Transfer, Check or Other. Online card payments use the customer payment link and are verified on the server."
      onClose={onClose}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="payment-form" className="btn btn-primary" disabled={busy || demoBlocked}>
            {busy ? <Loader2 size={16} className="spin" /> : null}
            Record payment
          </button>
        </>
      }
    >
      <form id="payment-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        {demoBlocked ? (
          <div className="notice notice-info">
            <div><strong>Sample invoice</strong><p>Payments cannot be recorded on sample invoices. Create a real invoice to record real payments.</p></div>
          </div>
        ) : null}
        <div className="payment-summary">
          <div><span>Invoice total</span><strong>{formatMoney(invoice.totalCents, currency)}</strong></div>
          <div><span>Already paid</span><strong>{formatMoney(invoice.paidAmountCents, currency)}</strong></div>
          <div className="payment-due"><span>Outstanding balance</span><strong>{formatMoney(invoice.outstandingCents, currency)}</strong></div>
        </div>
        <div className="form-grid-2">
          <Field label={`Amount received (${currency})`} error={fields.amountCents} required>
            <input inputMode="decimal" value={form.amount} onChange={(e) => set('amount', e.target.value)} autoFocus />
          </Field>
          <Field label="Payment method" error={fields.method} required>
            <select value={form.method} onChange={(e) => set('method', e.target.value)}>
              {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-grid-2">
          <Field label="Payment date" error={fields.paidAt} required>
            <input type="date" max={me!.today} value={form.paidAt} onChange={(e) => set('paidAt', e.target.value)} />
          </Field>
          <Field label="Reference (optional)" error={fields.reference}>
            <input value={form.reference} onChange={(e) => set('reference', e.target.value)} placeholder="e.g. transfer ID or receipt number" />
          </Field>
        </div>
        <Field label="Note (optional)" error={fields.note}>
          <textarea rows={2} value={form.note} onChange={(e) => set('note', e.target.value)} placeholder="Anything useful about this payment" />
        </Field>
      </form>
    </Modal>
  )
}
