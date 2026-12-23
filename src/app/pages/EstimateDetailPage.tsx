import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, ArrowRight, CheckCircle2, FileText, Loader2, Pencil, Trash2, XCircle } from 'lucide-react'

import type { Estimate } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { EstimateFormModal } from '../components/FinanceModals'
import { formatDate, formatMoney, formatQuantity } from '../format'
import { ConfirmDialog, DemoBadge, ErrorState, PageLoader, StatusBadge, useToast } from '../ui'

export function EstimateDetailPage() {
  const { id = '' } = useParams()
  const { me } = useAuth()
  const currency = me!.business.currency
  const taxLabel = me!.settings?.taxLabel ?? 'Tax'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [convertOpen, setConvertOpen] = useState(false)
  const [converting, setConverting] = useState(false)
  const [convertError, setConvertError] = useState<string | null>(null)
  const [statusBusy, setStatusBusy] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)

  const detail = useQuery({ queryKey: ['estimate', id], queryFn: () => api<{ estimate: Estimate }>(`/estimates/${id}`), enabled: Boolean(id) })

  if (detail.isLoading) return <PageLoader label="Loading estimate…" />
  if (detail.error) {
    return (
      <div>
        <Link to="/app/estimates" className="back-link"><ArrowLeft size={16} /> Back to estimates</Link>
        <ErrorState message={errorMessage(detail.error)} onRetry={() => detail.refetch()} />
      </div>
    )
  }
  if (!detail.data) return null
  const e = detail.data.estimate
  const items = e.items ?? []

  const updateStatus = async (nextStatus: string) => {
    setStatusBusy(nextStatus)
    setActionError(null)
    try {
      await api(`/estimates/${e.id}`, { method: 'PATCH', body: { status: nextStatus } })
      queryClient.invalidateQueries()
      toast.push(`${e.estimateNumber} marked as ${nextStatus}.`)
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setStatusBusy(null)
    }
  }

  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/estimates/${e.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${e.estimateNumber} deleted.`)
      navigate('/app/estimates')
    } catch (error) {
      setDeleteError(errorMessage(error))
      setDeleting(false)
    }
  }

  const confirmConvert = async () => {
    setConverting(true)
    setConvertError(null)
    try {
      const res = await api<{ invoiceId: string; invoiceNumber: string }>(`/estimates/${e.id}/convert`, { method: 'POST' })
      queryClient.invalidateQueries()
      toast.push(`${e.estimateNumber} converted to draft invoice ${res.invoiceNumber}.`)
      setConvertOpen(false)
      navigate(`/app/invoices/${res.invoiceId}`)
    } catch (error) {
      setConvertError(errorMessage(error))
    } finally {
      setConverting(false)
    }
  }

  return (
    <div>
      <Link to="/app/estimates" className="back-link"><ArrowLeft size={16} /> Back to estimates</Link>
      <div className="detail-top">
        <div>
          <div className="detail-number">Estimate {e.estimateNumber} <DemoBadge show={e.isDemo} /></div>
          <h1>{e.customerName}</h1>
          <div className="detail-badges">
            <StatusBadge status={e.status} />
            <span className="detail-total">{formatMoney(e.totalCents, currency)}</span>
          </div>
        </div>
        {!e.convertedInvoiceId ? (
          <div className="page-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setEditOpen(true)}><Pencil size={16} /> Edit estimate</button>
            {e.status === 'Approved' ? (
              <button type="button" className="btn btn-teal" onClick={() => { setConvertError(null); setConvertOpen(true) }}><ArrowRight size={16} /> Convert to invoice</button>
            ) : null}
            <button type="button" className="btn btn-danger-outline" onClick={() => { setDeleteError(null); setDeleteOpen(true) }}><Trash2 size={16} /> Delete</button>
          </div>
        ) : (
          <div className="page-actions">
            <Link to={`/app/invoices/${e.convertedInvoiceId}`} className="btn btn-primary"><ArrowRight size={16} /> View invoice</Link>
          </div>
        )}
      </div>

      {e.convertedInvoiceId ? (
        <div className="notice notice-success">
          <CheckCircle2 size={18} />
          <div><strong>Converted to an invoice</strong><p>This estimate was converted and can no longer be edited. The invoice keeps its own copy of the line items and totals.</p></div>
        </div>
      ) : null}

      {!e.convertedInvoiceId && (e.status === 'Draft' || e.status === 'Sent') ? (
        <div className="panel quick-status-panel">
          <div className="quick-status-text">
            <strong>Next step</strong>
            <span>{e.status === 'Draft' ? 'Mark this estimate as sent when you give it to the customer.' : 'Record the customer’s answer so you can convert approved work.'}</span>
          </div>
          <div className="quick-status-actions">
            {e.status === 'Draft' ? (
              <button type="button" className="btn btn-primary btn-sm" disabled={statusBusy !== null} onClick={() => updateStatus('Sent')}>
                {statusBusy === 'Sent' ? <Loader2 size={15} className="spin" /> : <ArrowRight size={15} />} Mark as sent
              </button>
            ) : null}
            {e.status === 'Sent' ? (
              <>
                <button type="button" className="btn btn-teal btn-sm" disabled={statusBusy !== null} onClick={() => updateStatus('Approved')}>
                  {statusBusy === 'Approved' ? <Loader2 size={15} className="spin" /> : <CheckCircle2 size={15} />} Customer approved
                </button>
                <button type="button" className="btn btn-danger-outline btn-sm" disabled={statusBusy !== null} onClick={() => updateStatus('Declined')}>
                  {statusBusy === 'Declined' ? <Loader2 size={15} className="spin" /> : <XCircle size={15} />} Customer declined
                </button>
              </>
            ) : null}
          </div>
          {actionError ? <div className="form-error"><span>{actionError}</span></div> : null}
        </div>
      ) : null}

      <div className="detail-grid">
        <div className="detail-main">
          <section className="panel">
            <div className="panel-head">
              <div><h2>Line items</h2><p>{items.length} item{items.length === 1 ? '' : 's'} on this estimate.</p></div>
            </div>
            <div className="table-wrap">
              <table className="data-table line-table">
                <thead><tr><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr></thead>
                <tbody>
                  {items.map((item) => (
                    <tr key={item.id}>
                      <td>{item.description}</td>
                      <td className="num">{formatQuantity(item.quantity)}</td>
                      <td className="num">{formatMoney(item.unitPriceCents, currency)}</td>
                      <td className="num"><strong>{formatMoney(Math.round(item.quantity * item.unitPriceCents), currency)}</strong></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="doc-totals">
              <div><span>Subtotal</span><strong>{formatMoney(e.subtotalCents, currency)}</strong></div>
              {e.discountCents > 0 ? <div><span>Discount</span><strong>−{formatMoney(e.discountCents, currency)}</strong></div> : null}
              <div><span>{taxLabel} ({e.taxRatePercent}%)</span><strong>{formatMoney(e.taxCents, currency)}</strong></div>
              <div className="doc-total-grand"><span>Total</span><strong>{formatMoney(e.totalCents, currency)}</strong></div>
            </div>
            {e.notes ? (
              <div className="doc-notes">
                <strong>Notes</strong>
                <p>{e.notes}</p>
              </div>
            ) : null}
          </section>
        </div>

        <aside className="detail-side">
          <section className="panel side-panel">
            <h2 className="panel-title">Estimate details</h2>
            <ul className="side-facts">
              <li><FileText size={17} /><div><span>Customer</span><Link to={`/app/customers/${e.customerId}`} className="text-link">{e.customerName}</Link></div></li>
              <li><FileText size={17} /><div><span>Related job</span>{e.jobId ? <Link to={`/app/jobs/${e.jobId}`} className="text-link">{e.jobTitle ?? 'Open job'}</Link> : <strong className="muted">No linked job</strong>}</div></li>
            </ul>
            <div className="side-meta">
              <div><span>Issue date</span><strong>{formatDate(e.issueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</strong></div>
              <div><span>Expiration date</span><strong>{formatDate(e.expirationDate, { month: 'short', day: 'numeric', year: 'numeric' })}</strong></div>
              <div><span>Status</span><StatusBadge status={e.status} /></div>
            </div>
          </section>
        </aside>
      </div>

      {editOpen ? <EstimateFormModal estimate={e} onClose={() => setEditOpen(false)} /> : null}
      {deleteOpen ? (
        <ConfirmDialog
          title={`Delete ${e.estimateNumber}?`}
          message="This estimate and its line items will be permanently deleted. This cannot be undone."
          confirmLabel="Delete estimate"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteOpen(false) }}
        />
      ) : null}
      {convertOpen ? (
        <ConfirmDialog
          title={`Convert ${e.estimateNumber} to an invoice?`}
          message={`A new draft invoice will be created for ${e.customerName} with the same line items, tax and discount, for ${formatMoney(e.totalCents, currency)}. The estimate will stay linked to the invoice.`}
          confirmLabel="Convert to invoice"
          tone="primary"
          busy={converting}
          error={convertError}
          onConfirm={confirmConvert}
          onClose={() => { if (!converting) setConvertOpen(false) }}
        />
      ) : null}
    </div>
  )
}
