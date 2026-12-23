import { useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CircleDollarSign, FileText, Loader2, Pencil, Printer, ReceiptText, Send, Trash2 } from 'lucide-react'

import type { Invoice } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { InvoiceFormModal, PaymentModal } from '../components/FinanceModals'
import { formatDate, formatMoney, formatQuantity } from '../format'
import { ConfirmDialog, DemoBadge, EmptyState, ErrorState, Field, Modal, PageLoader, StatusBadge, useToast } from '../ui'

interface InvoiceDetailResponse {
  invoice: Invoice
  customer: {
    firstName: string
    lastName: string
    companyName: string | null
    email: string | null
    phone: string | null
    billingAddress: string | null
    serviceAddress: string | null
  } | null
  today: string
}

export function InvoiceDetailPage() {
  const { id = '' } = useParams()
  const { me } = useAuth()
  const currency = me!.business.currency
  const taxLabel = me!.settings?.taxLabel ?? 'Tax'
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [editOpen, setEditOpen] = useState(false)
  const [payOpen, setPayOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [actionError, setActionError] = useState<string | null>(null)
  const [linkUrl, setLinkUrl] = useState<string | null>(null)
  const [linkBusy, setLinkBusy] = useState(false)
  const [linkError, setLinkError] = useState<string | null>(null)

  const detail = useQuery({ queryKey: ['invoice', id], queryFn: () => api<InvoiceDetailResponse>(`/invoices/${id}`), enabled: Boolean(id) })

  if (detail.isLoading) return <PageLoader label="Loading invoice…" />
  if (detail.error) {
    return (
      <div>
        <Link to="/app/invoices" className="back-link"><ArrowLeft size={16} /> Back to invoices</Link>
        <ErrorState message={errorMessage(detail.error)} onRetry={() => detail.refetch()} />
      </div>
    )
  }
  if (!detail.data) return null
  const { invoice: inv, customer } = detail.data
  const items = inv.items ?? []
  const payments = inv.payments ?? []
  const canEdit = inv.paidAmountCents === 0 && !['Paid', 'Cancelled'].includes(inv.status)
  const canPay = !inv.isDemo && inv.status !== 'Draft' && inv.status !== 'Cancelled' && inv.outstandingCents > 0
  const canDelete = payments.length === 0 && inv.paidAmountCents === 0

  const markSent = async () => {
    setSending(true)
    setActionError(null)
    try {
      const res = await api<{ invoice: Invoice }>(`/invoices/${inv.id}`, { method: 'PATCH', body: { status: 'Sent' } })
      queryClient.invalidateQueries()
      toast.push(res.invoice.status === 'Overdue' ? `${inv.invoiceNumber} is sent, and it is past its due date so it shows as Overdue.` : `${inv.invoiceNumber} marked as sent.`)
    } catch (error) {
      setActionError(errorMessage(error))
    } finally {
      setSending(false)
    }
  }

  const createPaymentLink = async () => {
    setLinkBusy(true)
    setLinkError(null)
    try {
      const res = await api<{ url: string }>(`/invoices/${inv.id}/payment-link`, { method: 'POST', body: {} })
      setLinkUrl(res.url)
    } catch (error) {
      setLinkError(errorMessage(error))
    } finally {
      setLinkBusy(false)
    }
  }

  const copyLink = async () => {
    if (!linkUrl) return
    try {
      await navigator.clipboard.writeText(linkUrl)
      toast.push('Payment link copied.')
    } catch {
      toast.push('Copy failed. Select the link and copy it manually.', 'error')
    }
  }

  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/invoices/${inv.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${inv.invoiceNumber} deleted.`)
      navigate('/app/invoices')
    } catch (error) {
      setDeleteError(errorMessage(error))
      setDeleting(false)
    }
  }

  return (
    <div>
      <Link to="/app/invoices" className="back-link"><ArrowLeft size={16} /> Back to invoices</Link>
      <div className="detail-top">
        <div>
          <div className="detail-number">Invoice {inv.invoiceNumber} <DemoBadge show={inv.isDemo} /></div>
          <h1>{inv.customerName}</h1>
          <div className="detail-badges">
            <StatusBadge status={inv.status} />
            <span className="detail-total">{formatMoney(inv.totalCents, currency)}</span>
            {inv.outstandingCents > 0 && inv.status !== 'Draft' ? <span className="detail-balance">{formatMoney(inv.outstandingCents, currency)} outstanding</span> : null}
          </div>
        </div>
        <div className="page-actions">
          {inv.status === 'Draft' ? (
            <button type="button" className="btn btn-primary" onClick={markSent} disabled={sending}>
              {sending ? <Loader2 size={16} className="spin" /> : <Send size={16} />} Mark as sent
            </button>
          ) : null}
          {canPay ? (
            <button type="button" className="btn btn-teal" onClick={() => setPayOpen(true)}><CircleDollarSign size={17} /> Record payment</button>
          ) : null}
          {canPay ? (
            <button type="button" className="btn btn-secondary" onClick={createPaymentLink} disabled={linkBusy}>
              {linkBusy ? <Loader2 size={16} className="spin" /> : <Send size={16} />} Customer payment link
            </button>
          ) : null}
          {canEdit ? (
            <button type="button" className="btn btn-secondary" onClick={() => setEditOpen(true)}><Pencil size={16} /> Edit</button>
          ) : null}
          <Link to={`/app/invoices/${inv.id}/print`} className="btn btn-secondary"><Printer size={16} /> Print / PDF</Link>
          {canDelete ? (
            <button type="button" className="btn btn-danger-outline" onClick={() => { setDeleteError(null); setDeleteOpen(true) }}><Trash2 size={16} /> Delete</button>
          ) : null}
        </div>
      </div>

      {actionError ? <div className="form-error" role="alert"><span>{actionError}</span></div> : null}
      {linkError ? <div className="form-error" role="alert"><span>{linkError}</span></div> : null}

      {inv.isDemo ? (
        <div className="notice notice-info">
          <div><strong>Sample invoice</strong><p>Payments cannot be recorded on sample invoices. Create a real invoice to record real payments. Sample invoices are removed when you clear sample data.</p></div>
        </div>
      ) : null}
      {inv.status === 'Draft' ? (
        <div className="notice notice-info">
          <div><strong>Draft invoice</strong><p>Draft invoices are not counted as invoiced revenue or pending payments. Mark it as sent when you give it to the customer.</p></div>
        </div>
      ) : null}
      {inv.status === 'Cancelled' ? (
        <div className="notice notice-warning">
          <div><strong>Cancelled invoice</strong><p>This invoice is excluded from revenue and outstanding balance totals. It cannot take new payments.</p></div>
        </div>
      ) : null}
      {inv.status === 'Paid' ? (
        <div className="notice notice-success">
          <div><strong>Paid in full</strong><p>Recorded payments match the invoice total of {formatMoney(inv.totalCents, currency)}.</p></div>
        </div>
      ) : null}

      <div className="detail-grid">
        <div className="detail-main">
          <section className="panel">
            <div className="panel-head">
              <div><h2>Line items</h2><p>{items.length} item{items.length === 1 ? '' : 's'} on this invoice.</p></div>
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
              <div><span>Subtotal</span><strong>{formatMoney(inv.subtotalCents, currency)}</strong></div>
              {inv.discountCents > 0 ? <div><span>Discount</span><strong>−{formatMoney(inv.discountCents, currency)}</strong></div> : null}
              <div><span>{taxLabel} ({inv.taxRatePercent}%)</span><strong>{formatMoney(inv.taxCents, currency)}</strong></div>
              <div className="doc-total-grand"><span>Invoice total</span><strong>{formatMoney(inv.totalCents, currency)}</strong></div>
              <div><span>Paid to date</span><strong>{formatMoney(inv.paidAmountCents, currency)}</strong></div>
              <div className="doc-total-balance"><span>Outstanding balance</span><strong>{formatMoney(inv.outstandingCents, currency)}</strong></div>
            </div>
            {inv.notes ? (
              <div className="doc-notes"><strong>Notes</strong><p>{inv.notes}</p></div>
            ) : null}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div><h2>Payment history</h2><p>Every payment recorded against this invoice.</p></div>
              {canPay ? <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPayOpen(true)}><CircleDollarSign size={15} /> Record payment</button> : null}
            </div>
            {payments.length === 0 ? (
              <EmptyState
                icon={<CircleDollarSign size={22} />}
                title="No payments recorded yet"
                text={inv.isDemo ? 'Sample invoices cannot take payments. Create a real invoice to record a real payment.' : inv.status === 'Draft' ? 'Send the invoice first. Then record payments here as you receive them.' : inv.status === 'Cancelled' ? 'Cancelled invoices do not take payments.' : 'When the customer pays, record the amount here. The balance updates straight away.'}
              />
            ) : (
              <div className="table-wrap">
                <table className="data-table compact">
                  <thead><tr><th>Date</th><th>Method</th><th>Reference / note</th><th>Recorded by</th><th className="num">Amount</th></tr></thead>
                  <tbody>
                    {payments.map((p) => (
                      <tr key={p.id}>
                        <td>{formatDate(p.paidAt)}</td>
                        <td>{p.method} {p.isDemo ? <DemoBadge show /> : null}</td>
                        <td>
                          <div className="cell-stack">
                            <span>{p.reference || '—'}</span>
                            {p.note ? <span className="muted">{p.note}</span> : null}
                          </div>
                        </td>
                        <td>{p.recordedByName || '—'}</td>
                        <td className="num"><strong>{formatMoney(p.amountCents, currency)}</strong></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <p className="field-hint" style={{ marginTop: 12 }}>CrewFlow only records payments you have already received. It does not process card or bank payments.</p>
          </section>
        </div>

        <aside className="detail-side">
          <section className="panel side-panel">
            <h2 className="panel-title">Bill to</h2>
            {customer ? (
              <div className="bill-to">
                <strong>{customer.firstName} {customer.lastName}</strong>
                {customer.companyName ? <span>{customer.companyName}</span> : null}
                {customer.billingAddress ? <span className="pre-line">{customer.billingAddress}</span> : null}
                {customer.email ? <span>{customer.email}</span> : null}
                {customer.phone ? <span>{customer.phone}</span> : null}
                <Link to={`/app/customers/${inv.customerId}`} className="text-link">Customer profile</Link>
              </div>
            ) : <p className="muted">Customer details unavailable.</p>}
          </section>
          <section className="panel side-panel">
            <h2 className="panel-title">Invoice details</h2>
            <ul className="side-facts">
              <li><ReceiptText size={17} /><div><span>Invoice number</span><strong>{inv.invoiceNumber}</strong></div></li>
              <li><FileText size={17} /><div><span>Related job</span>{inv.jobId ? <Link to={`/app/jobs/${inv.jobId}`} className="text-link">{inv.jobTitle ?? 'Open job'}</Link> : <strong className="muted">No linked job</strong>}</div></li>
            </ul>
            <div className="side-meta">
              <div><span>Issue date</span><strong>{formatDate(inv.issueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</strong></div>
              <div><span>Due date</span><strong>{formatDate(inv.dueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</strong></div>
              <div><span>Status</span><StatusBadge status={inv.status} /></div>
            </div>
            {me!.settings?.paymentInstructions ? (
              <div className="internal-note">
                <strong>Payment instructions</strong>
                <p className="pre-line">{me!.settings.paymentInstructions}</p>
              </div>
            ) : null}
          </section>
        </aside>
      </div>

      {editOpen ? <InvoiceFormModal invoice={inv} onClose={() => setEditOpen(false)} /> : null}
      {payOpen ? <PaymentModal invoice={inv} onClose={() => setPayOpen(false)} /> : null}
      {linkUrl ? (
        <Modal
          title={`Customer payment link — ${inv.invoiceNumber}`}
          description="Send this secure link to the customer. It expires after 7 days and shows only the invoice number, business name and amount due."
          onClose={() => setLinkUrl(null)}
          size="md"
        >
          <div className="form-stack">
            <Field label="Payment link">
              <input readOnly value={linkUrl} onFocus={(e) => e.currentTarget.select()} />
            </Field>
            <div className="form-actions">
              <button type="button" className="btn btn-primary" onClick={copyLink}>Copy link</button>
            </div>
            <p className="field-hint">Online card payment works only when Stripe is connected on the server. Without a provider key, the page tells the customer to use another payment method. An invoice is marked paid only after the server verifies the provider payment or webhook.</p>
          </div>
        </Modal>
      ) : null}
      {deleteOpen ? (
        <ConfirmDialog
          title={`Delete ${inv.invoiceNumber}?`}
          message="This invoice and its line items will be permanently deleted. Invoices with recorded payments cannot be deleted; cancel those instead."
          confirmLabel="Delete invoice"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteOpen(false) }}
        />
      ) : null}
    </div>
  )
}
