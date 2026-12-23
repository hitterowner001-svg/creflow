import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, Pencil, Plus, Search, Trash2, Users, X } from 'lucide-react'

import type { Customer } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { CustomerFormModal } from '../components/CustomerFormModal'
import { formatMoney } from '../format'
import { ConfirmDialog, DemoBadge, EmptyState, ErrorState, PageHeader, PageLoader, Pagination, useToast } from '../ui'

interface CustomersResponse {
  items: Customer[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export function CustomersPage() {
  const { me } = useAuth()
  const currency = me!.business.currency
  const queryClient = useQueryClient()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const page = Math.max(1, Math.floor(Number(params.get('page') ?? 1)) || 1)
  const showNew = params.get('new') === '1'
  const [searchText, setSearchText] = useState(q)
  const [editCustomer, setEditCustomer] = useState<Customer | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Customer | null>(null)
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
  qs.set('page', String(page))
  qs.set('pageSize', '8')
  const customers = useQuery({ queryKey: ['customers', qs.toString()], queryFn: () => api<CustomersResponse>(`/customers?${qs.toString()}`) })

  const closeNew = () => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('new')
      return next
    }, { replace: true })
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/customers/${deleteTarget.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${deleteTarget.firstName} ${deleteTarget.lastName} deleted.`)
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
        eyebrow="Directory"
        title="Customers"
        subtitle="Keep contact details, service addresses and job history together."
        actions={<Link to="/app/customers?new=1" className="btn btn-primary"><Plus size={16} /> Add customer</Link>}
      />

      <div className="toolbar panel">
        <div className="search-box">
          <Search size={17} />
          <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search by name, company, email or phone" aria-label="Search customers" />
          {searchText ? <button type="button" className="search-clear" onClick={() => setSearchText('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
      </div>

      {customers.isLoading ? (
        <div className="panel"><PageLoader label="Loading customers…" /></div>
      ) : customers.error ? (
        <ErrorState message={errorMessage(customers.error)} onRetry={() => customers.refetch()} />
      ) : !customers.data || customers.data.items.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<Users size={22} />}
            title={q ? 'No customers match your search' : 'No customers yet'}
            text={q ? 'Try a different name, company, email or phone number.' : 'Add your first customer, then create jobs, estimates and invoices for them.'}
            action={q ? <button type="button" className="btn btn-secondary" onClick={() => setSearchText('')}>Clear search</button> : <Link to="/app/customers?new=1" className="btn btn-primary"><Plus size={16} /> Add customer</Link>}
          />
        </div>
      ) : (
        <div className="panel panel-table">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Contact</th>
                  <th>Jobs</th>
                  <th>Total invoiced</th>
                  <th>Outstanding</th>
                  <th className="th-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {customers.data.items.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link to={`/app/customers/${c.id}`} className="cell-link">
                        <strong>{c.firstName} {c.lastName} <DemoBadge show={c.isDemo} /></strong>
                        <span>{c.companyName || 'Individual customer'}</span>
                      </Link>
                    </td>
                    <td>
                      <div className="cell-stack">
                        <span>{c.phone || '—'}</span>
                        <span className="muted">{c.email || 'No email'}</span>
                      </div>
                    </td>
                    <td>{c.jobCount ?? 0}</td>
                    <td>{formatMoney(c.totalInvoicedCents ?? 0, currency)}</td>
                    <td>
                      <span className={(c.outstandingCents ?? 0) > 0 ? 'text-danger strong' : 'muted'}>{formatMoney(c.outstandingCents ?? 0, currency)}</span>
                    </td>
                    <td>
                      <div className="row-actions">
                        <Link to={`/app/customers/${c.id}`} className="icon-btn" title="View customer" aria-label={`View ${c.firstName} ${c.lastName}`}><Eye size={17} /></Link>
                        <button type="button" className="icon-btn" title="Edit customer" aria-label={`Edit ${c.firstName} ${c.lastName}`} onClick={() => setEditCustomer(c)}><Pencil size={16} /></button>
                        <button type="button" className="icon-btn danger" title="Delete customer" aria-label={`Delete ${c.firstName} ${c.lastName}`} onClick={() => { setDeleteError(null); setDeleteTarget(c) }}><Trash2 size={16} /></button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={customers.data.page} totalPages={customers.data.totalPages} total={customers.data.total} onPage={(p) => updateParam('page', String(p))} noun="customers" />
        </div>
      )}

      {showNew ? <CustomerFormModal onClose={closeNew} /> : null}
      {editCustomer ? <CustomerFormModal customer={editCustomer} onClose={() => setEditCustomer(null)} /> : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.firstName} ${deleteTarget.lastName}?`}
          message="This removes the customer permanently. Customers with jobs, estimates or invoices cannot be deleted until those records are removed."
          confirmLabel="Delete customer"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteTarget(null) }}
        />
      ) : null}
    </div>
  )
}
