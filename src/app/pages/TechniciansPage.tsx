import { useEffect, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Eye, Pencil, Plus, Power, Search, Wrench, X } from 'lucide-react'

import type { Technician } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { TechnicianFormModal } from '../components/TechnicianFormModal'
import { Avatar, ConfirmDialog, DemoBadge, EmptyState, ErrorState, PageHeader, PageLoader, StatusBadge, useToast } from '../ui'

export function TechniciansPage() {
  const { me } = useAuth()
  const isOwner = me!.user.role === 'OWNER'
  const queryClient = useQueryClient()
  const toast = useToast()
  const [params, setParams] = useSearchParams()
  const showNew = params.get('new') === '1'
  const [searchText, setSearchText] = useState('')
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [editTech, setEditTech] = useState<Technician | null>(null)
  const [toggleTarget, setToggleTarget] = useState<Technician | null>(null)
  const [toggling, setToggling] = useState(false)
  const [toggleError, setToggleError] = useState<string | null>(null)

  useEffect(() => {
    if (searchText === search) return
    const timer = window.setTimeout(() => setSearch(searchText.trim()), 350)
    return () => window.clearTimeout(timer)
  }, [searchText, search])

  const qs = new URLSearchParams()
  if (search) qs.set('search', search)
  if (status) qs.set('status', status)
  const technicians = useQuery({ queryKey: ['technicians-list', qs.toString()], queryFn: () => api<{ items: Technician[] }>(`/technicians?${qs.toString()}`) })

  const closeNew = () => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.delete('new')
      return next
    }, { replace: true })
  }

  const confirmToggle = async () => {
    if (!toggleTarget) return
    const nextStatus = toggleTarget.employmentStatus === 'Active' ? 'Inactive' : 'Active'
    setToggling(true)
    setToggleError(null)
    try {
      await api(`/technicians/${toggleTarget.id}`, { method: 'PATCH', body: { employmentStatus: nextStatus } })
      queryClient.invalidateQueries()
      toast.push(nextStatus === 'Inactive' ? `${toggleTarget.fullName} deactivated. They cannot sign in or take new jobs.` : `${toggleTarget.fullName} reactivated.`)
      setToggleTarget(null)
    } catch (error) {
      setToggleError(errorMessage(error))
    } finally {
      setToggling(false)
    }
  }

  const items = technicians.data?.items ?? []
  const activeCount = items.filter((t) => t.employmentStatus === 'Active').length
  const hasFilters = Boolean(search || status)

  return (
    <div>
      <PageHeader
        eyebrow="Team"
        title="Technicians"
        subtitle="Manage field staff, skills and availability. Inactive technicians keep their history but cannot take new jobs."
        actions={isOwner ? <Link to="/app/technicians?new=1" className="btn btn-primary"><Plus size={16} /> Add technician</Link> : undefined}
      />

      <div className="toolbar panel">
        <div className="search-box">
          <Search size={17} />
          <input value={searchText} onChange={(e) => setSearchText(e.target.value)} placeholder="Search by name, email, phone or skill" aria-label="Search technicians" />
          {searchText ? <button type="button" className="search-clear" onClick={() => setSearchText('')} aria-label="Clear search"><X size={15} /></button> : null}
        </div>
        <select value={status} onChange={(e) => setStatus(e.target.value)} aria-label="Filter by employment status">
          <option value="">All statuses</option>
          <option value="Active">Active</option>
          <option value="Inactive">Inactive</option>
        </select>
        {hasFilters ? <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setSearchText(''); setSearch(''); setStatus('') }}>Clear filters</button> : null}
        {!technicians.isLoading && !technicians.error ? <span className="toolbar-count">{activeCount} active · {items.length} shown</span> : null}
      </div>

      {technicians.isLoading ? (
        <div className="panel"><PageLoader label="Loading technicians…" /></div>
      ) : technicians.error ? (
        <ErrorState message={errorMessage(technicians.error)} onRetry={() => technicians.refetch()} />
      ) : items.length === 0 ? (
        <div className="panel">
          <EmptyState
            icon={<Wrench size={22} />}
            title={hasFilters ? 'No technicians match these filters' : 'No technicians yet'}
            text={hasFilters ? 'Try a different search or clear the filters.' : 'Add a technician to start assigning jobs. Each technician gets their own login.'}
            action={hasFilters ? <button type="button" className="btn btn-secondary" onClick={() => { setSearchText(''); setSearch(''); setStatus('') }}>Clear filters</button> : isOwner ? <Link to="/app/technicians?new=1" className="btn btn-primary"><Plus size={16} /> Add technician</Link> : undefined}
          />
        </div>
      ) : (
        <div className="tech-grid">
          {items.map((t) => (
            <article className={`tech-card ${t.employmentStatus === 'Inactive' ? 'inactive' : ''}`} key={t.id}>
              <div className="tech-card-head">
                <Avatar name={t.fullName} size="lg" />
                <div className="tech-card-id">
                  <h3>{t.fullName} <DemoBadge show={t.isDemo} /></h3>
                  <span>{t.email}</span>
                  {t.phone ? <span>{t.phone}</span> : null}
                </div>
                <StatusBadge status={t.employmentStatus} />
              </div>
              <div className="skill-pills">
                {t.skills.length ? t.skills.map((skill) => <span className="pill" key={skill}>{skill}</span>) : <span className="muted small">No skills listed</span>}
              </div>
              {t.availability ? <p className="tech-avail">Availability: {t.availability}</p> : null}
              {t.employmentStatus === 'Inactive' ? <p className="tech-inactive-note">Inactive — cannot be assigned new jobs or sign in.</p> : null}
              <div className="tech-stats">
                <div><strong>{t.activeJobs ?? 0}</strong><span>Active jobs</span></div>
                <div><strong>{t.upcomingJobs ?? 0}</strong><span>Upcoming</span></div>
                <div><strong>{t.completedJobs ?? 0}</strong><span>Completed</span></div>
              </div>
              <div className="tech-card-actions">
                <Link to={`/app/technicians/${t.id}`} className="btn btn-secondary btn-sm"><Eye size={15} /> View profile</Link>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setEditTech(t)}><Pencil size={15} /> Edit</button>
                {isOwner ? (
                  <button
                    type="button"
                    className={`btn btn-sm ${t.employmentStatus === 'Active' ? 'btn-danger-outline' : 'btn-teal'}`}
                    onClick={() => { setToggleError(null); setToggleTarget(t) }}
                  >
                    <Power size={15} /> {t.employmentStatus === 'Active' ? 'Deactivate' : 'Reactivate'}
                  </button>
                ) : null}
              </div>
            </article>
          ))}
        </div>
      )}

      {showNew && isOwner ? <TechnicianFormModal isOwner={isOwner} onClose={closeNew} /> : null}
      {editTech ? <TechnicianFormModal technician={editTech} isOwner={isOwner} onClose={() => setEditTech(null)} /> : null}
      {toggleTarget ? (
        <ConfirmDialog
          title={toggleTarget.employmentStatus === 'Active' ? `Deactivate ${toggleTarget.fullName}?` : `Reactivate ${toggleTarget.fullName}?`}
          message={
            toggleTarget.employmentStatus === 'Active'
              ? 'They will be signed out everywhere and cannot sign in or be assigned new jobs. Existing jobs stay linked to them, and you can reactivate them later.'
              : 'They will be able to sign in again and can be assigned new jobs.'
          }
          confirmLabel={toggleTarget.employmentStatus === 'Active' ? 'Deactivate technician' : 'Reactivate technician'}
          tone={toggleTarget.employmentStatus === 'Active' ? 'danger' : 'primary'}
          busy={toggling}
          error={toggleError}
          onConfirm={confirmToggle}
          onClose={() => { if (!toggling) setToggleTarget(null) }}
        />
      ) : null}
    </div>
  )
}
