import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BarChart3, CalendarDays, CheckCircle2, CircleDollarSign, Clock, Download, FileText, ReceiptText, TrendingUp, Users, XCircle } from 'lucide-react'

import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { formatDateShort, formatMoney, reportPresetRange } from '../format'
import { EmptyState, ErrorState, InlineError, PageHeader, PageLoader, StatusBadge } from '../ui'

interface ReportData {
  from: string
  to: string
  today: string
  timezone: string
  currency: string
  bucket: 'day' | 'month'
  summary: {
    jobsScheduled: number
    jobsCompleted: number
    jobsActive: number
    jobsCancelled: number
    invoicedCents: number
    collectedCents: number
    outstandingCents: number
    overdueCents: number
    draftInvoicesCents: number
    estimatesApprovedCount: number
    estimatesApprovedCents: number
    estimatesDeclinedCount: number
    estimatesDeclinedCents: number
  }
  jobsCompletedOverTime: { label: string; count: number }[]
  jobsByStatus: { status: string; count: number }[]
  technicianWorkload: { id: string; fullName: string; employmentStatus: string; active: number; completed: number; cancelled: number; total: number }[]
  paymentsByMethod: { method: string; count: number; totalCents: number }[]
  estimatesByStatus: { status: string; count: number; totalCents: number }[]
}

const STATUS_COLORS: Record<string, string> = {
  New: '#64748b',
  Scheduled: '#2563eb',
  'In Progress': '#d97706',
  Completed: '#0d9488',
  Cancelled: '#dc2626',
  Draft: '#94a3b8',
  Sent: '#2563eb',
  Approved: '#0d9488',
  Declined: '#dc2626',
  Expired: '#d97706',
}

const PRESETS: { id: string; label: string }[] = [
  { id: 'this_week', label: 'This week' },
  { id: 'this_month', label: 'This month' },
  { id: 'last_30', label: 'Last 30 days' },
  { id: 'custom', label: 'Custom range' },
]

function csvCell(value: string | number): string {
  let s = String(value)
  if (typeof value === 'string' && /^[=+\-@]/.test(s)) s = `'${s}`
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

function moneyPlain(cents: number): string {
  return (cents / 100).toFixed(2)
}

function downloadCsv(data: ReportData) {
  const m = data.summary
  const rows: (string | number)[][] = [
    ['CrewFlow report'],
    ['From', data.from],
    ['To', data.to],
    ['Currency', data.currency],
    ['Time zone', data.timezone],
    [],
    ['Summary'],
    ['Metric', 'Value'],
    ['Jobs scheduled in range', m.jobsScheduled],
    ['Jobs completed in range', m.jobsCompleted],
    ['Active jobs (scheduled in range)', m.jobsActive],
    ['Cancelled jobs (scheduled in range)', m.jobsCancelled],
    [`Invoiced revenue (${data.currency}, issued in range, excl. drafts/cancelled)`, moneyPlain(m.invoicedCents)],
    [`Payments collected (${data.currency}, payments dated in range)`, moneyPlain(m.collectedCents)],
    [`Outstanding balance (${data.currency}, invoices issued in range)`, moneyPlain(m.outstandingCents)],
    [`Overdue balance (${data.currency})`, moneyPlain(m.overdueCents)],
    [`Draft invoices, not counted as revenue (${data.currency})`, moneyPlain(m.draftInvoicesCents)],
    ['Estimates approved (count, issued in range)', m.estimatesApprovedCount],
    [`Estimates approved value (${data.currency})`, moneyPlain(m.estimatesApprovedCents)],
    ['Estimates declined (count, issued in range)', m.estimatesDeclinedCount],
    [`Estimates declined value (${data.currency})`, moneyPlain(m.estimatesDeclinedCents)],
    [],
    [`Jobs completed over time (by ${data.bucket})`],
    [data.bucket === 'month' ? 'Month' : 'Date', 'Jobs completed'],
    ...data.jobsCompletedOverTime.map((b) => [b.label, b.count]),
    [],
    ['Jobs by status (scheduled in range)'],
    ['Status', 'Jobs'],
    ...data.jobsByStatus.map((s) => [s.status, s.count]),
    [],
    ['Technician workload (jobs scheduled in range)'],
    ['Technician', 'Employment status', 'Active', 'Completed', 'Cancelled', 'Total'],
    ...data.technicianWorkload.map((t) => [t.fullName, t.employmentStatus, t.active, t.completed, t.cancelled, t.total]),
    [],
    ['Estimates by status (issued in range)'],
    ['Status', 'Count', `Value (${data.currency})`],
    ...data.estimatesByStatus.map((e) => [e.status, e.count, moneyPlain(e.totalCents)]),
    [],
    ['Recorded payments by method (payments dated in range)'],
    ['Method', 'Count', `Amount (${data.currency})`],
    ...data.paymentsByMethod.map((p) => [p.method, p.count, moneyPlain(p.totalCents)]),
  ]
  const csv = '\ufeff' + rows.map((row) => row.map(csvCell).join(',')).join('\r\n')
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = `crewflow-report-${data.from}-to-${data.to}.csv`
  document.body.appendChild(a)
  a.click()
  document.body.removeChild(a)
  URL.revokeObjectURL(url)
}

function CompletedChart({ data, bucket, currency, timezone }: { data: { label: string; count: number }[]; bucket: 'day' | 'month'; currency: string; timezone: string }) {
  const total = data.reduce((sum, b) => sum + b.count, 0)
  if (data.length === 0) return <EmptyState icon={<BarChart3 size={22} />} title="No data in this range" />
  const max = Math.max(1, ...data.map((b) => b.count))
  const labelEvery = Math.max(1, Math.ceil(data.length / 8))
  const labelFor = (label: string) => {
    if (bucket === 'month') {
      const [y, m] = label.split('-').map(Number)
      return new Date(Date.UTC(y, (m ?? 1) - 1, 1)).toLocaleString('en-US', { month: 'short', year: '2-digit', timeZone: 'UTC' })
    }
    return formatDateShort(label)
  }
  return (
    <div>
      <div className="chart-summary"><strong>{total}</strong> job{total === 1 ? '' : 's'} completed in this range</div>
      <div className="bar-chart" role="img" aria-label={`Jobs completed over time. Total ${total}.`}>
        {data.map((b, i) => (
          <div className="bar-col" key={b.label} title={`${b.label}: ${b.count} completed`}>
            <div className="bar-track">
              <div className="bar-fill" style={{ height: `${(b.count / max) * 100}%` }} />
            </div>
            <span className="bar-value">{b.count > 0 ? b.count : ''}</span>
            <span className="bar-label">{i % labelEvery === 0 || i === data.length - 1 ? labelFor(b.label) : ''}</span>
          </div>
        ))}
      </div>
      <p className="chart-note">Completed jobs grouped by completion date in {timezone.replace(/_/g, ' ')}. Zero-count {bucket === 'month' ? 'months' : 'days'} are shown to keep the timeline accurate. Amounts are in {currency}.</p>
    </div>
  )
}

function Breakdown({ rows, totalLabel, emptyText }: { rows: { label: string; count: number; color?: string }[]; totalLabel: string; emptyText: string }) {
  const total = rows.reduce((sum, r) => sum + r.count, 0)
  if (total === 0) return <EmptyState title="No records in this range" text={emptyText} />
  return (
    <div className="status-bars">
      {rows.map((row) => (
        <div className="status-bar-row" key={row.label}>
          <div className="status-bar-label">
            <span className="dot" style={{ background: row.color ?? '#64748b' }} />
            <span>{row.label}</span>
            <strong>{row.count}</strong>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${(row.count / total) * 100}%`, background: row.color ?? '#64748b' }} />
          </div>
        </div>
      ))}
      <p className="field-hint" style={{ marginTop: 10 }}>{totalLabel}: <strong>{total}</strong></p>
    </div>
  )
}

export function ReportsPage() {
  const { me } = useAuth()
  const timezone = me!.business.timezone
  const initialMonth = useMemo(() => reportPresetRange('this_month', timezone), [timezone])
  const [preset, setPreset] = useState('this_month')
  const [customFrom, setCustomFrom] = useState(initialMonth.from)
  const [customTo, setCustomTo] = useState(initialMonth.to)

  const range = useMemo(() => (preset === 'custom' ? { from: customFrom, to: customTo } : reportPresetRange(preset, timezone)), [preset, customFrom, customTo, timezone])
  const customInvalid = preset === 'custom' && (!customFrom || !customTo || customFrom > customTo)

  const report = useQuery({
    queryKey: ['reports', range.from, range.to],
    queryFn: () => api<ReportData>(`/reports?from=${encodeURIComponent(range.from)}&to=${encodeURIComponent(range.to)}`),
    enabled: !customInvalid,
  })

  const data = report.data
  const currency = data?.currency ?? me!.business.currency

  return (
    <div>
      <PageHeader
        eyebrow="Insights"
        title="Reports"
        subtitle="Operational and financial totals calculated from your jobs, invoices, payments and estimates."
        actions={
          <button type="button" className="btn btn-secondary" onClick={() => data && downloadCsv(data)} disabled={!data}>
            <Download size={16} /> Export CSV
          </button>
        }
      />

      <div className="reports-filter panel">
        <div className="preset-row">
          {PRESETS.map((p) => (
            <button key={p.id} type="button" className={`preset-btn ${preset === p.id ? 'active' : ''}`} onClick={() => setPreset(p.id)}>
              {p.label}
            </button>
          ))}
        </div>
        {preset === 'custom' ? (
          <div className="custom-range">
            <label className="inline-date"><span>From</span><input type="date" value={customFrom} onChange={(e) => setCustomFrom(e.target.value)} /></label>
            <label className="inline-date"><span>To</span><input type="date" value={customTo} onChange={(e) => setCustomTo(e.target.value)} /></label>
          </div>
        ) : null}
        <div className="range-caption"><CalendarDays size={15} /> Showing {formatDateShort(range.from)} – {formatDateShort(range.to)} ({timezone.replace(/_/g, ' ')})</div>
        {customInvalid ? <InlineError message="Start date must be on or before the end date. Choose a valid custom range." /> : null}
      </div>

      {customInvalid ? null : report.isLoading ? (
        <div className="panel"><PageLoader label="Calculating report…" /></div>
      ) : report.error ? (
        <ErrorState message={errorMessage(report.error)} onRetry={() => report.refetch()} />
      ) : !data ? null : (
        <>
          <div className="metrics-grid">
            <div className="metric-card metric-teal">
              <div className="metric-top"><span className="metric-label">Jobs completed</span><span className="metric-icon"><CheckCircle2 size={19} /></span></div>
              <div className="metric-value">{data.summary.jobsCompleted}</div>
              <div className="metric-hint">Completed in this range</div>
            </div>
            <div className="metric-card">
              <div className="metric-top"><span className="metric-label">Jobs scheduled</span><span className="metric-icon"><Clock size={19} /></span></div>
              <div className="metric-value">{data.summary.jobsScheduled}</div>
              <div className="metric-hint">{data.summary.jobsActive} active · {data.summary.jobsCancelled} cancelled</div>
            </div>
            <div className="metric-card metric-primary">
              <div className="metric-top"><span className="metric-label">Invoiced revenue</span><span className="metric-icon"><ReceiptText size={19} /></span></div>
              <div className="metric-value">{formatMoney(data.summary.invoicedCents, currency)}</div>
              <div className="metric-hint">Invoices issued in range · excludes drafts &amp; cancelled</div>
            </div>
            <div className="metric-card metric-amber">
              <div className="metric-top"><span className="metric-label">Payments collected</span><span className="metric-icon"><CircleDollarSign size={19} /></span></div>
              <div className="metric-value">{formatMoney(data.summary.collectedCents, currency)}</div>
              <div className="metric-hint">Recorded payments dated in range</div>
            </div>
          </div>

          <div className="reports-split panel">
            <div className="reports-split-item">
              <span className="split-label"><ReceiptText size={16} /> Invoiced revenue</span>
              <strong>{formatMoney(data.summary.invoicedCents, currency)}</strong>
              <p>Total of invoices issued in this range, excluding drafts and cancelled invoices.</p>
            </div>
            <div className="reports-split-divider" aria-hidden="true" />
            <div className="reports-split-item collected">
              <span className="split-label"><CircleDollarSign size={16} /> Payments collected</span>
              <strong>{formatMoney(data.summary.collectedCents, currency)}</strong>
              <p>Payments actually recorded with a payment date in this range. This can differ from invoiced revenue: an invoice may be unpaid, or paid in a different period.</p>
            </div>
            <div className="reports-split-divider" aria-hidden="true" />
            <div className="reports-split-item outstanding">
              <span className="split-label"><TrendingUp size={16} /> Outstanding balance</span>
              <strong>{formatMoney(data.summary.outstandingCents, currency)}</strong>
              <p>Still unpaid on invoices issued in this range. Overdue portion: <strong>{formatMoney(data.summary.overdueCents, currency)}</strong>.</p>
            </div>
          </div>

          <section className="panel">
            <div className="panel-head">
              <div><h2>Jobs completed over time</h2><p>Completed jobs by {data.bucket === 'month' ? 'month' : 'day'} for the selected range.</p></div>
            </div>
            <CompletedChart data={data.jobsCompletedOverTime} bucket={data.bucket} currency={currency} timezone={data.timezone} />
          </section>

          <div className="reports-two-col">
            <section className="panel">
              <div className="panel-head">
                <div><h2>Jobs by status</h2><p>Jobs scheduled in this range, by their current status.</p></div>
              </div>
              <Breakdown
                rows={data.jobsByStatus.map((s) => ({ label: s.status, count: s.count, color: STATUS_COLORS[s.status] }))}
                totalLabel="Jobs scheduled in range"
                emptyText="No jobs are scheduled in this date range."
              />
            </section>

            <section className="panel">
              <div className="panel-head">
                <div><h2>Estimates</h2><p>Estimates issued in this range.</p></div>
              </div>
              <div className="estimate-summary">
                <div className="estimate-outcome approved">
                  <CheckCircle2 size={18} />
                  <div><span>Approved</span><strong>{data.summary.estimatesApprovedCount}</strong><small>{formatMoney(data.summary.estimatesApprovedCents, currency)}</small></div>
                </div>
                <div className="estimate-outcome declined">
                  <XCircle size={18} />
                  <div><span>Declined</span><strong>{data.summary.estimatesDeclinedCount}</strong><small>{formatMoney(data.summary.estimatesDeclinedCents, currency)}</small></div>
                </div>
              </div>
              <Breakdown
                rows={data.estimatesByStatus.map((e) => ({ label: e.status, count: e.count, color: STATUS_COLORS[e.status] }))}
                totalLabel="Estimates issued in range"
                emptyText="No estimates were issued in this date range."
              />
            </section>
          </div>

          <div className="reports-two-col">
            <section className="panel">
              <div className="panel-head">
                <div><h2>Technician workload</h2><p>Jobs scheduled in this range for each technician.</p></div>
                <Users size={18} className="muted" />
              </div>
              {data.technicianWorkload.length === 0 ? (
                <EmptyState title="No technicians yet" text="Add technicians to see their workload here." />
              ) : (
                <div className="table-wrap">
                  <table className="data-table compact">
                    <thead><tr><th>Technician</th><th className="num">Active</th><th className="num">Completed</th><th className="num">Cancelled</th><th className="num">Total</th></tr></thead>
                    <tbody>
                      {data.technicianWorkload.map((t) => (
                        <tr key={t.id}>
                          <td><strong>{t.fullName}</strong> {t.employmentStatus === 'Inactive' ? <StatusBadge status="Inactive" /> : null}</td>
                          <td className="num">{t.active}</td>
                          <td className="num">{t.completed}</td>
                          <td className="num">{t.cancelled}</td>
                          <td className="num"><strong>{t.total}</strong></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </section>

            <section className="panel">
              <div className="panel-head">
                <div><h2>Recorded payments</h2><p>Payments received in this range, grouped by method.</p></div>
                <FileText size={18} className="muted" />
              </div>
              {data.paymentsByMethod.length === 0 ? (
                <EmptyState title="No payments recorded" text="No payments have a payment date in this range." />
              ) : (
                <>
                  <div className="collected-total"><span>Total collected in range</span><strong>{formatMoney(data.summary.collectedCents, currency)}</strong></div>
                  <div className="table-wrap">
                    <table className="data-table compact">
                      <thead><tr><th>Method</th><th className="num">Payments</th><th className="num">Amount</th></tr></thead>
                      <tbody>
                        {data.paymentsByMethod.map((p) => (
                          <tr key={p.method}>
                            <td>{p.method}</td>
                            <td className="num">{p.count}</td>
                            <td className="num"><strong>{formatMoney(p.totalCents, currency)}</strong></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {data.summary.draftInvoicesCents > 0 ? (
                <p className="field-hint" style={{ marginTop: 12 }}>Draft invoices in this range total {formatMoney(data.summary.draftInvoicesCents, currency)}. They are not included in invoiced revenue, outstanding balances or pending payments.</p>
              ) : null}
            </section>
          </div>
        </>
      )}
    </div>
  )
}
