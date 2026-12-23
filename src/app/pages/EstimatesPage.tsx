import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowRight, Eye, FileText, Loader2, Pencil, Plus, Search, Trash2, X } from 'lucide-react'

import { ESTIMATE_STATUSES, type Estimate } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { EstimateFormModal } from '../components/FinanceModals'
import { formatDateShort, formatMoney } from '../format'
import { ConfirmDialog, DemoBadge, EmptyState, ErrorState, PageHeader, PageLoader, Pagination, StatusBadge, useToast } from '../ui'

interface EstimatesResponse {
  items: Estimate[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export function EstimatesPage() {
  const { me } = useAuth()
  const currency = me!.business.currency
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const status = params.get('status') ?? ''
  const page = Math.max(1, Math.floor(Number(params.get('page') ?? 1)) || 1)
  const showNew = params.get('new') === '1'
  const [searchText, setSearchText] = useState(q)
  const [editEstimate, setEditEstimate] = useState<Estimate | null>(null)
  const [loadingEditId, setLoadingEditId] = useState<string | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Estimate | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [convertTarget, setConvertTarget] = useState<Estimate | null>(null)
  const [converting, setConverting] = useState(false)
  const [convertError, setConvertError] = useState<string | null>(null)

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
  const estimates = useQuery({ queryKey: ['estimates', qs.toString()], queryFn: () => api<EstimatesResponse>(`/estimates?${qs.toString()}`) })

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
      const res = await api<{ estimate: Estimate }>(`/estimates/${id}`)
      setEditEstimate(res.estimate)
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
      await api(`/estimates/${deleteTarget.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${deleteTarget.estimateNumber} deleted.`)
      setDeleteTarget(null)
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  const confirmConvert = async () => {
    if (!convertTarget) return
    setConverting(true)
    setConvertError(null)
    try {
      const res = await api<{ invoiceId: string; invoiceNumber: string }>(`/estimates/${convertTarget.id}/convert`, { method: 'POST' })
      queryClient.invalidateQueries()
      toast.push(`${convertTarget.estimateNumber} converted to draft invoice ${res.invoiceNumber}.`)
      setConvertTarget(null)
      navigate(`/app/invoices/${res.invoiceId}`)
    } catch (error) {
      setConvertError(errorMessage(error))
    } finally {
      setConverting(false)
    }
  }

  return (
    <div>
      <PageHeader
        eyebrow="Sales"
        title="Estimates"
        subtitle="Send quotes, track approvals and turn approved work into an invoice without retyping."
        actions={<Link to="/app/estimates?new=1" className="btn btn-primary"><Plus size={16} /> Create estimate</Link>}
      />

      <div className="toolbar panel">
        <div className="search-box">
          <Search size={17} />
          <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search by estimate number, customer or job" aria-label="Search estimates" />
          {searchText ? <button type="button" className="search-clear" onClick={() => setSearchText('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
        <select value={status} onChange={(e) => updateParam('status', e.target.value || null)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {ESTIMATE_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        {hasFilters ? <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>Clear filters</button> : null}
      </div>

      {estimates.isLoading ? (
        <div className="panel"><PageLoader label="Loading estimates…" /></div>
      ) : estimates.error ? (
        <ErrorState message={errorMessage(estimates.error)} onRetry={() => estimates.refetch()} />
      ) : !estimates.data || estimates.data.items.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<FileText size={22} />}
            title={hasFilters ? 'No estimates match these filters' : 'No estimates yet'}
            text={hasFilters ? 'Try a different search or status.' : 'Create an estimate with line items. When the customer approves it, convert it to an invoice in one click.'}
            action={hasFilters ? <button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear filters</button> : <Link to="/app/estimates?new=1" className="btn btn-primary"><Plus size={16} /> Create estimate</Link>}
          />
        </div>
      ) : (
        <div className="panel panel-table">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Estimate</th>
                  <th>Customer</th>
                  <th>Related job</th>
                  <th>Issued</th>
                  <th>Expires</th>
                  <th>Status</th>
                  <th>Total</th>
                  <th className="th-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {estimates.data.items.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link to={`/app/estimates/${e.id}`} className="cell-link">
                        <strong>{e.estimateNumber} <DemoBadge show={e.isDemo} /></strong>
                        {e.convertedInvoiceId ? <span>Converted to invoice</span> : null}
                      </Link>
                    </td>
                    <td><Link to={`/app/customers/${e.customerId}`} className="text-link">{e.customerName}</Link></td>
                    <td>{e.jobId ? <Link to={`/app/jobs/${e.jobId}`} className="text-link">{e.jobTitle ?? 'Linked job'}</Link> : <span className="muted">—</span>}</td>
                    <td className="nowrap">{formatDateShort(e.issueDate)}</td>
                    <td className="nowrap">{formatDateShort(e.expirationDate)}</td>
                    <td><StatusBadge status={e.status} /></td>
                    <td><strong>{formatMoney(e.totalCents, currency)}</strong></td>
                    <td>
                      <div className="row-actions">
                        <Link to={`/app/estimates/${e.id}`} className="icon-btn" title="View estimate" aria-label={`View ${e.estimateNumber}`}><Eye size={17} /></Link>
                        {e.convertedInvoiceId ? (
                          <Link to={`/app/invoices/${e.convertedInvoiceId}`} className="btn btn-ghost btn-sm">View invoice</Link>
                        ) : (
                          <>
                            <button type="button" className="icon-btn" title="Edit estimate" aria-label={`Edit ${e.estimateNumber}`} onClick={() => openEdit(e.id)} disabled={loadingEditId === e.id}>
                              {loadingEditId === e.id ? <Loader2 size={16} className="spin" /> : <Pencil size={16} />}
                            </button>
                            {e.status === 'Approved' ? (
                              <button type="button" className="icon-btn teal" title="Convert to invoice" aria-label={`Convert ${e.estimateNumber} to invoice`} onClick={() => { setConvertError(null); setConvertTarget(e) }}><ArrowRight size={17} /></button>
                            ) : null}
                            <button type="button" className="icon-btn danger" title="Delete estimate" aria-label={`Delete ${e.estimateNumber}`} onClick={() => { setDeleteError(null); setDeleteTarget(e) }}><Trash2 size={16} /></button>
                          </>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={estimates.data.page} totalPages={estimates.data.totalPages} total={estimates.data.total} onPage={(p) => updateParam('page', String(p))} noun="estimates" />
        </div>
      )}

      {showNew ? (
        <EstimateFormModal
          initialCustomerId={params.get('customerId') ?? undefined}
          initialJobId={params.get('jobId') ?? undefined}
          onClose={closeNew}
        />
      ) : null}
      {editEstimate ? <EstimateFormModal estimate={editEstimate} onClose={() => setEditEstimate(null)} /> : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.estimateNumber}?`}
          message="This estimate and its line items will be permanently deleted. This cannot be undone."
          confirmLabel="Delete estimate"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteTarget(null) }}
        />
      ) : null}
      {convertTarget ? (
        <ConfirmDialog
          title={`Convert ${convertTarget.estimateNumber} to an invoice?`}
          message={`A new draft invoice will be created for ${convertTarget.customerName} with the same line items, tax and discount, for ${formatMoney(convertTarget.totalCents, currency)}. The estimate will stay linked to the invoice.`}
          confirmLabel="Convert to invoice"
          tone="primary"
          busy={converting}
          error={convertError}
          onConfirm={confirmConvert}
          onClose={() => { if (!converting) setConvertTarget(null) }}
        />
      ) : null}
    </div>
  )
}
