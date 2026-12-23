import { Link, useParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowLeft, Printer } from 'lucide-react'

import type { Invoice } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { formatDate, formatMoney, formatQuantity } from '../format'
import { ErrorState, PageLoader, StatusBadge } from '../ui'

interface PrintResponse {
  invoice: Invoice
  customer: {
    firstName: string
    lastName: string
    companyName: string | null
    email: string | null
    phone: string | null
    billingAddress: string | null
  } | null
}

export function InvoicePrintPage() {
  const { id = '' } = useParams()
  const { me } = useAuth()
  const currency = me!.business.currency
  const taxLabel = me!.settings?.taxLabel ?? 'Tax'
  const detail = useQuery({ queryKey: ['invoice', id], queryFn: () => api<PrintResponse>(`/invoices/${id}`), enabled: Boolean(id) })

  if (detail.isLoading) return <PageLoader label="Preparing invoice…" />
  if (detail.error) {
    return (
      <div className="print-page-wrap">
        <Link to="/app/invoices" className="back-link"><ArrowLeft size={16} /> Back to invoices</Link>
        <ErrorState message={errorMessage(detail.error)} onRetry={() => detail.refetch()} />
      </div>
    )
  }
  if (!detail.data) return null
  const { invoice: inv, customer } = detail.data
  const items = inv.items ?? []
  const payments = inv.payments ?? []
  const business = me!.business
  const logo = business.hasLogo ? `/api/settings/logo?v=${business.updatedAt}` : null

  return (
    <div className="print-page">
      <div className="print-toolbar no-print">
        <Link to={`/app/invoices/${inv.id}`} className="btn btn-secondary"><ArrowLeft size={16} /> Back to invoice</Link>
        <div className="print-toolbar-right">
          <span>Use your browser’s print dialog to print or choose “Save as PDF”.</span>
          <button type="button" className="btn btn-primary" onClick={() => window.print()}><Printer size={16} /> Print / Save as PDF</button>
        </div>
      </div>

      <article className="invoice-document">
        <header className="doc-header">
          <div className="doc-business">
            {logo ? <img src={logo} alt="" className="doc-logo" /> : null}
            <div>
              <h1>{business.name}</h1>
              {business.address ? <p className="pre-line">{business.address}</p> : null}
              <p>
                {[business.phone, business.email, business.website].filter(Boolean).join(' · ')}
              </p>
            </div>
          </div>
          <div className="doc-title">
            <h2>INVOICE</h2>
            <div className="doc-number">{inv.invoiceNumber}</div>
            <StatusBadge status={inv.status} />
          </div>
        </header>

        <section className="doc-parties">
          <div>
            <h3>Bill to</h3>
            {customer ? (
              <>
                <strong>{customer.firstName} {customer.lastName}</strong>
                {customer.companyName ? <span>{customer.companyName}</span> : null}
                {customer.billingAddress ? <span className="pre-line">{customer.billingAddress}</span> : null}
                {customer.email ? <span>{customer.email}</span> : null}
                {customer.phone ? <span>{customer.phone}</span> : null}
              </>
            ) : <span>Customer</span>}
          </div>
          <div className="doc-meta">
            <div><span>Issue date</span><strong>{formatDate(inv.issueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</strong></div>
            <div><span>Due date</span><strong>{formatDate(inv.dueDate, { month: 'short', day: 'numeric', year: 'numeric' })}</strong></div>
            {inv.jobTitle ? <div><span>Job</span><strong>{inv.jobTitle}</strong></div> : null}
          </div>
        </section>

        <table className="doc-table">
          <thead>
            <tr><th>Description</th><th className="num">Qty</th><th className="num">Unit price</th><th className="num">Amount</th></tr>
          </thead>
          <tbody>
            {items.map((item) => (
              <tr key={item.id}>
                <td>{item.description}</td>
                <td className="num">{formatQuantity(item.quantity)}</td>
                <td className="num">{formatMoney(item.unitPriceCents, currency)}</td>
                <td className="num">{formatMoney(Math.round(item.quantity * item.unitPriceCents), currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>

        <section className="doc-summary">
          <div className="doc-totals">
            <div><span>Subtotal</span><strong>{formatMoney(inv.subtotalCents, currency)}</strong></div>
            {inv.discountCents > 0 ? <div><span>Discount</span><strong>−{formatMoney(inv.discountCents, currency)}</strong></div> : null}
            <div><span>{taxLabel} ({inv.taxRatePercent}%)</span><strong>{formatMoney(inv.taxCents, currency)}</strong></div>
            <div className="doc-total-grand"><span>Total</span><strong>{formatMoney(inv.totalCents, currency)}</strong></div>
            {inv.paidAmountCents > 0 ? <div><span>Paid</span><strong>−{formatMoney(inv.paidAmountCents, currency)}</strong></div> : null}
            <div className="doc-total-balance"><span>Balance due</span><strong>{formatMoney(inv.outstandingCents, currency)}</strong></div>
          </div>
        </section>

        {inv.notes ? (
          <section className="doc-block">
            <h3>Notes</h3>
            <p className="pre-line">{inv.notes}</p>
          </section>
        ) : null}

        {me!.settings?.paymentInstructions ? (
          <section className="doc-block">
            <h3>How to pay</h3>
            <p className="pre-line">{me!.settings.paymentInstructions}</p>
          </section>
        ) : null}

        {payments.length > 0 ? (
          <section className="doc-block">
            <h3>Payments received</h3>
            <table className="doc-table compact">
              <thead><tr><th>Date</th><th>Method</th><th>Reference</th><th className="num">Amount</th></tr></thead>
              <tbody>
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td>{formatDate(p.paidAt)}</td>
                    <td>{p.method}</td>
                    <td>{p.reference || '—'}</td>
                    <td className="num">{formatMoney(p.amountCents, currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ) : null}

        <footer className="doc-footer">
          <p>{me!.settings?.invoiceFooter || `Thank you for choosing ${business.name}.`}</p>
          <p className="doc-small">{inv.status === 'Draft' ? 'DRAFT — this invoice has not been sent yet.' : inv.isDemo ? 'DEMO RECORD — sample invoice for testing, not a real charge.' : 'Payment is due by the date shown above.'}</p>
        </footer>
      </article>
    </div>
  )
}
