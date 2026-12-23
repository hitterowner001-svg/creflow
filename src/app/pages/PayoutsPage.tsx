import { useState, type FormEvent } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { HandCoins, Loader2 } from 'lucide-react'

import { PAYOUT_METHODS, type TechnicianEarning } from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { useAuth } from '../auth'
import { formatDate, formatMoney, inputToCents } from '../format'
import { Field, InlineError, PageHeader, PageLoader, StatusBadge, useToast } from '../ui'

interface PayoutTech {
  id: string
  fullName: string
  employmentStatus: string
  earningMethod: string
  totalEarnedCents: number
  paidCents: number
  pendingCents: number
  earnings: TechnicianEarning[]
}

interface PayoutRecord {
  id: string
  technicianId: string
  technicianName: string
  amountCents: number
  method: string
  reference: string | null
  payoutDate: string
  note: string | null
  items: { amountCents: number; jobNumber: string | null; jobTitle: string | null }[]
}

interface PayoutData {
  currency: string
  today: string
  technicians: PayoutTech[]
  payouts: PayoutRecord[]
}

export function PayoutsPage() {
  const { me } = useAuth()
  const currency = me!.business.currency
  const queryClient = useQueryClient()
  const toast = useToast()
  const data = useQuery({ queryKey: ['payouts'], queryFn: () => api<PayoutData>('/payouts') })
  const [techId, setTechId] = useState('')
  const [selected, setSelected] = useState<Record<string, boolean>>({})
  const [amount, setAmount] = useState('')
  const [method, setMethod] = useState('Bank Transfer')
  const [reference, setReference] = useState('')
  const [payoutDate, setPayoutDate] = useState('')
  const [note, setNote] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [idemKey, setIdemKey] = useState(() => `payout-${Date.now()}-${Math.random().toString(36).slice(2)}`)

  if (data.isLoading) return <PageLoader label="Loading payouts…" />
  if (data.error) return <div className="form-error"><span>{errorMessage(data.error)}</span></div>
  if (!data.data) return null
  const { technicians, payouts, today } = data.data
  const tech = technicians.find((t) => t.id === techId) ?? null
  const unpaid = (tech?.earnings ?? []).filter((e) => e.pendingCents > 0)
  const selectedEarnings = unpaid.filter((e) => selected[e.id])
  const selectedTotal = selectedEarnings.reduce((s, e) => s + e.pendingCents, 0)

  const toggle = (earning: TechnicianEarning, checked: boolean) => {
    const next = { ...selected, [earning.id]: checked }
    setSelected(next)
    const total = unpaid.filter((e) => next[e.id]).reduce((s, e) => s + e.pendingCents, 0)
    setAmount((total / 100).toFixed(2))
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (!techId) next.technicianId = 'Choose a technician.'
    if (selectedEarnings.length === 0) next.earningIds = 'Select at least one unpaid earning record.'
    const amountCents = inputToCents(amount)
    if (amountCents === null || amountCents <= 0) next.amountCents = 'Enter a payout amount greater than zero.'
    else if (amountCents > selectedTotal) next.amountCents = `Payout cannot be more than selected unpaid earnings (${formatMoney(selectedTotal, currency)}).`
    if (!payoutDate) next.payoutDate = 'Choose the payout date.'
    else if (payoutDate > today) next.payoutDate = 'Payout date cannot be in the future.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api('/payouts', {
        method: 'POST',
        body: {
          technicianId: techId,
          earningIds: selectedEarnings.map((e) => e.id),
          amountCents,
          method,
          reference,
          payoutDate: payoutDate || today,
          note,
          idempotencyKey: idemKey,
        },
      })
      await queryClient.invalidateQueries()
      setIdemKey(`payout-${Date.now()}-${Math.random().toString(36).slice(2)}`)
      setSelected({})
      setAmount('')
      setReference('')
      setNote('')
      toast.push(`Payout of ${formatMoney(amountCents!, currency)} recorded for ${tech?.fullName ?? 'technician'}.`)
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="Owner finance"
        title="Technician payouts"
        subtitle="Review each technician's earnings, select unpaid jobs and record payouts. Payouts are separate transactions and never change customer invoices."
      />

      <div className="metrics-grid">
        {technicians.length === 0 ? (
          <div className="panel" style={{ gridColumn: '1 / -1' }}><p className="muted">No technicians yet.</p></div>
        ) : technicians.map((t) => (
          <button
            key={t.id}
            type="button"
            className={`metric-card ${techId === t.id ? 'metric-primary' : ''}`}
            style={{ textAlign: 'left', cursor: 'pointer' }}
            onClick={() => { setTechId(t.id); setSelected({}); setAmount(''); setFields({}); setPayoutDate(today) }}
          >
            <div className="metric-top"><span className="metric-label">{t.fullName}</span></div>
            <div className="metric-value">{formatMoney(t.pendingCents, currency)}</div>
            <div className="metric-hint">Pending · Earned {formatMoney(t.totalEarnedCents, currency)} · Paid {formatMoney(t.paidCents, currency)}</div>
          </button>
        ))}
      </div>

      {tech ? (
        <div className="detail-grid">
          <div className="detail-main">
            <section className="panel">
              <div className="panel-head">
                <div><h2>Select unpaid earnings — {tech.fullName}</h2><p>Mark the jobs to include in this payout. You can enter a lower amount to make a partial payout.</p></div>
              </div>
              {unpaid.length === 0 ? (
                <p className="muted">No unpaid earnings for this technician.</p>
              ) : (
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead><tr><th>Include</th><th>Job</th><th>Earned on</th><th>Status</th><th className="num">Final earning</th><th className="num">Pending</th></tr></thead>
                    <tbody>
                      {unpaid.map((e) => (
                        <tr key={e.id}>
                          <td><input type="checkbox" checked={Boolean(selected[e.id])} onChange={(ev) => toggle(e, ev.target.checked)} aria-label={`Include ${e.jobNumber ?? 'earning'}`} /></td>
                          <td><strong>{e.jobNumber ?? 'Removed job'}</strong> <span className="muted">{e.jobTitle ?? ''}</span></td>
                          <td>{formatDate(e.earningDate)}</td>
                          <td><StatusBadge status={e.status} /></td>
                          <td className="num">{formatMoney(e.finalEarningCents, currency)}</td>
                          <td className="num"><strong>{formatMoney(e.pendingCents, currency)}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head"><div><h2>Earning history — {tech.fullName}</h2><p>All earning records for this technician.</p></div></div>
              {tech.earnings.length === 0 ? <p className="muted">No earnings recorded yet. Complete an assigned job to create an earning.</p> : (
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead><tr><th>Job</th><th>Date</th><th>Method</th><th className="num">Final</th><th className="num">Paid</th><th>Status</th></tr></thead>
                    <tbody>
                      {tech.earnings.map((e) => (
                        <tr key={e.id}>
                          <td><strong>{e.jobNumber ?? 'Removed job'}</strong> <span className="muted">{e.jobTitle ?? ''}</span></td>
                          <td>{formatDate(e.earningDate)}</td>
                          <td>{e.method}</td>
                          <td className="num">{formatMoney(e.finalEarningCents, currency)}</td>
                          <td className="num">{formatMoney(e.paidAmountCents, currency)}</td>
                          <td><StatusBadge status={e.status} /></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>
          </div>

          <aside className="detail-side">
            <section className="panel side-panel">
              <h2 className="panel-title"><HandCoins size={17} /> Record payout</h2>
              <form onSubmit={submit} className="form-stack" noValidate>
                <InlineError message={error} />
                <div className="payment-summary">
                  <div><span>Selected earnings</span><strong>{formatMoney(selectedTotal, currency)}</strong></div>
                  <div className="payment-due"><span>Payout amount</span><strong>{formatMoney(inputToCents(amount) ?? 0, currency)}</strong></div>
                </div>
                <Field label={`Payout amount (${currency})`} error={fields.amountCents} hint="Enter less than the selected total for a partial payout." required>
                  <input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} placeholder="0.00" />
                </Field>
                <Field label="Payment method" error={fields.method} required>
                  <select value={method} onChange={(e) => setMethod(e.target.value)}>
                    {PAYOUT_METHODS.map((m) => <option key={m} value={m}>{m}</option>)}
                  </select>
                </Field>
                <Field label="Payment reference" error={fields.reference} hint="For example a transfer ID, UPI reference or receipt number.">
                  <input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Optional reference" />
                </Field>
                <Field label="Payout date" error={fields.payoutDate} required>
                  <input type="date" max={today} value={payoutDate || today} onChange={(e) => setPayoutDate(e.target.value)} />
                </Field>
                <Field label="Note" error={fields.note}>
                  <textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Optional note" />
                </Field>
                {fields.earningIds ? <div className="field-error">{fields.earningIds}</div> : null}
                <button type="submit" className="btn btn-primary" disabled={busy || selectedEarnings.length === 0}>
                  {busy ? <Loader2 size={16} className="spin" /> : null} Confirm payout
                </button>
              </form>
            </section>
          </aside>
        </div>
      ) : (
        <div className="panel"><p className="muted">Select a technician above to see their unpaid earnings and record a payout.</p></div>
      )}

      <section className="panel">
        <div className="panel-head"><div><h2>Payout history</h2><p>Every payout transaction, newest first.</p></div></div>
        {payouts.length === 0 ? (
          <p className="muted">No payouts recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="data-table compact">
              <thead><tr><th>Date</th><th>Technician</th><th>Method</th><th>Reference</th><th>Jobs covered</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {payouts.map((p) => (
                  <tr key={p.id}>
                    <td>{formatDate(p.payoutDate)}</td>
                    <td><strong>{p.technicianName}</strong></td>
                    <td>{p.method}</td>
                    <td>{p.reference || '—'}</td>
                    <td>{p.items.map((i) => `${i.jobNumber ?? 'Job'} (${formatMoney(i.amountCents, currency)})`).join(', ') || '—'}</td>
                    <td className="num"><strong>{formatMoney(p.amountCents, currency)}</strong></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
