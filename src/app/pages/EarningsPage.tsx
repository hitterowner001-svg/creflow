import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { CircleDollarSign, Clock, CheckCircle2, CalendarDays, Wallet } from 'lucide-react'

import type { TechnicianEarning } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { formatDate, formatMoney } from '../format'
import { EmptyState, ErrorState, PageHeader, PageLoader, StatusBadge } from '../ui'

interface EarningsData {
  currency: string
  today: string
  summary: { totalEarnedCents: number; pendingCents: number; paidCents: number; thisMonthCents: number }
  config: { method: string; fixedCents: number; percent: number; customCents: number }
  earnings: TechnicianEarning[]
  payouts: { id: string; amountCents: number; method: string; reference: string | null; payoutDate: string; note: string | null }[]
}

const METHOD_LABEL: Record<string, string> = {
  FIXED: 'Fixed amount per completed job',
  PERCENT: 'Percentage of labour charges',
  CUSTOM: 'Custom earning per job',
}

export function EarningsPage() {
  const { me } = useAuth()
  const data = useQuery({
    queryKey: ['earnings-me'],
    queryFn: () => api<EarningsData>('/earnings/me'),
    enabled: me?.user.role === 'TECHNICIAN',
  })
  if (me?.user.role !== 'TECHNICIAN') {
    return (
      <div>
        <PageHeader eyebrow="Finance" title="Earnings" subtitle="Technician earnings are shown here for technician accounts." />
        <div className="panel">
          <EmptyState
            icon={<Wallet size={22} />}
            title="This page is for technicians"
            text="Owner and managers can review technician earnings and record payouts on the Technician payouts page."
            action={<Link to="/app/payouts" className="btn btn-primary">Open payouts</Link>}
          />
        </div>
      </div>
    )
  }
  if (data.isLoading) return <PageLoader label="Loading your earnings…" />
  if (data.error) return <ErrorState message={errorMessage(data.error)} onRetry={() => data.refetch()} />
  if (!data.data) return null
  const { summary, earnings, payouts, currency, config } = data.data
  return (
    <div>
      <PageHeader
        eyebrow="My earnings"
        title="Earnings"
        subtitle="Your earnings are calculated by the business from completed jobs. You can view them here but cannot change them."
      />
      <div className="metrics-grid">
        <div className="metric-card metric-primary">
          <div className="metric-top"><span className="metric-label">Total earnings</span><span className="metric-icon"><Wallet size={19} /></span></div>
          <div className="metric-value">{formatMoney(summary.totalEarnedCents, currency)}</div>
          <div className="metric-hint">All recorded jobs</div>
        </div>
        <div className="metric-card metric-amber">
          <div className="metric-top"><span className="metric-label">Pending earnings</span><span className="metric-icon"><Clock size={19} /></span></div>
          <div className="metric-value">{formatMoney(summary.pendingCents, currency)}</div>
          <div className="metric-hint">Not paid out yet</div>
        </div>
        <div className="metric-card metric-teal">
          <div className="metric-top"><span className="metric-label">Paid earnings</span><span className="metric-icon"><CheckCircle2 size={19} /></span></div>
          <div className="metric-value">{formatMoney(summary.paidCents, currency)}</div>
          <div className="metric-hint">Payouts recorded by the owner</div>
        </div>
        <div className="metric-card">
          <div className="metric-top"><span className="metric-label">Earnings this month</span><span className="metric-icon"><CalendarDays size={19} /></span></div>
          <div className="metric-value">{formatMoney(summary.thisMonthCents, currency)}</div>
          <div className="metric-hint">Jobs completed this month</div>
        </div>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div><h2>Your earning method</h2><p>Set by the business owner. <strong>{METHOD_LABEL[config.method] ?? config.method}</strong></p></div>
        </div>
        <p className="field-hint">
          {config.method === 'FIXED' ? `Fixed amount per completed job: ${formatMoney(config.fixedCents, currency)}.`
            : config.method === 'PERCENT' ? `Percentage of job labour charges: ${config.percent}%.`
            : `Custom amount per completed job: ${formatMoney(config.customCents, currency)}.`}
        </p>
      </section>

      <section className="panel">
        <div className="panel-head"><div><h2>Job-wise earning history</h2><p>Each completed job with its earning and payout status.</p></div></div>
        {earnings.length === 0 ? (
          <EmptyState icon={<CircleDollarSign size={22} />} title="No earnings yet" text="Earnings appear here after you complete an assigned job." />
        ) : (
          <div className="table-wrap">
            <table className="data-table compact">
              <thead><tr><th>Job</th><th>Earned on</th><th>Method</th><th className="num">Gross</th><th className="num">Adjustment</th><th className="num">Final earning</th><th className="num">Paid</th><th>Status</th><th>Payout details</th></tr></thead>
              <tbody>
                {earnings.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <div className="cell-stack">
                        <strong>{e.jobNumber ?? 'Job removed'}</strong>
                        <span className="muted">{e.jobTitle ?? '—'}</span>
                      </div>
                    </td>
                    <td>{formatDate(e.earningDate)}</td>
                    <td>{e.method}</td>
                    <td className="num">{formatMoney(e.grossEarningCents, currency)}</td>
                    <td className="num">{e.adjustmentCents ? formatMoney(e.adjustmentCents, currency) : '—'}</td>
                    <td className="num"><strong>{formatMoney(e.finalEarningCents, currency)}</strong></td>
                    <td className="num">{formatMoney(e.paidAmountCents, currency)}</td>
                    <td><StatusBadge status={e.status} /></td>
                    <td>
                      {e.payouts && e.payouts.length > 0 ? (
                        <div className="cell-stack">
                          {e.payouts.map((p) => (
                            <span key={p.id}>{formatDate(p.payoutDate)} · {p.method} · {formatMoney(p.amountCents, currency)}{p.reference ? ` · Ref ${p.reference}` : ''}</span>
                          ))}
                        </div>
                      ) : <span className="muted">Not paid yet</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head"><div><h2>Payout history</h2><p>Payments the business has made to you.</p></div></div>
        {payouts.length === 0 ? (
          <EmptyState title="No payouts yet" text="When the owner records a payout, the date, amount and reference show here." />
        ) : (
          <div className="table-wrap">
            <table className="data-table compact">
              <thead><tr><th>Payout date</th><th>Method</th><th>Reference</th><th>Note</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {payouts.map((p) => (
                  <tr key={p.id}>
                    <td>{formatDate(p.payoutDate)}</td>
                    <td>{p.method}</td>
                    <td>{p.reference || '—'}</td>
                    <td>{p.note || '—'}</td>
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
