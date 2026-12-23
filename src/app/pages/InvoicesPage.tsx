import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { CircleDollarSign, Eye, Loader2, Pencil, Plus, Printer, ReceiptText, Search, Trash2, X } from 'lucide-react'

import { INVOICE_STATUSES, type Invoice } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { InvoiceFormModal, PaymentModal } from '../components/FinanceModals'
import { formatDateShort, formatMoney } from '../format'
import { ConfirmDialog, DemoBadge, EmptyState, ErrorState, PageHeader, PageLoader, Pagination, StatusBadge, useToast } from '../ui'

interface InvoicesResponse {
  items: Invoice[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export function InvoicesPage() {
  const { me } = useAuth()
  const currency = me!.business.currency
  const queryClient = useQueryClient()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const status = params.get('status') ?? ''
  const page = Math.max(1, Math.floor(Number(params.get('page') ?? 1)) || 1)
  const showNew = params.get('new') === '1'
  const [searchText, setSearchText] = useState(q)
  const [editInvoice, setEditInvoice] = useState<Invoice | null>(null)
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null)
  const [payInvoice, setPayInvoice] = useState<Invoice | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Invoice | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)

  const updateParam = (key: string, value: string | null) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      if (value === null || value === '') next.delete(key)
      else next.set(key, value)
      if (key !== 'page') next.delete('page')
      return next
    }, { replace: true })
  }

  useEffect(() => {
    if (searchText === q) return
    const timer = window.setTimeout(() => updateParam('q', searchText.trim() || null), 350)
    return () => window.clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchText, q])

  useEffect(() => {
    if (q !== searchText.trim()) setSearchText(q)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [q])

  const qs = new URLSearchParams()
  if (q) qs.set('search', q)
  if (status) qs.set('status', status)
  qs.set('page', String(page))
  qs.set('pageSize', '8')
  const invoices = useQuery({ queryKey: ['invoices', qs.toString()], queryFn: () => api<InvoicesResponse>(`/invoices?${qs.toString()}`) })

  const closeNew = () => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('new')
      next.delete('customerId')
      next.delete('jobId')
      return next
    }, { replace: true })
  }

  const hasFilters = Boolean(q || status)
  const clearFilters = () => {
    setSearchText('')
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('q')
      next.delete('status')
      next.delete('page')
      return next
    }, { replace: true })
  }

  const openEdit = async (id: string) => {
    setLoadingEditId(id)
    try {
      const res = await api<{ invoice: Invoice }>(`/invoices/${id}`)
      setEditInvoice(res.invoice)
    } catch (error) {
      toast.push(errorMessage(error), 'error')
    } finally {
      setLoadingEditId(null)
    }
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/invoices/${deleteTarget.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${deleteTarget.invoiceNumber} deleted.`)
      setDeleteTarget(null)
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="Billing"
        title="Invoices"
        subtitle="Send invoices, record payments you receive and see the exact outstanding balance."
        actions={<Link to="/app/invoices?new=1" className="btn btn-primary"><Plus size={16} /> Create invoice</Link>}
      />

      <div className="toolbar panel">
        <div className="search-box">
          <Search size={17} />
          <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search by invoice number, customer or job" aria-label="Search invoices" />
          {searchText ? <button type="button" className="search-clear" onClick={() => setSearchText('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
        <select value={status} onChange={(e) => updateParam('status', e.target.value || null)} aria-label="Filter by status">
          <option value="">All statuses</option>
          <option value="Unpaid">Unpaid (sent, partial or overdue)</option>
          {INVOICE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        {hasFilters ? <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>Clear filters</button> : null}
      </div>

      {invoices.isLoading ? (
        <div className="panel"><PageLoader label="Loading invoices…" /></div>
      ) : invoices.error ? (
        <ErrorState message={errorMessage(invoices.error)} onRetry={() => invoices.refetch()} />
      ) : !invoices.data || invoices.data.items.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<ReceiptText size={22} />}
            title={hasFilters ? 'No invoices match these filters' : 'No invoices yet'}
            text={hasFilters ? 'Try a different search or status.' : 'Create an invoice, send it to the customer and record payments as they arrive.'}
            action={hasFilters ? <button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear filters</button> : <Link to="/app/invoices?new=1" className="btn btn-primary"><Plus size={16} /> Create invoice</Link>}
          />
        </div>
      ) : (
        <div className="panel panel-table">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Invoice</th>
                  <th>Customer</th>
                  <th>Issued / Due</th>
                  <th>Status</th>
                  <th className="num">Total</th>
                  <th className="num">Paid</th>
                  <th className="num">Balance</th>
                  <th className="th-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {invoices.data.items.map((inv) => {
                  const canEdit = inv.paidAmountCents === 0 && !['Paid', 'Cancelled'].includes(inv.status)
                  const canPay = !inv.isDemo && inv.status !== 'Draft' && inv.status !== 'Cancelled' && inv.outstandingCents > 0
                  const canDelete = inv.paidAmountCents === 0
                  return (
                    <tr key={inv.id}>
                      <td>
                        <Link to={`/app/invoices/${inv.id}`} className="cell-link">
                          <strong>{inv.invoiceNumber} <DemoBadge show={inv.isDemo} /></strong>
                          {inv.jobTitle ? <span>{inv.jobTitle}</span> : null}
                        </Link>
                      </td>
                      <td><Link to={`/app/customers/${inv.customerId}`} className="text-link">{inv.customerName}</Link></td>
                      <td className="nowrap">
                        <div className="cell-stack"><span>{formatDateShort(inv.issueDate)}</span><span className="muted">Due {formatDateShort(inv.dueDate)}</span></div>
                      </td>
                      <td><StatusBadge status={inv.status} /></td>
                      <td className="num"><strong>{formatMoney(inv.totalCents, currency)}</strong></td>
                      <td className="num">{formatMoney(inv.paidAmountCents, currency)}</td>
                      <td className={`num ${inv.outstandingCents > 0 ? 'text-danger strong' : 'muted'}`}>{formatMoney(inv.outstandingCents, currency)}</td>
                      <td>
                        <div className="row-actions">
                          <Link to={`/app/invoices/${inv.id}`} className="icon-btn" title="View invoice" aria-label={`View ${inv.invoiceNumber}`}><Eye size={17} /></Link>
                          {canEdit ? (
                            <button type="button" className="icon-btn" title="Edit invoice" aria-label={`Edit ${inv.invoiceNumber}`} onClick={() => openEdit(inv.id)} disabled={loadingEditId === inv.id}>
                              {loadingEditId === inv.id ? <Loader2 size={16} className="spin" /> : <Pencil size={16} />}
                            </button>
                          ) : null}
                          {canPay ? (
                            <button type="button" className="icon-btn teal" title="Record payment" aria-label={`Record payment for ${inv.invoiceNumber}`} onClick={() => setPayInvoice(inv)}><CircleDollarSign size={18} /></button>
                          ) : null}
                          <Link to={`/app/invoices/${inv.id}/print`} className="icon-btn" title="Print or save PDF" aria-label={`Print ${inv.invoiceNumber}`}><Printer size={16} /></Link>
                          {canDelete ? (
                            <button type="button" className="icon-btn danger" title="Delete invoice" aria-label={`Delete ${inv.invoiceNumber}`} onClick={() => { setDeleteError(null); setDeleteTarget(inv) }}><Trash2 size={16} /></button>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <Pagination page={invoices.data.page} totalPages={invoices.data.totalPages} total={invoices.data.total} onPage={(p) => updateParam('page', String(p))} noun="invoices" />
        </div>
      )}

      {showNew ? (
        <InvoiceFormModal
          initialCustomerId={params.get('customerId') ?? undefined}
          initialJobId={params.get('jobId') ?? undefined}
          onClose={closeNew}
        />
      ) : null}
      {editInvoice ? <InvoiceFormModal invoice={editInvoice} onClose={() => setEditInvoice(null)} /> : null}
      {payInvoice ? <PaymentModal invoice={payInvoice} onClose={() => setPayInvoice(null)} /> : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.invoiceNumber}?`}
          message="This invoice and its line items will be permanently deleted. Invoices with recorded payments cannot be deleted; cancel those instead."
          confirmLabel="Delete invoice"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteTarget(null) }}
        />
      ) : null}
    </div>
  )
}

