import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Building2, FileText, Mail, MapPin, Pencil, Phone, Plus, ReceiptText, Trash2 } from 'lucide-react'

import type { Customer } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { CustomerFormModal } from '../components/CustomerFormModal'
import { formatDateShort, formatMoney, formatTime } from '../format'
import { ConfirmDialog, DemoBadge, EmptyState, ErrorState, PageLoader, StatusBadge, useToast } from '../ui'

interface CustomerDetailResponse {
  customer: Customer
  jobs: { id: string; jobNumber: string; title: string; scheduledDate: string; startTime: string; status: string; priority: string; technicianName: string | null; isDemo: boolean }[]
  estimates: { id: string; estimateNumber: string; status: string; issueDate: string; expirationDate: string; totalCents: number; isDemo: boolean }[]
  invoices: { id: string; invoiceNumber: string; status: string; issueDate: string; dueDate: string; totalCents: number; paidAmountCents: number; outstandingCents: number; isDemo: boolean }[]
}

export function CustomerDetailPage() {
  const { id = '' } = useParams()
  const { me } = useAuth()
  const currency = me!.business.currency
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const detail = useQuery({ queryKey: ['customer', id], queryFn: () => api<CustomerDetailResponse>(`/customers/${id}`), enabled: Boolean(id) })

  if (detail.isLoading) return <PageLoader label="Loading customer…" />
  if (detail.error) {
    return (
      <div>
        <Link to="/app/customers" className="back-link"><ArrowLeft size={16} /> Back to customers</Link>
        <ErrorState message={errorMessage(detail.error)} onRetry={() => detail.refetch()} />
      </div>
    )
  }
  if (!detail.data) return null
  const { customer: c, jobs, estimates, invoices } = detail.data
  const fullName = `${c.firstName} ${c.lastName}`

  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/customers/${c.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${fullName} deleted.`)
      navigate('/app/customers')
    } catch (error) {
      setDeleteError(errorMessage(error))
      setDeleting(false)
    }
  }

  return (
    <div>
      <Link to="/app/customers" className="back-link"><ArrowLeft size={16} /> Back to customers</Link>
      <div className="detail-top">
        <div>
          <div className="detail-number">Customer <DemoBadge show={c.isDemo} /></div>
          <h1>{fullName}</h1>
          <p className="detail-sub">{c.companyName || 'Individual customer'}</p>
        </div>
        <div className="page-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setEditOpen(true)}><Pencil size={16} /> Edit customer</button>
          <button type="button" className="btn btn-danger-outline" onClick={() => { setDeleteError(null); setDeleteOpen(true) }}><Trash2 size={16} /> Delete</button>
        </div>
      </div>

      <div className="metrics-grid metrics-3">
        <div className="metric-card"><div className="metric-top"><span className="metric-label">Total invoiced</span></div><div className="metric-value">{formatMoney(c.totalInvoicedCents ?? 0, currency)}</div><div className="metric-hint">Issued invoices, excluding drafts and cancelled</div></div>
        <div className="metric-card metric-amber"><div className="metric-top"><span className="metric-label">Outstanding balance</span></div><div className="metric-value">{formatMoney(c.outstandingCents ?? 0, currency)}</div><div className="metric-hint">Unpaid balance on issued invoices</div></div>
        <div className="metric-card"><div className="metric-top"><span className="metric-label">Jobs</span></div><div className="metric-value">{c.jobCount ?? jobs.length}</div><div className="metric-hint">All jobs for this customer</div></div>
      </div>

      <div className="detail-grid">
        <div className="detail-main">
          <section className="panel">
            <div className="panel-head">
              <div><h2>Job history</h2><p>Every job booked for this customer.</p></div>
              <Link to={`/app/jobs?new=1&customerId=${c.id}`} className="btn btn-secondary btn-sm"><Plus size={15} /> New job</Link>
            </div>
            {jobs.length === 0 ? (
              <EmptyState title="No jobs yet" text="Create a job for this customer and it will show here." action={<Link to={`/app/jobs?new=1&customerId=${c.id}`} className="btn btn-primary btn-sm"><Plus size={15} /> Create job</Link>} />
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead><tr><th>Job</th><th>Schedule</th><th>Technician</th><th>Priority</th><th>Status</th><th /></tr></thead>
                  <tbody>
                    {jobs.map((j) => (
                      <tr key={j.id}>
                        <td><Link to={`/app/jobs/${j.id}`} className="cell-link"><strong>{j.title} <DemoBadge show={j.isDemo} /></strong><span>{j.jobNumber}</span></Link></td>
                        <td className="nowrap">{formatDateShort(j.scheduledDate)} · {formatTime(j.startTime)}</td>
                        <td>{j.technicianName ?? <span className="muted">Unassigned</span>}</td>
                        <td>{j.priority}</td>
                        <td><StatusBadge status={j.status} /></td>
                        <td><Link to={`/app/jobs/${j.id}`} className="btn btn-ghost btn-sm">Open</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div><h2>Estimates</h2><p>Quotes prepared for this customer.</p></div>
              <Link to={`/app/estimates?new=1&customerId=${c.id}`} className="btn btn-secondary btn-sm"><Plus size={15} /> New estimate</Link>
            </div>
            {estimates.length === 0 ? (
              <EmptyState icon={<FileText size={22} />} title="No estimates yet" text="Create an estimate and send it for approval." action={<Link to={`/app/estimates?new=1&customerId=${c.id}`} className="btn btn-primary btn-sm"><Plus size={15} /> Create estimate</Link>} />
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead><tr><th>Estimate</th><th>Issued</th><th>Expires</th><th>Status</th><th>Total</th><th /></tr></thead>
                  <tbody>
                    {estimates.map((e) => (
                      <tr key={e.id}>
                        <td><Link to={`/app/estimates/${e.id}`} className="cell-link"><strong>{e.estimateNumber} <DemoBadge show={e.isDemo} /></strong></Link></td>
                        <td>{formatDateShort(e.issueDate)}</td>
                        <td>{formatDateShort(e.expirationDate)}</td>
                        <td><StatusBadge status={e.status} /></td>
                        <td><strong>{formatMoney(e.totalCents, currency)}</strong></td>
                        <td><Link to={`/app/estimates/${e.id}`} className="btn btn-ghost btn-sm">Open</Link></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div><h2>Invoices</h2><p>Billing records and payment status.</p></div>
              <Link to={`/app/invoices?new=1&customerId=${c.id}`} className="btn btn-secondary btn-sm"><Plus size={15} /> New invoice</Link>
            </div>
            {invoices.length === 0 ? (
              <EmptyState icon={<ReceiptText size={22} />} title="No invoices yet" text="Create an invoice for completed work." action={<Link to={`/app/invoices?new=1&customerId=${c.id}`} className="btn btn-primary btn-sm"><Plus size={15} /> Create invoice</Link>} />
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead><tr><th>Invoice</th><th>Issued</th><th>Due</th><th>Status</th><th>Total</th><th>Balance</th><th /></tr></thead>
                  <tbody>
                    {invoices.map((inv) => (
                      <tr key={inv.id}>
                        <td><Link to={`/app/invoices/${inv.id}`} className="cell-link"><strong>{inv.invoiceNumber} <DemoBadge show={inv.isDemo} /></strong></Link></td>
                        <td>{formatDateShort(inv.issueDate)}</td>
                        <td>{formatDateShort(inv.dueDate)}</td>
                        <td><StatusBadge status={inv.status} /></td>
                        <td>{formatMoney(inv.totalCents, currency)}</td>
                        <td className={inv.outstandingCents > 0 ? 'text-danger strong' : 'muted'}>{formatMoney(inv.outstandingCents, currency)}</td>
                        <td><Link to={`/app/invoices/${inv.id}`} className="btn btn-ghost btn-sm">Open</Link></td>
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
            <h2 className="panel-title">Contact information</h2>
            <ul className="contact-side">
              <li><Phone size={16} /><div><span>Phone</span>{c.phone ? <a href={`tel:${c.phone}`} className="text-link">{c.phone}</a> : <strong className="muted">Not added</strong>}</div></li>
              <li><Mail size={16} /><div><span>Email</span>{c.email ? <a href={`mailto:${c.email}`} className="text-link">{c.email}</a> : <strong className="muted">Not added</strong>}</div></li>
              <li><Building2 size={16} /><div><span>Company</span><strong>{c.companyName || '—'}</strong></div></li>
              <li><MapPin size={16} /><div><span>Billing address</span><strong className="pre-line">{c.billingAddress || '—'}</strong></div></li>
              <li><MapPin size={16} /><div><span>Service address</span><strong className="pre-line">{c.serviceAddress || '—'}</strong></div></li>
            </ul>
            {c.notes ? <div className="internal-note"><strong>Customer notes</strong><p>{c.notes}</p></div> : null}
          </section>
        </aside>
      </div>

      {editOpen ? <CustomerFormModal customer={c} onClose={() => setEditOpen(false)} /> : null}
      {deleteOpen ? (
        <ConfirmDialog
          title={`Delete ${fullName}?`}
          message="This removes the customer permanently. Customers with jobs, estimates or invoices cannot be deleted until those records are removed."
          confirmLabel="Delete customer"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteOpen(false) }}
        />
      ) : null}
    </div>
  )
}
