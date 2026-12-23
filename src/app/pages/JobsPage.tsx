import { useEffect, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Columns3, Eye, Pencil, Plus, Search, Table2, Trash2, X } from 'lucide-react'

import { JOB_PRIORITIES, JOB_STATUSES, type Job, type Technician } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { JobFormModal } from '../components/JobFormModal'
import { formatDateShort, formatTime, slugStatus } from '../format'
import { ConfirmDialog, DemoBadge, EmptyState, ErrorState, PageHeader, PageLoader, Pagination, StatusBadge, useToast } from '../ui'

interface JobsResponse {
  items: Job[]
  total: number
  page: number
  pageSize: number
  totalPages: number
}

export function JobsPage() {
  const { me } = useAuth()
  const role = me!.user.role
  const isStaff = role !== 'TECHNICIAN'
  const queryClient = useQueryClient()
  const toast = useToast()
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()

  const view = params.get('view') === 'kanban' ? 'kanban' : 'table'
  const status = params.get('status') ?? ''
  const priority = params.get('priority') ?? ''
  const technicianId = isStaff ? (params.get('technicianId') ?? '') : ''
  const q = params.get('q') ?? ''
  const page = Math.max(1, Math.floor(Number(params.get('page') ?? 1)) || 1)
  const showNew = isStaff && params.get('new') === '1'
  const [searchText, setSearchText] = useState(q)
  const [editJob, setEditJob] = useState<Job | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<Job | null>(null)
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

  const listQuery = new URLSearchParams()
  if (q) listQuery.set('search', q)
  if (status) listQuery.set('status', status)
  if (priority) listQuery.set('priority', priority)
  if (technicianId) listQuery.set('technicianId', technicianId)
  listQuery.set('page', String(page))
  listQuery.set('pageSize', '8')

  const jobs = useQuery({
    queryKey: ['jobs', listQuery.toString()],
    queryFn: () => api<JobsResponse>(`/jobs?${listQuery.toString()}`),
  })
  const technicians = useQuery({
    queryKey: ['technicians'],
    queryFn: () => api<{ items: Technician[] }>('/technicians'),
    enabled: isStaff,
  })

  const hasFilters = Boolean(q || status || priority || technicianId)
  const clearFilters = () => {
    setSearchText('')
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      for (const key of ['q', 'status', 'priority', 'technicianId', 'page']) next.delete(key)
      return next
    }, { replace: true })
  }

  const closeNew = () => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('new')
      next.delete('date')
      next.delete('customerId')
      return next
    }, { replace: true })
  }

  const confirmDelete = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/jobs/${deleteTarget.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${deleteTarget.jobNumber} deleted.`)
      setDeleteTarget(null)
    } catch (error) {
      setDeleteError(errorMessage(error))
    } finally {
      setDeleting(false)
    }
  }

  const openJob = (job: Job) => navigate(`/app/jobs/${job.id}`)

  return (
    <div>
      <PageHeader
        eyebrow={isStaff ? 'Operations' : 'My work'}
        title={isStaff ? 'Jobs' : 'My jobs'}
        subtitle={isStaff ? 'Plan, assign and track every job from first call to completion.' : 'These are the jobs assigned to you. Open a job to add notes, photos or update its status.'}
        actions={
          <>
            <div className="segmented" role="group" aria-label="Jobs view">
              <button type="button" className={view === 'table' ? 'active' : ''} onClick={() => updateParam('view', null)}>
                <Table2 size={15} /> Table
              </button>
              <button type="button" className={view === 'kanban' ? 'active' : ''} onClick={() => updateParam('view', 'kanban')}>
                <Columns3 size={15} /> Kanban
              </button>
            </div>
            {isStaff ? (
              <Link to="/app/jobs?new=1" className="btn btn-primary"><Plus size={16} /> Create job</Link>
            ) : null}
          </>
        }
      />

      <div className="toolbar panel">
        <div className="search-box">
          <Search size={17} />
          <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search by job title, number, customer or address" aria-label="Search jobs" />
          {searchText ? <button type="button" className="search-clear" onClick={() => setSearchText('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
        <select value={status} onChange={(e) => updateParam('status', e.target.value || null)} aria-label="Filter by status">
          <option value="">All statuses</option>
          {JOB_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
        </select>
        <select value={priority} onChange={(e) => updateParam('priority', e.target.value || null)} aria-label="Filter by priority">
          <option value="">All priorities</option>
          {JOB_PRIORITIES.map((p) => <option key={p} value={p}>{p}</option>)}
        </select>
        {isStaff ? (
          <select value={technicianId} onChange={(e) => updateParam('technicianId', e.target.value || null)} aria-label="Filter by technician">
            <option value="">All technicians</option>
            {technicians.data?.items.map((t) => <option key={t.id} value={t.id}>{t.fullName}{t.employmentStatus === 'Inactive' ? ' (inactive)' : ''}</option>)}
          </select>
        ) : null}
        {hasFilters ? <button type="button" className="btn btn-ghost btn-sm" onClick={clearFilters}>Clear filters</button> : null}
      </div>

      {jobs.isLoading ? (
        <div className="panel"><PageLoader label="Loading jobs…" /></div>
      ) : jobs.error ? (
        <ErrorState message={errorMessage(jobs.error)} onRetry={() => jobs.refetch()} />
      ) : !jobs.data || jobs.data.items.length === 0 ? (
        <div className="panel">
          <EmptyState
            title={hasFilters ? 'No jobs match these filters' : isStaff ? 'No jobs yet' : 'No jobs assigned to you'}
            text={hasFilters ? 'Try a different search or clear the filters.' : isStaff ? 'Create your first job, assign a technician and it will show up here.' : 'When the office assigns you a job, it will appear here.'}
            action={hasFilters ? <button type="button" className="btn btn-secondary" onClick={clearFilters}>Clear filters</button> : isStaff ? <Link to="/app/jobs?new=1" className="btn btn-primary"><Plus size={16} /> Create job</Link> : undefined}
          />
        </div>
      ) : view === 'table' ? (
        <div className="panel panel-table">
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Customer</th>
                  <th>Technician</th>
                  <th>Schedule</th>
                  <th>Priority</th>
                  <th>Status</th>
                  <th className="th-actions">Actions</th>
                </tr>
              </thead>
              <tbody>
                {jobs.data.items.map((job) => (
                  <tr key={job.id}>
                    <td>
                      <Link to={`/app/jobs/${job.id}`} className="cell-link">
                        <strong>{job.title}</strong>
                        <span>{job.jobNumber} <DemoBadge show={job.isDemo} /></span>
                      </Link>
                    </td>
                    <td>{job.customerName}</td>
                    <td>{job.technicianName ?? <span className="muted">Unassigned</span>}</td>
                    <td className="nowrap">{formatDateShort(job.scheduledDate)} · {formatTime(job.startTime)}</td>
                    <td><span className={`badge priority-${slugStatus(job.priority)}`}>{job.priority}</span></td>
                    <td><StatusBadge status={job.status} /></td>
                    <td>
                      <div className="row-actions">
                        <Link to={`/app/jobs/${job.id}`} className="icon-btn" title="View job" aria-label={`View ${job.jobNumber}`}><Eye size={17} /></Link>
                        {isStaff ? (
                          <>
                            <button type="button" className="icon-btn" title="Edit job" aria-label={`Edit ${job.jobNumber}`} onClick={() => setEditJob(job)}><Pencil size={16} /></button>
                            <button type="button" className="icon-btn danger" title="Delete job" aria-label={`Delete ${job.jobNumber}`} onClick={() => { setDeleteError(null); setDeleteTarget(job) }}><Trash2 size={16} /></button>
                          </>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pagination page={jobs.data.page} totalPages={jobs.data.totalPages} total={jobs.data.total} onPage={(p) => updateParam('page', String(p))} noun="jobs" />
        </div>
      ) : (
        <div className="kanban-wrap">
          <div className="kanban-board">
            {JOB_STATUSES.map((colStatus) => {
              const colJobs = jobs.data.items.filter((j) => j.status === colStatus)
              return (
                <section className="kanban-col" key={colStatus}>
                  <header className={`kanban-head status-${slugStatus(colStatus)}`}>
                    <span>{colStatus}</span>
                    <strong>{colJobs.length}</strong>
                  </header>
                  <div className="kanban-cards">
                    {colJobs.length === 0 ? (
                      <div className="kanban-empty">No jobs</div>
                    ) : (
                      colJobs.map((job) => (
                        <article className="kanban-card" key={job.id}>
                          <div className="kanban-card-top">
                            <span className="job-number">{job.jobNumber} <DemoBadge show={job.isDemo} /></span>
                            <span className={`badge priority-${slugStatus(job.priority)}`}>{job.priority}</span>
                          </div>
                          <Link to={`/app/jobs/${job.id}`} className="kanban-title">{job.title}</Link>
                          <div className="kanban-meta">
                            <span>{job.customerName}</span>
                            <span>{formatDateShort(job.scheduledDate)} · {formatTime(job.startTime)}</span>
                            <span>{job.technicianName ?? 'Unassigned'}</span>
                          </div>
                          <div className="kanban-actions">
                            <button type="button" className="link-btn" onClick={() => openJob(job)}>Open job</button>
                            {isStaff ? (
                              <div className="row-actions">
                                <button type="button" className="icon-btn" title="Edit job" aria-label={`Edit ${job.jobNumber}`} onClick={() => setEditJob(job)}><Pencil size={15} /></button>
                                <button type="button" className="icon-btn danger" title="Delete job" aria-label={`Delete ${job.jobNumber}`} onClick={() => { setDeleteError(null); setDeleteTarget(job) }}><Trash2 size={15} /></button>
                              </div>
                            ) : null}
                          </div>
                        </article>
                      ))
                    )}
                  </div>
                </section>
              )
            })}
          </div>
          <p className="kanban-note">Showing jobs from this page of results. Use the filters to narrow the board.</p>
          <div className="panel kanban-pagination">
            <Pagination page={jobs.data.page} totalPages={jobs.data.totalPages} total={jobs.data.total} onPage={(p) => updateParam('page', String(p))} noun="jobs" />
          </div>
        </div>
      )}

      {showNew ? (
        <JobFormModal
          defaultDate={params.get('date') ?? undefined}
          defaultCustomerId={params.get('customerId') ?? undefined}
          onClose={closeNew}
        />
      ) : null}
      {editJob ? <JobFormModal job={editJob} onClose={() => setEditJob(null)} /> : null}
      {deleteTarget ? (
        <ConfirmDialog
          title={`Delete ${deleteTarget.jobNumber}?`}
          message={`“${deleteTarget.title}” will be permanently deleted along with its notes and photos. Linked estimates and invoices will stay, but will no longer be linked to this job.`}
          confirmLabel="Delete job"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteTarget(null) }}
        />
      ) : null}
    </div>
  )
}
