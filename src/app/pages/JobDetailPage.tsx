import { useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  ArrowLeft,
  CalendarDays,
  Camera,
  Clock,
  FileText,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  ReceiptText,
  Trash2,
  Upload,
  User,
} from 'lucide-react'

import { JOB_STATUSES, type ActivityItem, type Job, type JobAttachment, type JobNote } from '../../shared/types'
import { api, errorMessage } from '../api'
import { useAuth } from '../auth'
import { JobFormModal } from '../components/JobFormModal'
import {
  formatDate,
  formatDateTime,
  formatDuration,
  formatFileSize,
  formatMoney,
  formatTime,
  formatTimeRange,
  relativeTime,
  slugStatus,
} from '../format'
import { Avatar, ConfirmDialog, DemoBadge, EmptyState, ErrorState, Field, InlineError, Modal, PageLoader, StatusBadge, useToast } from '../ui'

interface JobDetailResponse {
  job: Job
  notes: JobNote[]
  attachments: JobAttachment[]
  estimates: { id: string; estimateNumber: string; status: string; issueDate: string; expirationDate: string; totalCents: number; isDemo: boolean }[]
  invoices: { id: string; invoiceNumber: string; status: string; issueDate: string; dueDate: string; totalCents: number; paidAmountCents: number; outstandingCents: number; isDemo: boolean }[]
  activity: ActivityItem[]
  access: { canEdit: boolean; canViewFinancials: boolean }
  capabilities: { files: boolean }
}

export function JobDetailPage() {
  const { id = '' } = useParams()
  const { me } = useAuth()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const toast = useToast()
  const currency = me!.business.currency
  const isStaff = me!.user.role !== 'TECHNICIAN'

  const jobQuery = useQuery({
    queryKey: ['job', id],
    queryFn: () => api<JobDetailResponse>(`/jobs/${id}`),
    enabled: Boolean(id),
  })

  const [editOpen, setEditOpen] = useState(false)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string | null>(null)
  const [noteText, setNoteText] = useState('')
  const [noteBusy, setNoteBusy] = useState(false)
  const [noteError, setNoteError] = useState<string | null>(null)
  const [statusValue, setStatusValue] = useState('')
  const [statusBusy, setStatusBusy] = useState(false)
  const [statusError, setStatusError] = useState<string | null>(null)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState<string | null>(null)
  const [preview, setPreview] = useState<JobAttachment | null>(null)
  const [photoTarget, setPhotoTarget] = useState<JobAttachment | null>(null)
  const [photoDeleting, setPhotoDeleting] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)

  if (jobQuery.isLoading) return <PageLoader label="Loading job…" />
  if (jobQuery.error) {
    return (
      <div>
        <Link to="/app/jobs" className="back-link"><ArrowLeft size={16} /> Back to jobs</Link>
        <ErrorState message={errorMessage(jobQuery.error)} onRetry={() => jobQuery.refetch()} />
      </div>
    )
  }
  if (!jobQuery.data) return null
  const { job, notes, attachments, estimates, invoices, activity, capabilities } = jobQuery.data
  const currentStatus = statusValue || job.status
  const refresh = () => queryClient.invalidateQueries()

  const updateStatus = async (nextStatus: string) => {
    if (nextStatus === job.status) return
    setStatusBusy(true)
    setStatusError(null)
    try {
      await api(`/jobs/${job.id}`, { method: 'PATCH', body: { status: nextStatus } })
      setStatusValue('')
      await refresh()
      toast.push(`${job.jobNumber} is now ${nextStatus}.`)
    } catch (error) {
      setStatusError(errorMessage(error))
    } finally {
      setStatusBusy(false)
    }
  }

  const submitNote = async (event: FormEvent) => {
    event.preventDefault()
    setNoteError(null)
    if (!noteText.trim()) {
      setNoteError('Write a note before saving.')
      return
    }
    setNoteBusy(true)
    try {
      await api(`/jobs/${job.id}/notes`, { method: 'POST', body: { note: noteText.trim() } })
      setNoteText('')
      await refresh()
      toast.push('Note added to the job.')
    } catch (error) {
      setNoteError(errorMessage(error))
    } finally {
      setNoteBusy(false)
    }
  }

  const uploadPhoto = async (file: File | null) => {
    if (!file) return
    setUploadError(null)
    setUploading(true)
    const form = new FormData()
    form.append('file', file)
    try {
      await api(`/jobs/${job.id}/attachments`, { method: 'POST', form })
      await refresh()
      toast.push('Photo uploaded.')
    } catch (error) {
      setUploadError(errorMessage(error))
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const deletePhoto = async () => {
    if (!photoTarget) return
    setPhotoDeleting(true)
    try {
      await api(`/jobs/${job.id}/attachments/${photoTarget.id}`, { method: 'DELETE' })
      await refresh()
      toast.push('Photo removed.')
      setPhotoTarget(null)
    } catch (error) {
      toast.push(errorMessage(error), 'error')
    } finally {
      setPhotoDeleting(false)
    }
  }

  const confirmDelete = async () => {
    setDeleting(true)
    setDeleteError(null)
    try {
      await api(`/jobs/${job.id}`, { method: 'DELETE' })
      queryClient.invalidateQueries()
      toast.push(`${job.jobNumber} deleted.`)
      navigate('/app/jobs')
    } catch (error) {
      setDeleteError(errorMessage(error))
      setDeleting(false)
    }
  }

  const startAction =
    job.status === 'New' || job.status === 'Scheduled'
      ? { label: 'Start job', next: 'In Progress' }
      : job.status === 'In Progress'
        ? { label: 'Mark completed', next: 'Completed' }
        : null

  return (
    <div className="job-detail">
      <Link to="/app/jobs" className="back-link"><ArrowLeft size={16} /> Back to {isStaff ? 'jobs' : 'my jobs'}</Link>

      <div className="detail-top">
        <div>
          <div className="detail-number">{job.jobNumber} <DemoBadge show={job.isDemo} /></div>
          <h1>{job.title}</h1>
          <div className="detail-badges">
            <StatusBadge status={job.status} />
            <span className={`badge priority-${slugStatus(job.priority)}`}>{job.priority} priority</span>
          </div>
        </div>
        {isStaff ? (
          <div className="page-actions">
            <button type="button" className="btn btn-secondary" onClick={() => setEditOpen(true)}><Pencil size={16} /> Edit job</button>
            <button type="button" className="btn btn-danger-outline" onClick={() => { setDeleteError(null); setDeleteOpen(true) }}><Trash2 size={16} /> Delete</button>
          </div>
        ) : null}
      </div>

      {!isStaff ? (
        <section className="panel status-update-panel">
          <div className="panel-head">
            <div>
              <h2>Job status</h2>
              <p>Keep the office informed. Status changes are saved immediately.</p>
            </div>
          </div>
          <div className="status-update-row">
            <Field label="Update status">
              <select value={currentStatus} onChange={(e) => setStatusValue(e.target.value)}>
                {JOB_STATUSES.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
            </Field>
            <button type="button" className="btn btn-primary" disabled={statusBusy || currentStatus === job.status} onClick={() => updateStatus(currentStatus)}>
              {statusBusy ? 'Saving…' : 'Save status'}
            </button>
            {startAction ? (
              <button type="button" className="btn btn-teal" disabled={statusBusy} onClick={() => updateStatus(startAction.next)}>
                {startAction.label}
              </button>
            ) : null}
          </div>
          <InlineError message={statusError} />
        </section>
      ) : null}

      <div className="detail-grid">
        <div className="detail-main">
          <section className="panel">
            <h2 className="panel-title">Job details</h2>
            <p className="detail-description">{job.description || <span className="muted">No description was added.</span>}</p>
            {isStaff && job.internalNotes ? (
              <div className="internal-note">
                <strong>Internal notes</strong>
                <p>{job.internalNotes}</p>
                <small>Visible to the office team only.</small>
              </div>
            ) : null}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Customer</h2>
                <p>Contact details and the service address for this job.</p>
              </div>
              {isStaff ? <Link to={`/app/customers/${job.customerId}`} className="text-link">Customer profile</Link> : null}
            </div>
            <div className="customer-box">
              <div className="customer-box-name">
                <Avatar name={job.customerName} size="md" />
                <div>
                  <strong>{job.customerName}</strong>
                  <span>Customer</span>
                </div>
              </div>
              <div className="contact-rows">
                {job.customerPhone ? (
                  <a href={`tel:${job.customerPhone}`}><Phone size={16} /><span>{job.customerPhone}</span></a>
                ) : (
                  <span className="muted-row"><Phone size={16} /> No phone number</span>
                )}
                {job.customerEmail ? (
                  <a href={`mailto:${job.customerEmail}`}><Mail size={16} /><span>{job.customerEmail}</span></a>
                ) : (
                  <span className="muted-row"><Mail size={16} /> No email address</span>
                )}
                <div className="contact-address"><MapPin size={16} /><span>{job.serviceAddress}</span></div>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Job notes</h2>
                <p>Updates from the office and technician, newest first.</p>
              </div>
            </div>
            <form onSubmit={submitNote} className="note-form">
              <textarea rows={2} value={noteText} onChange={(e) => setNoteText(e.target.value)} placeholder={isStaff ? 'Add a note for the team or technician…' : 'Add an update, for example what you found on site…'} />
              <InlineError message={noteError} />
              <div className="note-form-foot">
                <button type="submit" className="btn btn-primary btn-sm" disabled={noteBusy}>
                  <Plus size={15} /> {noteBusy ? 'Saving…' : 'Add note'}
                </button>
              </div>
            </form>
            {notes.length === 0 ? (
              <EmptyState icon={<FileText size={22} />} title="No notes yet" text="Add the first note to keep a record of what happened on this job." />
            ) : (
              <ul className="notes-list">
                {notes.map((note) => (
                  <li key={note.id}>
                    <Avatar name={note.authorName} size="sm" tone={me!.user.role === 'TECHNICIAN' ? 'teal' : 'navy'} />
                    <div className="note-bubble">
                      <div className="note-meta"><strong>{note.authorName}</strong><span>{relativeTime(note.createdAt)} · {formatDateTime(note.createdAt)}</span></div>
                      <p>{note.note}</p>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Photos</h2>
                <p>Job photos help the office see what you see on site.</p>
              </div>
              {capabilities.files ? (
                <>
                  <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={(e) => uploadPhoto(e.target.files?.[0] ?? null)} />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()} disabled={uploading}>
                    <Upload size={15} /> {uploading ? 'Uploading…' : 'Upload photo'}
                  </button>
                </>
              ) : null}
            </div>
            {!capabilities.files ? (
              <div className="notice notice-info"><Camera size={18} /><div><strong>Photo storage is not attached</strong><p>Add R2 storage named FILES to enable job photo uploads. Notes and status updates still work.</p></div></div>
            ) : null}
            <InlineError message={uploadError} />
            {attachments.length === 0 ? (
              capabilities.files ? <EmptyState icon={<Camera size={22} />} title="No photos yet" text="Upload a photo of the problem, the work or the finished job." /> : null
            ) : (
              <div className="photo-grid">
                {attachments.map((att) => {
                  const url = `/api/jobs/${job.id}/attachments/${att.id}`
                  return (
                    <figure className="photo-card" key={att.id}>
                      <button type="button" className="photo-thumb" onClick={() => setPreview(att)} aria-label={`View ${att.fileName}`}>
                        <img src={url} alt={att.fileName} loading="lazy" />
                      </button>
                      <figcaption>
                        <span title={att.fileName}>{att.fileName}</span>
                        <small>{formatFileSize(att.size)}{att.uploaderName ? ` · ${att.uploaderName}` : ''}</small>
                      </figcaption>
                      <button type="button" className="photo-delete" onClick={() => setPhotoTarget(att)} aria-label={`Delete ${att.fileName}`}><Trash2 size={14} /></button>
                    </figure>
                  )
                })}
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <div>
                <h2>Activity history</h2>
                <p>Changes recorded on this job.</p>
              </div>
            </div>
            {activity.length === 0 ? (
              <EmptyState title="No activity recorded yet" />
            ) : (
              <ul className="activity-list">
                {activity.map((a) => (
                  <li key={a.id}>
                    <span className="activity-dot" />
                    <div>
                      <p>{a.summary}</p>
                      <span>{a.userName ?? 'System'} · {formatDateTime(a.createdAt)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>

        <aside className="detail-side">
          <section className="panel side-panel">
            <h2 className="panel-title">Schedule</h2>
            <ul className="side-facts">
              <li><CalendarDays size={17} /><div><span>Date</span><strong>{formatDate(job.scheduledDate, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' })}</strong></div></li>
              <li><Clock size={17} /><div><span>Time</span><strong>{formatTimeRange(job.startTime, job.estimatedDurationMinutes)}</strong><small>{formatDuration(job.estimatedDurationMinutes)} estimated</small></div></li>
              <li><User size={17} /><div><span>Technician</span>{job.technicianId ? (isStaff ? <Link to={`/app/technicians/${job.technicianId}`} className="text-link">{job.technicianName}</Link> : <strong>{job.technicianName}</strong>) : <strong className="muted">Unassigned</strong>}</div></li>
            </ul>
            <div className="side-meta">
              <div><span>Job created</span><strong>{formatDateTime(job.createdAt)}</strong></div>
              {job.completedAt ? <div><span>Completed</span><strong>{formatDateTime(job.completedAt)}</strong></div> : null}
              <div><span>Start time</span><strong>{formatTime(job.startTime)}</strong></div>
            </div>
          </section>

          {isStaff ? (
            <section className="panel side-panel">
              <div className="panel-head">
                <h2 className="panel-title">Financial records</h2>
              </div>
              <div className="side-finance">
                <div className="side-finance-head">
                  <span><FileText size={15} /> Estimates</span>
                  <Link to={`/app/estimates?new=1&customerId=${job.customerId}&jobId=${job.id}`} className="link-btn"><Plus size={14} /> New</Link>
                </div>
                {estimates.length === 0 ? (
                  <p className="muted small">No estimates linked to this job.</p>
                ) : (
                  estimates.map((e) => (
                    <Link to={`/app/estimates/${e.id}`} key={e.id} className="finance-mini">
                      <div><strong>{e.estimateNumber} <DemoBadge show={e.isDemo} /></strong><span>{formatDate(e.issueDate)}</span></div>
                      <div className="finance-mini-right"><StatusBadge status={e.status} /><strong>{formatMoney(e.totalCents, currency)}</strong></div>
                    </Link>
                  ))
                )}
                <div className="side-finance-head" style={{ marginTop: 16 }}>
                  <span><ReceiptText size={15} /> Invoices</span>
                  <Link to={`/app/invoices?new=1&customerId=${job.customerId}&jobId=${job.id}`} className="link-btn"><Plus size={14} /> New</Link>
                </div>
                {invoices.length === 0 ? (
                  <p className="muted small">No invoices linked to this job.</p>
                ) : (
                  invoices.map((inv) => (
                    <Link to={`/app/invoices/${inv.id}`} key={inv.id} className="finance-mini">
                      <div><strong>{inv.invoiceNumber} <DemoBadge show={inv.isDemo} /></strong><span>Balance {formatMoney(inv.outstandingCents, currency)}</span></div>
                      <div className="finance-mini-right"><StatusBadge status={inv.status} /><strong>{formatMoney(inv.totalCents, currency)}</strong></div>
                    </Link>
                  ))
                )}
              </div>
            </section>
          ) : (
            <section className="panel side-panel tech-access-note">
              <h2 className="panel-title">Your access</h2>
              <p>You can see this job because it is assigned to you. You can update its status, add notes and upload photos. Customer billing and financial records are hidden for technician accounts.</p>
            </section>
          )}
        </aside>
      </div>

      {editOpen ? <JobFormModal job={job} onClose={() => setEditOpen(false)} /> : null}
      {deleteOpen ? (
        <ConfirmDialog
          title={`Delete ${job.jobNumber}?`}
          message={`“${job.title}” will be permanently deleted along with its notes and photos. Linked estimates and invoices will stay, but will no longer be linked to this job.`}
          confirmLabel="Delete job"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onClose={() => { if (!deleting) setDeleteOpen(false) }}
        />
      ) : null}
      {preview ? (
        <Modal title={preview.fileName} description={`${formatFileSize(preview.size)}${preview.uploaderName ? ` · uploaded by ${preview.uploaderName}` : ''}`} onClose={() => setPreview(null)} size="lg">
          <img src={`/api/jobs/${job.id}/attachments/${preview.id}`} alt={preview.fileName} className="photo-preview-img" />
        </Modal>
      ) : null}
      {photoTarget ? (
        <ConfirmDialog
          title="Delete this photo?"
          message={`“${photoTarget.fileName}” will be removed from this job.`}
          confirmLabel="Delete photo"
          busy={photoDeleting}
          onConfirm={deletePhoto}
          onClose={() => { if (!photoDeleting) setPhotoTarget(null) }}
        />
      ) : null}
    </div>
  )
}
