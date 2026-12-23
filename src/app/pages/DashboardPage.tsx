import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import {
  Activity,
  ArrowRight,
  Briefcase,
  CalendarDays,
  CheckCircle2,
  CircleDollarSign,
  Clock,
  FileText,
  Plus,
  ReceiptText,
  UserPlus,
  Users,
  Wrench,
} from 'lucide-react'

import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { formatDateShort, formatDuration, formatLongDate, formatMoney, formatTime, greetingFor, hourInTz, relativeTime } from '../format'
import { Avatar, DemoBadge, EmptyState, ErrorState, PageLoader, StatusBadge } from '../ui'

interface DashJob {
  id: string
  jobNumber: string
  title: string
  customerName: string
  technicianName: string | null
  scheduledDate: string
  startTime: string
  estimatedDurationMinutes: number
  priority: string
  status: string
  isDemo: boolean
}

interface FinanceSummaryData {
  currency: string
  summary: {
    invoicedCents: number
    collectedCents: number
    outstandingCents: number
    technicianEarningsCents: number
    technicianPendingEarningsCents: number
    technicianPayoutsCents: number
    expensesCents: number
    operatingBalanceCents: number
  }
}

function FinanceSummaryPanel({ currency }: { currency: string }) {
  const query = useQuery({ queryKey: ['finance-summary'], queryFn: () => api<FinanceSummaryData>('/finance/summary') })
  if (query.isLoading || query.error || !query.data) return null
  const s = query.data.summary
  return (
    <section className="panel">
      <div className="panel-head">
        <div>
          <h2>Financial summary</h2>
          <p>Invoiced revenue is what you billed. Collected cash is what customers paid. Expenses and technician payouts are separate recorded transactions.</p>
        </div>
        <Link to="/app/expenses" className="text-link">Expenses</Link>
      </div>
      <div className="metrics-grid">
        <MetricCard label="Total invoiced" value={formatMoney(s.invoicedCents, currency)} icon={<ReceiptText size={19} />} hint="Issued invoices, excluding drafts and cancelled" />
        <MetricCard label="Total collected" value={formatMoney(s.collectedCents, currency)} icon={<CircleDollarSign size={19} />} tone="teal" hint="Recorded customer payments" />
        <MetricCard label="Outstanding customer balances" value={formatMoney(s.outstandingCents, currency)} icon={<Clock size={19} />} tone="amber" hint="Still unpaid on issued invoices" />
        <MetricCard label="Technician earnings" value={formatMoney(s.technicianEarningsCents, currency)} icon={<Users size={19} />} hint={`${formatMoney(s.technicianPendingEarningsCents, currency)} pending payout`} />
        <MetricCard label="Technician payouts" value={formatMoney(s.technicianPayoutsCents, currency)} icon={<Users size={19} />} hint="Separate payout transactions" />
        <MetricCard label="Business expenses" value={formatMoney(s.expensesCents, currency)} icon={<FileText size={19} />} hint="Recorded expenses" />
        <MetricCard label="Operating balance" value={formatMoney(s.operatingBalanceCents, currency)} icon={<CircleDollarSign size={19} />} tone="primary" hint="Collected payments minus expenses and payouts" />
      </div>
    </section>
  )
}

interface DashData {
  role: string
  businessName: string
  timezone: string
  today: string
  metrics: { totalJobs: number; activeJobs: number; completedJobs: number; pendingPaymentsCents: number; todayJobs: number }
  todaySchedule: DashJob[]
  recentJobs: DashJob[]
  statusOverview: { status: string; count: number }[]
  recentActivity: { id: string; action: string; entityType: string; entityId: string | null; summary: string; userName: string | null; createdAt: number }[]
  technicianWorkload: { id: string; fullName: string; employmentStatus: string; skills: string[]; activeJobs: number; completedJobs: number }[]
}

const STATUS_COLORS: Record<string, string> = {
  New: '#64748b',
  Scheduled: '#2563eb',
  'In Progress': '#d97706',
  Completed: '#0d9488',
  Cancelled: '#dc2626',
}

function MetricCard({ label, value, icon, hint, tone }: { label: string; value: string | number; icon: ReactNode; hint?: string; tone?: 'primary' | 'teal' | 'amber' | 'violet' }) {
  return (
    <div className={`metric-card ${tone ? `metric-${tone}` : ''}`}>
      <div className="metric-top">
        <span className="metric-label">{label}</span>
        <span className="metric-icon">{icon}</span>
      </div>
      <div className="metric-value">{value}</div>
      {hint ? <div className="metric-hint">{hint}</div> : null}
    </div>
  )
}

function StatusOverview({ rows }: { rows: { status: string; count: number }[] }) {
  const total = rows.reduce((sum, r) => sum + r.count, 0)
  return (
    <div className="status-overview">
      {total === 0 ? (
        <EmptyState title="No jobs yet" text="Status totals will appear after you create your first job." />
      ) : (
        <>
          <div className="status-total">
            <strong>{total}</strong>
            <span>total jobs</span>
          </div>
          <div className="status-bars">
            {rows.map((row) => (
              <div className="status-bar-row" key={row.status}>
                <div className="status-bar-label">
                  <span className="dot" style={{ background: STATUS_COLORS[row.status] ?? '#64748b' }} />
                  <span>{row.status}</span>
                  <strong>{row.count}</strong>
                </div>
                <div className="progress-track">
                  <div className="progress-fill" style={{ width: `${total ? (row.count / total) * 100 : 0}%`, background: STATUS_COLORS[row.status] ?? '#64748b' }} />
                </div>
              </div>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function ScheduleList({ jobs, emptyAction }: { jobs: DashJob[]; emptyAction?: ReactNode }) {
  if (jobs.length === 0) {
    return <EmptyState icon={<CalendarDays size={22} />} title="Nothing scheduled today" text="When jobs are booked for today, they will show here in time order." action={emptyAction} />
  }
  return (
    <div className="schedule-list">
      {jobs.map((job) => (
        <Link to={`/app/jobs/${job.id}`} className="schedule-item" key={job.id}>
          <div className="schedule-time">
            <strong>{formatTime(job.startTime)}</strong>
            <span>{formatDuration(job.estimatedDurationMinutes)}</span>
          </div>
          <div className="schedule-info">
            <div className="schedule-title">
              <strong>{job.title}</strong>
              <DemoBadge show={job.isDemo} />
            </div>
            <span>{job.customerName} · {job.jobNumber}</span>
            <span className="schedule-tech">{job.technicianName ?? 'Unassigned'}</span>
          </div>
          <StatusBadge status={job.status} />
        </Link>
      ))}
    </div>
  )
}

function RecentJobsTable({ jobs }: { jobs: DashJob[] }) {
  if (jobs.length === 0) {
    return <EmptyState icon={<Briefcase size={22} />} title="No jobs yet" text="Create your first job to start tracking work." />
  }
  return (
    <div className="table-wrap">
      <table className="data-table compact">
        <thead>
          <tr>
            <th>Job</th>
            <th>Customer</th>
            <th>Technician</th>
            <th>Schedule</th>
            <th>Status</th>
          </tr>
        </thead>
        <tbody>
          {jobs.map((job) => (
            <tr key={job.id}>
              <td>
                <Link to={`/app/jobs/${job.id}`} className="cell-link">
                  <strong>{job.title}</strong>
                  <span>{job.jobNumber} <DemoBadge show={job.isDemo} /></span>
                </Link>
              </td>
              <td>{job.customerName}</td>
              <td>{job.technicianName ?? <span className="muted">Unassigned</span>}</td>
              <td>{formatDateShort(job.scheduledDate)} · {formatTime(job.startTime)}</td>
              <td><StatusBadge status={job.status} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function ActivityList({ activity }: { activity: DashData['recentActivity'] }) {
  if (activity.length === 0) {
    return <EmptyState icon={<Activity size={22} />} title="No activity yet" text="Actions such as creating jobs or recording payments will appear here." />
  }
  return (
    <ul className="activity-list">
      {activity.map((item) => (
        <li key={item.id}>
          <span className="activity-dot" />
          <div>
            <p>{item.summary}</p>
            <span>{item.userName ?? 'System'} · {relativeTime(item.createdAt)}</span>
          </div>
        </li>
      ))}
    </ul>
  )
}

export function DashboardPage() {
  const { me } = useAuth()
  const role = me!.user.role
  const dash = useQuery({ queryKey: ['dashboard'], queryFn: () => api<DashData>('/dashboard') })

  if (dash.isLoading) return <PageLoader label="Loading your dashboard…" />
  if (dash.error) return <ErrorState message={errorMessage(dash.error)} onRetry={() => dash.refetch()} />
  if (!dash.data) return null
  const data = dash.data
  const currency = me!.business.currency
  const greeting = greetingFor(hourInTz(me!.business.timezone))
  const firstName = me!.user.name.split(' ')[0]
  const demoNote = me!.demo.hasDemo ? 'Includes sample data' : undefined

  if (role === 'TECHNICIAN') {
    return (
      <div className="tech-dashboard">
        <section className="tech-hero">
          <div>
            <div className="page-eyebrow">{formatLongDate(data.today)}</div>
            <h1>{greeting}, {firstName}</h1>
            <p>{data.metrics.todayJobs > 0 ? `You have ${data.metrics.todayJobs} job${data.metrics.todayJobs === 1 ? '' : 's'} on your schedule today.` : 'You have no jobs scheduled for today.'}</p>
          </div>
          <Link to="/app/jobs" className="btn btn-teal">
            View my jobs <ArrowRight size={16} />
          </Link>
        </section>

        <div className="metrics-grid tech-metrics">
          <MetricCard label="Today's jobs" value={data.metrics.todayJobs} icon={<CalendarDays size={19} />} tone="teal" hint={demoNote} />
          <MetricCard label="Active jobs" value={data.metrics.activeJobs} icon={<Clock size={19} />} />
          <MetricCard label="Completed jobs" value={data.metrics.completedJobs} icon={<CheckCircle2 size={19} />} />
          <MetricCard label="Total assigned" value={data.metrics.totalJobs} icon={<Briefcase size={19} />} />
        </div>

        <section className="panel tech-today-panel">
          <div className="panel-head">
            <div>
              <h2>Today’s schedule</h2>
              <p>Your assigned jobs for {formatLongDate(data.today)}.</p>
            </div>
            <Link to="/app/calendar" className="text-link">Open schedule</Link>
          </div>
          <ScheduleList jobs={data.todaySchedule} emptyAction={<Link to="/app/jobs" className="btn btn-secondary btn-sm">See all my jobs</Link>} />
        </section>

        <div className="dashboard-grid">
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Recently updated jobs</h2>
                <p>Your latest assigned work.</p>
              </div>
              <Link to="/app/jobs" className="text-link">All jobs</Link>
            </div>
            <RecentJobsTable jobs={data.recentJobs} />
          </section>
          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>My job status</h2>
                <p>Where your assigned jobs stand.</p>
              </div>
            </div>
            <StatusOverview rows={data.statusOverview} />
          </section>
        </div>

        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Recent activity on my jobs</h2>
              <p>Notes, status changes and updates from the team.</p>
            </div>
          </div>
          <ActivityList activity={data.recentActivity} />
        </section>
      </div>
    )
  }

  return (
    <div className="staff-dashboard">
      <div className="dash-head">
        <div>
          <div className="page-eyebrow">{formatLongDate(data.today)}</div>
          <h1>{greeting}, {firstName}</h1>
          <p>Here is what is happening at {data.businessName} today.</p>
        </div>
        <div className="quick-actions">
          <Link to="/app/jobs?new=1" className="btn btn-primary"><Plus size={16} /> Create Job</Link>
          <Link to="/app/customers?new=1" className="btn btn-secondary"><UserPlus size={16} /> Add Customer</Link>
          {role === 'OWNER' ? <Link to="/app/technicians?new=1" className="btn btn-secondary"><Wrench size={16} /> Add Technician</Link> : null}
          <Link to="/app/estimates?new=1" className="btn btn-secondary"><FileText size={16} /> Create Estimate</Link>
          <Link to="/app/invoices?new=1" className="btn btn-secondary"><ReceiptText size={16} /> Create Invoice</Link>
        </div>
      </div>

      <div className="metrics-grid">
        <MetricCard label="Total Jobs" value={data.metrics.totalJobs} icon={<Briefcase size={19} />} hint={demoNote} />
        <MetricCard label="Active Jobs" value={data.metrics.activeJobs} icon={<Clock size={19} />} tone="primary" hint="New, scheduled or in progress" />
        <MetricCard label="Completed Jobs" value={data.metrics.completedJobs} icon={<CheckCircle2 size={19} />} tone="teal" hint="All time" />
        <MetricCard label="Pending Payments" value={formatMoney(data.metrics.pendingPaymentsCents, currency)} icon={<CircleDollarSign size={19} />} tone="amber" hint="Outstanding on sent invoices" />
      </div>

      <FinanceSummaryPanel currency={currency} />

      <div className="dashboard-grid">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Today’s Schedule</h2>
              <p>Jobs booked for {formatLongDate(data.today)}.</p>
            </div>
            <Link to="/app/calendar" className="text-link">Open calendar</Link>
          </div>
          <ScheduleList jobs={data.todaySchedule} emptyAction={<Link to="/app/jobs?new=1" className="btn btn-primary btn-sm"><Plus size={15} /> Create job</Link>} />
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Job Status Overview</h2>
              <p>All jobs by current status.</p>
            </div>
          </div>
          <StatusOverview rows={data.statusOverview} />
        </section>
      </div>

      <div className="dashboard-grid dashboard-grid-wide">
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Recent Jobs</h2>
              <p>The newest jobs in this workspace.</p>
            </div>
            <Link to="/app/jobs" className="text-link">View all jobs</Link>
          </div>
          <RecentJobsTable jobs={data.recentJobs} />
        </section>
        <section className="panel">
          <div className="panel-head">
            <div>
              <h2>Technician Workload</h2>
              <p>Active and completed jobs per technician.</p>
            </div>
            <Link to="/app/technicians" className="text-link">All technicians</Link>
          </div>
          {data.technicianWorkload.length === 0 ? (
            <EmptyState icon={<Users size={22} />} title="No technicians yet" text="Add a technician, then assign work from the Jobs page." action={role === 'OWNER' ? <Link to="/app/technicians?new=1" className="btn btn-primary btn-sm"><Plus size={15} /> Add technician</Link> : undefined} />
          ) : (
            <div className="workload-list">
              {data.technicianWorkload.map((tech) => {
                const max = Math.max(1, ...data.technicianWorkload.map((t) => t.activeJobs))
                return (
                  <Link to={`/app/technicians/${tech.id}`} className="workload-item" key={tech.id}>
                    <Avatar name={tech.fullName} size="sm" />
                    <div className="workload-info">
                      <div className="workload-top">
                        <strong>{tech.fullName}</strong>
                        <span>{tech.employmentStatus === 'Inactive' ? 'Inactive' : `${tech.activeJobs} active · ${tech.completedJobs} done`}</span>
                      </div>
                      <div className="progress-track">
                        <div className="progress-fill teal" style={{ width: `${(tech.activeJobs / max) * 100}%` }} />
                      </div>
                      <span className="workload-skills">{tech.skills.slice(0, 3).join(' · ') || 'No skills listed'}</span>
                    </div>
                  </Link>
                )
              })}
            </div>
          )}
        </section>
      </div>

      <section className="panel">
        <div className="panel-head">
          <div>
            <h2>Recent Activity</h2>
            <p>The latest actions taken in your workspace.</p>
          </div>
        </div>
        <ActivityList activity={data.recentActivity} />
      </section>
    </div>
  )
}
