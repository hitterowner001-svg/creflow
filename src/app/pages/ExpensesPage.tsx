import { useRef, useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleDollarSign, FileText, Loader2, Pencil, Plus, Search, Trash2, Upload, X } from 'lucide-react'

import { EXPENSE_CATEGORIES, PAYMENT_METHODS, type Expense } from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { useAuth } from '../auth'
import { addDays, centsToInput, formatDate, formatMoney, inputToCents } from '../format'
import { ConfirmDialog, Field, InlineError, Modal, PageHeader, PageLoader, useToast } from '../ui'

interface ExpensesResponse {
  items: Expense[]
  totalCents: number
  byCategory: { category: string; count: number; totalCents: number }[]
  today: string
  currency: string
}

function ExpenseModal({ expense, onClose }: { expense?: Expense | null; onClose: () => void }) {
  const { me } = useAuth()
  const currency = me!.business.currency
  const queryClient = useQueryClient()
  const toast = useToast()
  const fileRef = useRef<HTMLInputElement>(null)
  const [form, setForm] = useState({
    title: expense?.title ?? '',
    category: expense?.category ?? 'Materials',
    amount: expense ? centsToInput(expense.amountCents) : '',
    expenseDate: expense?.expenseDate ?? me!.today,
    paymentMethod: expense?.paymentMethod ?? 'Cash',
    description: expense?.description ?? '',
  })
  const [file, setFile] = useState<File | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (form.title.trim().length < 2) next.title = 'Enter an expense title.'
    const amountCents = inputToCents(form.amount)
    if (amountCents === null || amountCents <= 0) next.amountCents = 'Enter an amount greater than zero.'
    if (!form.expenseDate) next.expenseDate = 'Choose the expense date.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      const payload = { title: form.title.trim(), category: form.category, amountCents, expenseDate: form.expenseDate, paymentMethod: form.paymentMethod, description: form.description }
      const saved = expense
        ? (await api<{ expense: Expense }>(`/expenses/${expense.id}`, { method: 'PATCH', body: payload })).expense
        : (await api<{ expense: Expense }>('/expenses', { method: 'POST', body: payload })).expense
      if (file) {
        const fd = new FormData()
        fd.append('file', file)
        await api(`/expenses/${saved.id}/receipt`, { method: 'POST', form: fd })
      }
      queryClient.invalidateQueries()
      toast.push(expense ? 'Expense updated.' : 'Expense recorded.')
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
      title={expense ? 'Edit expense' : 'Record expense'}
      description="Record a business cost. Add a receipt file if you have one."
      onClose={onClose}
      size="md"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
          <button type="submit" form="expense-form" className="btn btn-primary" disabled={busy}>{busy ? <Loader2 size={16} className="spin" /> : null} {expense ? 'Save changes' : 'Record expense'}</button>
        </>
      }
    >
      <form id="expense-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <Field label="Expense title" error={fields.title} required>
          <input value={form.title} onChange={(e) => set('title', e.target.value)} placeholder="e.g. Copper pipe fittings" autoFocus />
        </Field>
        <div className="form-grid-2">
          <Field label="Category" error={fields.category} required>
            <select value={form.category} onChange={(e) => set('category', e.target.value)}>
              {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
          <Field label={`Amount (${currency})`} error={fields.amountCents} required>
            <input inputMode="decimal" value={form.amount} onChange={(e) => set('amount', e.target.value)} placeholder="0.00" />
          </Field>
        </div>
        <div className="form-grid-2">
          <Field label="Expense date" error={fields.expenseDate} required>
            <input type="date" value={form.expenseDate} onChange={(e) => set('expenseDate', e.target.value)} />
          </Field>
          <Field label="Payment method" error={fields.paymentMethod} required>
            <select value={form.paymentMethod} onChange={(e) => set('paymentMethod', e.target.value)}>
              {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Description" error={fields.description}>
          <textarea rows={2} value={form.description} onChange={(e) => set('description', e.target.value)} placeholder="What was this expense for?" />
        </Field>
        <Field label="Receipt attachment (optional)" error={fields.receipt} hint="PNG, JPEG, WebP or PDF, up to 5 MB.">
          <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
        {expense?.hasReceipt ? <p className="field-hint">This expense already has a receipt: {expense.receiptName}. Uploading a new file replaces it.</p> : null}
      </form>
    </Modal>
  )
}

export function ExpensesPage() {
  const { me } = useAuth()
  const currency = me!.business.currency
  const queryClient = useQueryClient()
  const toast = useToast()
  const [from, setFrom] = useState(addDays(me!.today, -29))
  const [to, setTo] = useState(me!.today)
  const [category, setCategory] = useState('')
  const [search, setSearch] = useState('')
  const [edit, setEdit] = useState<Expense | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [deleteTarget, setDeleteTarget] = useState<Expense | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const qs = new URLSearchParams()
  if (from) qs.set('from', from)
  if (to) qs.set('to', to)
  if (category) qs.set('category', category)
  if (search.trim()) qs.set('q', search.trim())
  const invalidRange = Boolean(from && to && from > to)
  const data = useQuery({ queryKey: ['expenses', qs.toString()], queryFn: () => api<ExpensesResponse>(`/expenses?${qs.toString()}`), enabled: !invalidRange })

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/expenses/${deleteTarget.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push('Expense deleted.')
      setDeleteTarget(null)
    } catch (err) {
      setDeleteError(errorMessage(err))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="Finance"
        title="Expenses"
        subtitle="Record business costs such as materials, fuel, tools, transport and office costs. Expenses reduce the operating balance."
        actions={<button type="button" className="btn btn-primary" onClick={() => setCreateOpen(true)}><Plus size={16} /> Record expense</button>}
      />

      <div className="toolbar panel">
        <div className="search-box">
          <Search size={17} />
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search expenses" aria-label="Search expenses" />
          {search ? <button type="button" className="search-clear" onClick={() => setSearch('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
        <label className="inline-date"><span>From</span><input type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="inline-date"><span>To</span><input type="date" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        <select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Filter by category">
          <option value="">All categories</option>
          {EXPENSE_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {invalidRange ? (
        <div className="panel"><p className="field-error">Start date must be on or before the end date.</p></div>
      ) : data.isLoading ? (
        <div className="panel"><PageLoader label="Loading expenses…" /></div>
      ) : data.error ? (
        <div className="panel"><InlineError message={errorMessage(data.error)} /></div>
      ) : !data.data ? null : (
        <>
          <div className="metrics-grid">
            <div className="metric-card metric-primary">
              <div className="metric-top"><span className="metric-label">Expenses in range</span><span className="metric-icon"><CircleDollarSign size={19} /></span></div>
              <div className="metric-value">{formatMoney(data.data.totalCents, currency)}</div>
              <div className="metric-hint">{data.data.items.length} expense{data.data.items.length === 1 ? '' : 's'} · {formatDate(from)} – {formatDate(to)}</div>
            </div>
            {data.data.byCategory.slice(0, 3).map((c) => (
              <div className="metric-card" key={c.category}>
                <div className="metric-top"><span className="metric-label">{c.category}</span><span className="metric-icon"><FileText size={19} /></span></div>
                <div className="metric-value">{formatMoney(c.totalCents, currency)}</div>
                <div className="metric-hint">{c.count} record{c.count === 1 ? '' : 's'}</div>
              </div>
            ))}
          </div>

          <div className="panel panel-table">
            {data.data.items.length === 0 ? (
              <p className="muted">No expenses in this range. Change the dates or record a new expense.</p>
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead><tr><th>Date</th><th>Title</th><th>Category</th><th>Payment method</th><th>Receipt</th><th className="num">Amount</th><th className="th-actions">Actions</th></tr></thead>
                  <tbody>
                    {data.data.items.map((x) => (
                      <tr key={x.id}>
                        <td>{formatDate(x.expenseDate)}</td>
                        <td><div className="cell-stack"><strong>{x.title}</strong>{x.description ? <span className="muted">{x.description}</span> : null}</div></td>
                        <td>{x.category}</td>
                        <td>{x.paymentMethod}</td>
                        <td>{x.hasReceipt ? <a className="text-link" href={`/api/expenses/${x.id}/receipt`} target="_blank" rel="noreferrer"><Upload size={14} /> {x.receiptName}</a> : <span className="muted">None</span>}</td>
                        <td className="num"><strong>{formatMoney(x.amountCents, currency)}</strong></td>
                        <td>
                          <div className="row-actions">
                            <button type="button" className="icon-btn" title="Edit expense" onClick={() => setEdit(x)}><Pencil size={16} /></button>
                            <button type="button" className="icon-btn danger" title="Delete expense" onClick={() => { setDeleteError(null); setDeleteTarget(x) }}><Trash2 size={16} /></button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </>
      )}

      {createOpen ? <ExpenseModal onClose={() => setCreateOpen(false)} /> : null}
      {edit ? <ExpenseModal expense={edit} onClose={() => setEdit(null)} /> : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete “${deleteTarget.title}”?`}
          message="This expense and its receipt will be permanently removed."
          confirmLabel="Delete expense"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteTarget(null) }}
        />
      ) : null}
    </div>
  )
}
