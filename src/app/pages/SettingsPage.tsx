import { useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  Building2,
  Briefcase,
  Check,
  Info,
  Lock,
  LogOut,
  MailPlus,
  Plus,
  Power,
  ReceiptText,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Upload,
  User,
  Users,
  X,
} from 'lucide-react'

import { BUSINESS_TYPES, CURRENCIES, type Business, type BusinessSettings, type TeamInvitation } from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { useAuth } from '../auth'
import { formatDateTime } from '../format'
import { Avatar, ConfirmDialog, DemoBadge, EmptyState, ErrorState, Field, InlineError, Modal, PageHeader, PageLoader, StatusBadge, useToast } from '../ui'

interface TeamMember {
  id: string
  name: string
  email: string
  role: 'OWNER' | 'MANAGER' | 'TECHNICIAN'
  active: boolean
  isDemo: boolean
  technicianId: string | null
  employmentStatus: string | null
  lastLoginAt: number | null
  createdAt: number
  canManage: boolean
}

interface SettingsData {
  business: Business
  settings: BusinessSettings | null
  team: TeamMember[]
  capabilities: { files: boolean; email: boolean }
  demo: { hasDemo: boolean }
}

const FALLBACK_TZ = ['UTC', 'America/New_York', 'America/Chicago', 'America/Denver', 'America/Los_Angeles', 'America/Toronto', 'Europe/London', 'Europe/Berlin', 'Europe/Paris', 'Asia/Kolkata', 'Asia/Dubai', 'Asia/Singapore', 'Australia/Sydney', 'Africa/Johannesburg', 'Africa/Lagos', 'Pacific/Auckland']

function timezoneOptions(): string[] {
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    const list = intl.supportedValuesOf?.('timeZone')
    if (list && list.length) return list
  } catch {
    // use fallback
  }
  return FALLBACK_TZ
}

function ReadOnlyNotice() {
  return (
    <div className="notice notice-info">
      <Lock size={18} />
      <div><strong>Read-only for your role</strong><p>Only the business owner can change these settings. You can review them here.</p></div>
    </div>
  )
}

function useRefreshAll() {
  const queryClient = useQueryClient()
  return () => queryClient.invalidateQueries()
}

/* ---------- business profile ---------- */

function BusinessSection({ data, canEdit }: { data: SettingsData; canEdit: boolean }) {
  const refreshAll = useRefreshAll()
  const toast = useToast()
  const b = data.business
  const [form, setForm] = useState({
    name: b.name,
    businessType: b.businessType,
    email: b.email ?? '',
    phone: b.phone ?? '',
    address: b.address ?? '',
    website: b.website ?? '',
    currency: b.currency,
    timezone: b.timezone,
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [logoBusy, setLogoBusy] = useState(false)
  const [logoError, setLogoError] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const timezones = useMemo(timezoneOptions, [])

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!canEdit) return
    setError(null)
    const next: Record<string, string> = {}
    if (form.name.trim().length < 2) next.name = 'Enter your business name.'
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address or leave it blank.'
    if (form.website.trim() && !/^https?:\/\/[^\s]+$/i.test(form.website.trim())) next.website = 'Start the website address with http:// or https://, or leave it blank.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api('/settings/business', { method: 'PATCH', body: form })
      refreshAll()
      toast.push('Business profile saved.')
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const uploadLogo = async (file: File | null) => {
    if (!file) return
    setLogoError(null)
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setLogoError('Upload a PNG, JPEG or WebP image.')
      return
    }
    if (file.size > 2 * 1024 * 1024) {
      setLogoError('Logo must be 2 MB or smaller.')
      return
    }
    setLogoBusy(true)
    const fd = new FormData()
    fd.append('file', file)
    try {
      await api('/settings/logo', { method: 'PUT', form: fd })
      refreshAll()
      toast.push('Logo updated.')
    } catch (err) {
      setLogoError(errorMessage(err))
    } finally {
      setLogoBusy(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const removeLogo = async () => {
    setLogoError(null)
    setLogoBusy(true)
    try {
      await api('/settings/logo', { method: 'DELETE' })
      refreshAll()
      toast.push('Logo removed.')
    } catch (err) {
      setLogoError(errorMessage(err))
    } finally {
      setLogoBusy(false)
    }
  }

  return (
    <div className="settings-section">
      {!canEdit ? <ReadOnlyNotice /> : null}
      <form onSubmit={save} className="form-stack" noValidate>
        <section className="panel">
          <div className="panel-head"><div><h2>Business profile</h2><p>These details appear on your workspace and printed invoices.</p></div></div>
          <InlineError message={error} />
          <div className="form-grid-2">
            <Field label="Business name" error={fields.name} required>
              <input value={form.name} onChange={(e) => set('name', e.target.value)} disabled={!canEdit} />
            </Field>
            <Field label="Business type" error={fields.businessType} required>
              <select value={form.businessType} onChange={(e) => set('businessType', e.target.value)} disabled={!canEdit}>
                {BUSINESS_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
              </select>
            </Field>
          </div>
          <div className="form-grid-2">
            <Field label="Business email" error={fields.email}>
              <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} disabled={!canEdit} placeholder="office@company.com" />
            </Field>
            <Field label="Phone" error={fields.phone}>
              <input value={form.phone} onChange={(e) => set('phone', e.target.value)} disabled={!canEdit} placeholder="Business phone number" />
            </Field>
          </div>
          <Field label="Address" error={fields.address}>
            <textarea rows={2} value={form.address} onChange={(e) => set('address', e.target.value)} disabled={!canEdit} placeholder="Street, city, postcode" />
          </Field>
          <Field label="Website" error={fields.website} hint="Include https:// at the start.">
            <input value={form.website} onChange={(e) => set('website', e.target.value)} disabled={!canEdit} placeholder="https://www.company.com" />
          </Field>
          <div className="form-grid-2">
            <Field label="Currency" error={fields.currency} hint="Used for all amounts in the workspace." required>
              <select value={form.currency} onChange={(e) => set('currency', e.target.value)} disabled={!canEdit}>
                {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </Field>
            <Field label="Time zone" error={fields.timezone} hint="Controls today’s date, due dates and report ranges." required>
              <select value={form.timezone} onChange={(e) => set('timezone', e.target.value)} disabled={!canEdit}>
                {!timezones.includes(form.timezone) ? <option value={form.timezone}>{form.timezone}</option> : null}
                {timezones.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, ' ')}</option>)}
              </select>
            </Field>
          </div>
          {canEdit ? (
            <div className="form-actions">
              <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save business profile'}</button>
            </div>
          ) : null}
        </section>
      </form>

      <section className="panel">
        <div className="panel-head"><div><h2>Business logo</h2><p>Shown in the sidebar and at the top of printed invoices.</p></div></div>
        {!data.capabilities.files ? (
          <div className="notice notice-info"><Info size={18} /><div><strong>File storage is not attached</strong><p>Add R2 storage named FILES to enable logo and job photo uploads.</p></div></div>
        ) : (
          <div className="logo-settings">
            <div className="logo-preview">
              {b.hasLogo ? <img src={`/api/settings/logo?v=${b.updatedAt}`} alt="Business logo" /> : <span className="biz-initials large">{b.name.slice(0, 2).toUpperCase()}</span>}
            </div>
            <div className="logo-actions">
              <div><strong>{b.hasLogo ? 'Current logo' : 'No logo uploaded'}</strong><span>PNG, JPEG or WebP, up to 2 MB.</span></div>
              {canEdit ? (
                <div className="page-actions">
                  <input ref={fileRef} type="file" accept="image/png,image/jpeg,image/webp" className="sr-only" onChange={(e) => uploadLogo(e.target.files?.[0] ?? null)} />
                  <button type="button" className="btn btn-secondary btn-sm" onClick={() => fileRef.current?.click()} disabled={logoBusy}><Upload size={15} /> {logoBusy ? 'Uploading…' : b.hasLogo ? 'Replace logo' : 'Upload logo'}</button>
                  {b.hasLogo ? <button type="button" className="btn btn-danger-outline btn-sm" onClick={removeLogo} disabled={logoBusy}><Trash2 size={15} /> Remove</button> : null}
                </div>
              ) : null}
            </div>
          </div>
        )}
        <InlineError message={logoError} />
      </section>
    </div>
  )
}

/* ---------- team & permissions ---------- */

function AddManagerModal({ onClose }: { onClose: () => void }) {
  const refreshAll = useRefreshAll()
  const toast = useToast()
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (form.name.trim().length < 2) next.name = 'Enter the manager’s full name.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.'
    if (form.password.length < 8) next.password = 'Use at least 8 characters.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api('/team', { method: 'POST', body: { name: form.name.trim(), email: form.email.trim().toLowerCase(), password: form.password, role: 'MANAGER' } })
      refreshAll()
      toast.push(`${form.name.trim()} added as a Manager.`)
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Add manager"
      description="Managers can manage customers, jobs, technicians, estimates and invoices, and view reports."
      onClose={onClose}
      size="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" form="add-manager-form" className="btn btn-primary" disabled={busy}>{busy ? 'Adding…' : 'Add manager'}</button></>}
    >
      <form id="add-manager-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <Field label="Full name" error={fields.name} required><input value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} autoFocus /></Field>
        <Field label="Email (login)" error={fields.email} required><input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} autoComplete="off" /></Field>
        <Field label="Temporary password" error={fields.password} hint="At least 8 characters. Share it with the manager so they can sign in." required><input type="password" value={form.password} onChange={(e) => setForm((f) => ({ ...f, password: e.target.value }))} autoComplete="new-password" /></Field>
      </form>
    </Modal>
  )
}

function ResetManagerPasswordModal({ member, onClose }: { member: TeamMember; onClose: () => void }) {
  const refreshAll = useRefreshAll()
  const toast = useToast()
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (password.length < 8) next.password = 'Use at least 8 characters.'
    if (confirm !== password) next.confirm = 'The passwords do not match.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api(`/team/${member.id}`, { method: 'PATCH', body: { password } })
      refreshAll()
      toast.push(`Password reset for ${member.name}. They have been signed out everywhere.`)
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title={`Reset password — ${member.name}`}
      description="Set a new temporary password. The manager will be signed out of all sessions."
      onClose={onClose}
      size="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" form="reset-manager-form" className="btn btn-primary" disabled={busy}>{busy ? 'Resetting…' : 'Reset password'}</button></>}
    >
      <form id="reset-manager-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <Field label="New password" error={fields.password} hint="At least 8 characters." required><input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus /></Field>
        <Field label="Confirm new password" error={fields.confirm} required><input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" /></Field>
      </form>
    </Modal>
  )
}

function PermissionsMatrix() {
  const rows: [string, boolean, boolean, boolean][] = [
    ['View dashboard and assigned jobs', true, true, true],
    ['Manage customers, jobs and calendar', true, true, false],
    ['Assign technicians to jobs and schedules', true, true, false],
    ['Add technician logins, reset passwords and deactivate accounts', true, false, false],
    ['Create and manage estimates and invoices', true, true, false],
    ['Record payments and see financial reports', true, true, false],
    ['Change business, job and invoice settings', true, false, false],
    ['Invite team members, add managers and reset access', true, false, false],
    ['Update own assigned job status, notes and photos', true, true, true],
  ]
  const cell = (yes: boolean): ReactNode => (yes ? <span className="perm-yes"><Check size={15} /> Yes</span> : <span className="perm-no"><X size={15} /> No</span>)
  return (
    <div className="table-wrap">
      <table className="data-table compact permissions-table">
        <thead><tr><th>Permission</th><th>Owner</th><th>Manager</th><th>Technician</th></tr></thead>
        <tbody>
          {rows.map(([label, owner, manager, tech]) => (
            <tr key={label}><td>{label}</td><td>{cell(owner)}</td><td>{cell(manager)}</td><td>{cell(tech)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

function InviteMemberModal({ onClose }: { onClose: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [form, setForm] = useState({ fullName: '', email: '', role: 'TECHNICIAN', message: '' })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.'
    if (form.role !== 'MANAGER' && form.role !== 'TECHNICIAN') next.role = 'Choose Manager or Technician.'
    if (form.message.trim().length > 500) next.message = 'Keep the message to 500 characters or fewer.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api('/team/invitations', {
        method: 'POST',
        body: {
          fullName: form.fullName.trim() || undefined,
          email: form.email.trim().toLowerCase(),
          role: form.role,
          message: form.message.trim() || undefined,
        },
      })
      await queryClient.invalidateQueries({ queryKey: ['team-invitations'] })
      toast.push(`Invitation email sent to ${form.email.trim().toLowerCase()}.`)
      onClose()
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  return (
    <Modal
      title="Invite team member"
      description="CrewFlow emails a secure, one-time invitation link. The person sets their own password when they accept."
      onClose={onClose}
      size="md"
      footer={<><button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Cancel</button><button type="submit" form="invite-member-form" className="btn btn-primary" disabled={busy}><MailPlus size={16} /> {busy ? 'Sending…' : 'Send Invitation'}</button></>}
    >
      <form id="invite-member-form" onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <Field label="Full name" error={fields.fullName} hint="Optional."><input value={form.fullName} onChange={(e) => setForm((f) => ({ ...f, fullName: e.target.value }))} autoFocus /></Field>
        <Field label="Email address" error={fields.email} required><input type="email" value={form.email} onChange={(e) => setForm((f) => ({ ...f, email: e.target.value }))} autoComplete="off" placeholder="person@example.com" /></Field>
        <Field label="Role" error={fields.role} hint="The role is assigned by the server when the invitation is accepted. Invitations cannot grant Owner access." required>
          <select value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value }))}>
            <option value="TECHNICIAN">Technician</option>
            <option value="MANAGER">Manager</option>
          </select>
        </Field>
        <Field label="Personal message" error={fields.message} hint="Optional. Shown in the email and on the invitation page."><textarea rows={3} value={form.message} onChange={(e) => setForm((f) => ({ ...f, message: e.target.value }))} maxLength={500} /></Field>
      </form>
    </Modal>
  )
}

function InvitationsPanel({ onInvite }: { onInvite: () => void }) {
  const queryClient = useQueryClient()
  const toast = useToast()
  const [resendTarget, setResendTarget] = useState<TeamInvitation | null>(null)
  const [revokeTarget, setRevokeTarget] = useState<TeamInvitation | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const list = useQuery({
    queryKey: ['team-invitations'],
    queryFn: () => api<{ items: TeamInvitation[]; emailConfigured: boolean }>('/team/invitations'),
  })
  const refreshAll = useRefreshAll()

  const confirmResend = async () => {
    if (!resendTarget) return
    setBusyId(resendTarget.id)
    setActionError(null)
    try {
      await api(`/team/invitations/${resendTarget.id}/resend`, { method: 'POST' })
      await queryClient.invalidateQueries({ queryKey: ['team-invitations'] })
      toast.push(`Invitation resent to ${resendTarget.email} with a new 72-hour link.`)
      setResendTarget(null)
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  const confirmRevoke = async () => {
    if (!revokeTarget) return
    setBusyId(revokeTarget.id)
    setActionError(null)
    try {
      await api(`/team/invitations/${revokeTarget.id}/revoke`, { method: 'POST' })
      await queryClient.invalidateQueries({ queryKey: ['team-invitations'] })
      await refreshAll()
      toast.push(`Invitation for ${revokeTarget.email} cancelled.`)
      setRevokeTarget(null)
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setBusyId(null)
    }
  }

  const items = list.data?.items ?? []
  const roleLabel = (role: string) => (role === 'MANAGER' ? 'Manager' : 'Technician')

  return (
    <section className="panel">
      <div className="panel-head">
        <div><h2>Invitations</h2><p>Pending, accepted, expired and cancelled team invitations. Links expire after 72 hours and work once.</p></div>
        <button type="button" className="btn btn-primary btn-sm" onClick={onInvite}><MailPlus size={15} /> Invite Team Member</button>
      </div>
      {list.data && !list.data.emailConfigured ? (
        <div className="notice notice-warning">
          <Info size={18} />
          <div><strong>Invitation email is not set up yet</strong><p>Add RESEND_API_KEY and a verified sender in INVITE_FROM_EMAIL on the server. Invitations are not sent until email is configured.</p></div>
        </div>
      ) : null}
      {list.isLoading ? (
        <PageLoader label="Loading invitations…" />
      ) : list.error ? (
        <ErrorState message={errorMessage(list.error)} onRetry={() => void list.refetch()} />
      ) : items.length === 0 ? (
        <p className="muted">No invitations yet. Use Invite Team Member to email a Manager or Technician.</p>
      ) : (
        <div className="table-wrap">
          <table className="data-table compact">
            <thead><tr><th>Recipient</th><th>Role</th><th>Invited</th><th>Expires</th><th>Status</th><th className="th-actions">Actions</th></tr></thead>
            <tbody>
              {items.map((inv) => (
                <tr key={inv.id}>
                  <td><strong>{inv.email}</strong>{inv.fullName ? <span className="muted"> · {inv.fullName}</span> : null}</td>
                  <td><span className="badge badge-role">{roleLabel(inv.role)}</span></td>
                  <td>{formatDateTime(inv.createdAt)}</td>
                  <td>{formatDateTime(inv.expiresAt)}</td>
                  <td><StatusBadge status={inv.status} /></td>
                  <td>
                    <div className="row-actions">
                      {inv.status !== 'Accepted' ? (
                        <button type="button" className="btn btn-ghost btn-sm" onClick={() => { setActionError(null); setResendTarget(inv) }}><RefreshCw size={14} /> Resend</button>
                      ) : null}
                      {inv.status === 'Pending' ? (
                        <button type="button" className="btn btn-ghost btn-sm danger" onClick={() => { setActionError(null); setRevokeTarget(inv) }}><X size={14} /> Cancel</button>
                      ) : null}
                      {inv.status === 'Accepted' ? <span className="muted small">Accepted {inv.acceptedAt ? formatDateTime(inv.acceptedAt) : ''}</span> : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {resendTarget ? (
        <ConfirmDialog
          title={`Resend invitation to ${resendTarget.email}?`}
          message="CrewFlow sends a new 72-hour invitation email. The old link stops working, and the invitation becomes Pending again."
          confirmLabel="Resend invitation"
          tone="primary"
          busy={busyId === resendTarget.id}
          error={actionError}
          onConfirm={confirmResend}
          onClose={() => { if (!busyId) setResendTarget(null) }}
        />
      ) : null}
      {revokeTarget ? (
        <ConfirmDialog
          title={`Cancel invitation for ${revokeTarget.email}?`}
          message="The invitation link stops working right away. You can send a new invitation later."
          confirmLabel="Cancel invitation"
          tone="danger"
          busy={busyId === revokeTarget.id}
          error={actionError}
          onConfirm={confirmRevoke}
          onClose={() => { if (!busyId) setRevokeTarget(null) }}
        />
      ) : null}
    </section>
  )
}

function TeamSection({ data, isOwner, currentUserId }: { data: SettingsData; isOwner: boolean; currentUserId: string }) {
  const refreshAll = useRefreshAll()
  const toast = useToast()
  const [addOpen, setAddOpen] = useState(false)
  const [inviteOpen, setInviteOpen] = useState(false)
  const [resetTarget, setResetTarget] = useState<TeamMember | null>(null)
  const [toggleTarget, setToggleTarget] = useState<TeamMember | null>(null)
  const [toggling, setToggling] = useState(false)
  const [toggleError, setToggleError] = useState<string | null>(null)

  const confirmToggle = async () => {
    if (!toggleTarget) return
    setToggling(true)
    setToggleError(null)
    try {
      await api(`/team/${toggleTarget.id}`, { method: 'PATCH', body: { active: !toggleTarget.active } })
      refreshAll()
      toast.push(`${toggleTarget.name} ${toggleTarget.active ? 'deactivated' : 'reactivated'}.`)
      setToggleTarget(null)
    } catch (err) {
      setToggleError(errorMessage(err))
    } finally {
      setToggling(false)
    }
  }

  return (
    <div className="settings-section">
      {!isOwner ? <ReadOnlyNotice /> : null}
      <section className="panel">
        <div className="panel-head">
          <div><h2>Team members</h2><p>Everyone who can sign in to this workspace. Owners manage managers here; technicians are managed on the Technicians page.</p></div>
          {isOwner ? <div className="row-actions"><button type="button" className="btn btn-primary btn-sm" onClick={() => setInviteOpen(true)}><MailPlus size={15} /> Invite Team Member</button><button type="button" className="btn btn-secondary btn-sm" onClick={() => setAddOpen(true)}><Plus size={15} /> Add manager</button></div> : null}
        </div>
        <div className="table-wrap">
          <table className="data-table compact">
            <thead><tr><th>Member</th><th>Role</th><th>Status</th><th>Last sign-in</th><th className="th-actions">Actions</th></tr></thead>
            <tbody>
              {data.team.map((m) => (
                <tr key={m.id}>
                  <td>
                    <div className="member-cell">
                      <Avatar name={m.name} size="sm" tone={m.role === 'TECHNICIAN' ? 'teal' : 'navy'} />
                      <div><strong>{m.name} {m.id === currentUserId ? <span className="you-tag">You</span> : null} <DemoBadge show={m.isDemo} /></strong><span className="muted">{m.email}</span></div>
                    </div>
                  </td>
                  <td><span className="badge badge-role">{m.role === 'OWNER' ? 'Owner' : m.role === 'MANAGER' ? 'Manager' : 'Technician'}</span></td>
                  <td>{m.role === 'TECHNICIAN' && m.employmentStatus ? <StatusBadge status={m.employmentStatus} /> : <StatusBadge status={m.active ? 'Active' : 'Inactive'} />}</td>
                  <td>{m.lastLoginAt ? formatDateTime(m.lastLoginAt) : <span className="muted">Never</span>}</td>
                  <td>
                    <div className="row-actions">
                      {m.role === 'OWNER' ? <span className="muted small">Account owner</span> : null}
                      {m.role === 'TECHNICIAN' && m.technicianId ? <Link to={`/app/technicians/${m.technicianId}`} className="btn btn-ghost btn-sm">Manage technician</Link> : null}
                      {m.role === 'MANAGER' && m.canManage && isOwner && !m.isDemo ? (
                        <>
                          <button type="button" className="icon-btn" title="Reset password" aria-label={`Reset password for ${m.name}`} onClick={() => setResetTarget(m)}><Lock size={16} /></button>
                          <button type="button" className="icon-btn danger" title={m.active ? 'Deactivate manager' : 'Reactivate manager'} aria-label={`${m.active ? 'Deactivate' : 'Reactivate'} ${m.name}`} onClick={() => { setToggleError(null); setToggleTarget(m) }}><Power size={16} /></button>
                        </>
                      ) : null}
                      {m.role === 'MANAGER' && m.isDemo ? <span className="muted small">Sample account — manage in Sample data</span> : null}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {isOwner ? <InvitationsPanel onInvite={() => setInviteOpen(true)} /> : null}

      <section className="panel">
        <div className="panel-head"><div><h2>Access by role</h2><p>Permissions are checked on the server for every request, not only in the interface.</p></div><ShieldCheck size={19} className="muted" /></div>
        <PermissionsMatrix />
        <p className="field-hint" style={{ marginTop: 12 }}>Managers cannot change the owner account, add owners, or change business ownership. Technicians only see jobs assigned to them and never see customer billing or financial reports.</p>
      </section>

      {addOpen ? <AddManagerModal onClose={() => setAddOpen(false)} /> : null}
      {inviteOpen ? <InviteMemberModal onClose={() => setInviteOpen(false)} /> : null}
      {resetTarget ? <ResetManagerPasswordModal member={resetTarget} onClose={() => setResetTarget(null)} /> : null}
      {toggleTarget ? (
        <ConfirmDialog
          title={toggleTarget.active ? `Deactivate ${toggleTarget.name}?` : `Reactivate ${toggleTarget.name}?`}
          message={toggleTarget.active ? 'They will be signed out everywhere and cannot sign in until you reactivate the account. Their records and history stay in the workspace.' : 'They will be able to sign in again with their existing password.'}
          confirmLabel={toggleTarget.active ? 'Deactivate manager' : 'Reactivate manager'}
          tone={toggleTarget.active ? 'danger' : 'primary'}
          busy={toggling}
          error={toggleError}
          onConfirm={confirmToggle}
          onClose={() => { if (!toggling) setToggleTarget(null) }}
        />
      ) : null}
    </div>
  )
}

/* ---------- job settings ---------- */

function JobSettingsSection({ data, canEdit }: { data: SettingsData; canEdit: boolean }) {
  const refreshAll = useRefreshAll()
  const toast = useToast()
  const s = data.settings!
  const [form, setForm] = useState({
    defaultJobDurationMinutes: String(s.defaultJobDurationMinutes),
    defaultPriority: s.defaultPriority,
    jobPrefix: s.jobPrefix,
    nextJobNumber: String(s.nextJobNumber),
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!canEdit) return
    setError(null)
    const next: Record<string, string> = {}
    const duration = Number(form.defaultJobDurationMinutes)
    const nextNum = Number(form.nextJobNumber)
    if (!Number.isInteger(duration) || duration < 15 || duration > 720) next.defaultJobDurationMinutes = 'Enter a whole number between 15 and 720.'
    if (!/^[A-Za-z0-9]{2,8}$/.test(form.jobPrefix.trim())) next.jobPrefix = 'Use 2–8 letters or numbers.'
    if (!Number.isInteger(nextNum) || nextNum < 1) next.nextJobNumber = 'Enter a whole number of 1 or more.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api('/settings/job', { method: 'PATCH', body: { defaultJobDurationMinutes: duration, defaultPriority: form.defaultPriority, jobPrefix: form.jobPrefix.trim().toUpperCase(), nextJobNumber: nextNum } })
      refreshAll()
      toast.push('Job settings saved.')
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const statusInfo: [string, string][] = [
    ['New', 'Logged but not scheduled or assigned yet.'],
    ['Scheduled', 'Booked for a date, time and technician.'],
    ['In Progress', 'The technician is working on the job.'],
    ['Completed', 'Work is finished. Counted in completed jobs.'],
    ['Cancelled', 'The job will not go ahead. Excluded from schedules and workload.'],
  ]

  return (
    <div className="settings-section">
      {!canEdit ? <ReadOnlyNotice /> : null}
      <form onSubmit={save} className="form-stack" noValidate>
        <section className="panel">
          <div className="panel-head"><div><h2>Job defaults</h2><p>New jobs start with these values, and you can change them on each job.</p></div></div>
          <InlineError message={error} />
          <div className="form-grid-2">
            <Field label="Default job duration (minutes)" error={fields.defaultJobDurationMinutes} hint="Used for conflict checks until a job’s own duration is changed." required>
              <input type="number" min={15} max={720} step={15} value={form.defaultJobDurationMinutes} onChange={(e) => setForm((f) => ({ ...f, defaultJobDurationMinutes: e.target.value }))} disabled={!canEdit} />
            </Field>
            <Field label="Default priority" error={fields.defaultPriority} required>
              <select value={form.defaultPriority} onChange={(e) => setForm((f) => ({ ...f, defaultPriority: e.target.value as typeof form.defaultPriority }))} disabled={!canEdit}>
                {['Low', 'Medium', 'High', 'Urgent'].map((p) => <option key={p} value={p}>{p}</option>)}
              </select>
            </Field>
          </div>
          <div className="form-grid-2">
            <Field label="Job number prefix" error={fields.jobPrefix} hint={`Next job: ${form.jobPrefix.toUpperCase() || 'JOB'}-${String(Number(form.nextJobNumber) || 0).padStart(4, '0')}`} required>
              <input value={form.jobPrefix} onChange={(e) => setForm((f) => ({ ...f, jobPrefix: e.target.value.toUpperCase() }))} disabled={!canEdit} maxLength={8} />
            </Field>
            <Field label="Next job number" error={fields.nextJobNumber} hint="Use a number higher than any existing job number to avoid clashes." required>
              <input type="number" min={1} step={1} value={form.nextJobNumber} onChange={(e) => setForm((f) => ({ ...f, nextJobNumber: e.target.value }))} disabled={!canEdit} />
            </Field>
          </div>
          {canEdit ? <div className="form-actions"><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save job settings'}</button></div> : null}
        </section>
      </form>

      <section className="panel">
        <div className="panel-head"><div><h2>Job statuses</h2><p>These statuses drive the workflow, calendar colours, Kanban board and reports.</p></div></div>
        <div className="status-def-list">
          {statusInfo.map(([status, description]) => (
            <div className="status-def" key={status}><StatusBadge status={status} /><span>{description}</span></div>
          ))}
        </div>
        <p className="field-hint" style={{ marginTop: 12 }}>Statuses are fixed so every workflow stays consistent. Priority levels are Low, Medium, High and Urgent.</p>
      </section>
    </div>
  )
}

/* ---------- invoice settings ---------- */

function InvoiceSettingsSection({ data, canEdit }: { data: SettingsData; canEdit: boolean }) {
  const refreshAll = useRefreshAll()
  const toast = useToast()
  const s = data.settings!
  const [form, setForm] = useState({
    invoicePrefix: s.invoicePrefix,
    estimatePrefix: s.estimatePrefix,
    nextInvoiceNumber: String(s.nextInvoiceNumber),
    nextEstimateNumber: String(s.nextEstimateNumber),
    paymentTermsDays: String(s.paymentTermsDays),
    taxRatePercent: String(s.taxRatePercent),
    taxLabel: s.taxLabel,
    paymentInstructions: s.paymentInstructions ?? '',
    invoiceFooter: s.invoiceFooter ?? '',
  })
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const save = async (event: FormEvent) => {
    event.preventDefault()
    if (!canEdit) return
    setError(null)
    const next: Record<string, string> = {}
    if (!/^[A-Za-z0-9]{2,8}$/.test(form.invoicePrefix.trim())) next.invoicePrefix = 'Use 2–8 letters or numbers.'
    if (!/^[A-Za-z0-9]{2,8}$/.test(form.estimatePrefix.trim())) next.estimatePrefix = 'Use 2–8 letters or numbers.'
    const nextInv = Number(form.nextInvoiceNumber)
    const nextEst = Number(form.nextEstimateNumber)
    const terms = Number(form.paymentTermsDays)
    const tax = Number(form.taxRatePercent)
    if (!Number.isInteger(nextInv) || nextInv < 1) next.nextInvoiceNumber = 'Enter a whole number of 1 or more.'
    if (!Number.isInteger(nextEst) || nextEst < 1) next.nextEstimateNumber = 'Enter a whole number of 1 or more.'
    if (!Number.isInteger(terms) || terms < 0 || terms > 180) next.paymentTermsDays = 'Enter a whole number between 0 and 180.'
    if (!Number.isFinite(tax) || tax < 0 || tax > 100) next.taxRatePercent = 'Enter a rate between 0 and 100.'
    if (!form.taxLabel.trim()) next.taxLabel = 'Enter a tax label.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await api('/settings/invoice', {
        method: 'PATCH',
        body: {
          invoicePrefix: form.invoicePrefix.trim().toUpperCase(),
          estimatePrefix: form.estimatePrefix.trim().toUpperCase(),
          nextInvoiceNumber: nextInv,
          nextEstimateNumber: nextEst,
          paymentTermsDays: terms,
          taxRatePercent: tax,
          taxLabel: form.taxLabel.trim(),
          paymentInstructions: form.paymentInstructions,
          invoiceFooter: form.invoiceFooter,
        },
      })
      refreshAll()
      toast.push('Invoice settings saved.')
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="settings-section">
      {!canEdit ? <ReadOnlyNotice /> : null}
      <form onSubmit={save} className="form-stack" noValidate>
        <section className="panel">
          <div className="panel-head"><div><h2>Invoice numbering</h2><p>Numbers are assigned automatically from the next number when you create a record.</p></div></div>
          <InlineError message={error} />
          <div className="form-grid-2">
            <Field label="Invoice prefix" error={fields.invoicePrefix} hint={`Next invoice: ${form.invoicePrefix.toUpperCase() || 'INV'}-${String(Number(form.nextInvoiceNumber) || 0).padStart(4, '0')}`} required>
              <input value={form.invoicePrefix} onChange={(e) => set('invoicePrefix', e.target.value.toUpperCase())} disabled={!canEdit} maxLength={8} />
            </Field>
            <Field label="Next invoice number" error={fields.nextInvoiceNumber} required>
              <input type="number" min={1} step={1} value={form.nextInvoiceNumber} onChange={(e) => set('nextInvoiceNumber', e.target.value)} disabled={!canEdit} />
            </Field>
          </div>
          <div className="form-grid-2">
            <Field label="Estimate prefix" error={fields.estimatePrefix} hint={`Next estimate: ${form.estimatePrefix.toUpperCase() || 'EST'}-${String(Number(form.nextEstimateNumber) || 0).padStart(4, '0')}`} required>
              <input value={form.estimatePrefix} onChange={(e) => set('estimatePrefix', e.target.value.toUpperCase())} disabled={!canEdit} maxLength={8} />
            </Field>
            <Field label="Next estimate number" error={fields.nextEstimateNumber} required>
              <input type="number" min={1} step={1} value={form.nextEstimateNumber} onChange={(e) => set('nextEstimateNumber', e.target.value)} disabled={!canEdit} />
            </Field>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head"><div><h2>Payment terms and tax</h2><p>Defaults for new invoices, estimates and printed documents.</p></div></div>
          <div className="form-grid-3">
            <Field label="Payment terms (days)" error={fields.paymentTermsDays} hint="Due date = issue date + this many days." required>
              <input type="number" min={0} max={180} step={1} value={form.paymentTermsDays} onChange={(e) => set('paymentTermsDays', e.target.value)} disabled={!canEdit} />
            </Field>
            <Field label="Default tax rate (%)" error={fields.taxRatePercent} required>
              <input type="number" min={0} max={100} step="0.01" value={form.taxRatePercent} onChange={(e) => set('taxRatePercent', e.target.value)} disabled={!canEdit} />
            </Field>
            <Field label="Tax label" error={fields.taxLabel} hint="For example Tax, GST or VAT." required>
              <input value={form.taxLabel} onChange={(e) => set('taxLabel', e.target.value)} disabled={!canEdit} maxLength={20} />
            </Field>
          </div>
          <Field label="Payment instructions" error={fields.paymentInstructions} hint="Printed on invoices and shown on the invoice page. Do not include sensitive passwords.">
            <textarea rows={4} value={form.paymentInstructions} onChange={(e) => set('paymentInstructions', e.target.value)} disabled={!canEdit} placeholder="e.g. Bank transfer to Northside Plumbing, account 000-000, reference your invoice number." />
          </Field>
          <Field label="Invoice footer" error={fields.invoiceFooter} hint="A short closing line at the bottom of printed invoices.">
            <input value={form.invoiceFooter} onChange={(e) => set('invoiceFooter', e.target.value)} disabled={!canEdit} maxLength={500} placeholder="Thank you for your business." />
          </Field>
          {canEdit ? <div className="form-actions"><button type="submit" className="btn btn-primary" disabled={busy}>{busy ? 'Saving…' : 'Save invoice settings'}</button></div> : null}
        </section>
      </form>
    </div>
  )
}

/* ---------- sample data ---------- */

function SampleSection({ data, isOwner }: { data: SettingsData; isOwner: boolean }) {
  const { me, refresh } = useAuth()
  const refreshAll = useRefreshAll()
  const toast = useToast()
  const [busy, setBusy] = useState<'clear' | 'load' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  const doClear = async () => {
    setBusy('clear')
    setError(null)
    try {
      await api('/settings/clear-demo', { method: 'POST' })
      await refresh()
      refreshAll()
      toast.push('Sample data removed. Real records were kept.')
      setConfirmClear(false)
    } catch (err) {
      setError(errorMessage(err))
      setConfirmClear(false)
    } finally {
      setBusy(null)
    }
  }

  const doLoad = async () => {
    setBusy('load')
    setError(null)
    try {
      await api('/settings/load-demo', { method: 'POST' })
      await refresh()
      refreshAll()
      toast.push('Sample data loaded and clearly marked as Demo.')
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  return (
    <div className="settings-section">
      <section className="panel">
        <div className="panel-head"><div><h2>Sample data</h2><p>Try every feature with clearly marked example records.</p></div><DemoBadge show={data.demo.hasDemo} label={data.demo.hasDemo ? 'Sample data on' : 'Off'} /></div>
        <div className="notice notice-info">
          <Info size={18} />
          <div>
            <strong>Sample records are never mixed silently with real records</strong>
            <p>Every sample customer, technician, job, estimate, invoice and payment carries a “Demo” marker in the database and shows a Demo badge in the interface. Sample records are 5 customers, 4 technicians, 12 jobs, 5 estimates, 5 invoices and 3 payments. Dashboard totals include sample rows while sample data is on, so clear it before using the workspace for real work.</p>
          </div>
        </div>
        {error ? <InlineError message={error} /> : null}
        {!isOwner ? (
          <p className="field-hint">Only the business owner can load or remove sample data. {data.demo.hasDemo ? 'Sample data is currently on.' : 'Sample data is currently off.'}</p>
        ) : data.demo.hasDemo ? (
          <div className="form-actions">
            <button type="button" className="btn btn-danger-outline" onClick={() => setConfirmClear(true)} disabled={busy !== null}><Trash2 size={16} /> {busy === 'clear' ? 'Removing…' : 'Clear sample data'}</button>
            <span className="field-hint">Removes every record marked Demo. Real records and your owner account stay.</span>
          </div>
        ) : (
          <div className="form-actions">
            <button type="button" className="btn btn-primary" onClick={doLoad} disabled={busy !== null}><Plus size={16} /> {busy === 'load' ? 'Loading…' : 'Load sample data'}</button>
            <span className="field-hint">Can be loaded only when no real jobs, estimates or invoices exist, so sample numbering cannot clash.</span>
          </div>
        )}
      </section>

      <section className="panel">
        <div className="panel-head"><div><h2>Sample login accounts</h2><p>Use these to try the Manager and Technician views. They exist only while sample data is loaded.</p></div></div>
        {me!.demo.accounts.length === 0 ? (
          <EmptyState title="No sample accounts" text="Load sample data to create one sample manager and four sample technicians (one is inactive)." />
        ) : (
          <>
            <div className="table-wrap">
              <table className="data-table compact">
                <thead><tr><th>Name</th><th>Role</th><th>Email</th><th>Password</th></tr></thead>
                <tbody>
                  {me!.demo.accounts.map((a) => (
                    <tr key={a.email}>
                      <td><strong>{a.name}</strong></td>
                      <td><span className="badge badge-role">{a.role}</span></td>
                      <td><code>{a.email}</code></td>
                      <td><code>{a.password}</code></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="field-hint" style={{ marginTop: 12 }}>These accounts can sign in while sample data is loaded. One further sample technician (Nina Okafor) is inactive, cannot sign in, and is labelled accordingly in the Technicians page. Sample passwords are shown here only to the signed-in workspace team for testing.</p>
          </>
        )}
      </section>

      {confirmClear ? (
        <ConfirmDialog
          title="Clear all sample data?"
          message="All records marked Demo will be permanently removed: sample customers, technicians, jobs, notes, estimates, invoices and payments, plus the sample login accounts. Your real records, owner account and settings stay."
          confirmLabel="Clear sample data"
          busy={busy === 'clear'}
          onConfirm={doClear}
          onClose={() => { if (busy !== 'clear') setConfirmClear(false) }}
        />
      ) : null}
    </div>
  )
}

/* ---------- account ---------- */

function AccountSection() {
  const { me, refresh, logout } = useAuth()
  const refreshAll = useRefreshAll()
  const navigate = useNavigate()
  const toast = useToast()
  const [name, setName] = useState(me!.user.name)
  const [nameField, setNameField] = useState<string | undefined>()
  const [profileError, setProfileError] = useState<string | null>(null)
  const [profileBusy, setProfileBusy] = useState(false)
  const [pw, setPw] = useState({ currentPassword: '', newPassword: '', confirm: '' })
  const [pwFields, setPwFields] = useState<Record<string, string>>({})
  const [pwError, setPwError] = useState<string | null>(null)
  const [pwBusy, setPwBusy] = useState(false)
  const [signingOut, setSigningOut] = useState(false)

  const saveProfile = async (event: FormEvent) => {
    event.preventDefault()
    setProfileError(null)
    setNameField(undefined)
    if (name.trim().length < 2) {
      setNameField('Enter your full name.')
      return
    }
    setProfileBusy(true)
    try {
      await api('/settings/account/profile', { method: 'PATCH', body: { name: name.trim() } })
      await refresh()
      refreshAll()
      toast.push('Profile name updated.')
    } catch (err) {
      if (err instanceof ApiError && err.fields?.name) setNameField(err.fields.name)
      setProfileError(errorMessage(err))
    } finally {
      setProfileBusy(false)
    }
  }

  const savePassword = async (event: FormEvent) => {
    event.preventDefault()
    setPwError(null)
    const next: Record<string, string> = {}
    if (!pw.currentPassword) next.currentPassword = 'Enter your current password.'
    if (pw.newPassword.length < 8) next.newPassword = 'Use at least 8 characters.'
    if (pw.confirm !== pw.newPassword) next.confirm = 'The new passwords do not match.'
    setPwFields(next)
    if (Object.keys(next).length) return
    setPwBusy(true)
    try {
      await api('/settings/account/password', { method: 'POST', body: { currentPassword: pw.currentPassword, newPassword: pw.newPassword } })
      setPw({ currentPassword: '', newPassword: '', confirm: '' })
      toast.push('Password updated. Other sessions have been signed out.')
    } catch (err) {
      if (err instanceof ApiError && err.fields) setPwFields(err.fields)
      setPwError(errorMessage(err))
    } finally {
      setPwBusy(false)
    }
  }

  const signOut = async () => {
    setSigningOut(true)
    try {
      await logout()
      navigate('/login', { replace: true })
    } finally {
      setSigningOut(false)
    }
  }

  return (
    <div className="settings-section">
      <section className="panel">
        <div className="panel-head"><div><h2>Profile</h2><p>Your name as shown on notes, job activity and team lists.</p></div><Avatar name={me!.user.name} size="md" tone={me!.user.role === 'TECHNICIAN' ? 'teal' : 'navy'} /></div>
        <form onSubmit={saveProfile} className="form-stack" noValidate>
          <InlineError message={profileError} />
          <div className="form-grid-2">
            <Field label="Full name" error={nameField} required>
              <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" />
            </Field>
            <Field label="Email (login)" hint="Your email is your sign-in name and cannot be changed here.">
              <input value={me!.user.email} disabled readOnly />
            </Field>
          </div>
          <div className="form-grid-2">
            <div className="field"><span className="field-label">Role</span><div className="readonly-value">{me!.user.role === 'OWNER' ? 'Owner' : me!.user.role === 'MANAGER' ? 'Manager' : 'Technician'}</div></div>
            <div className="field"><span className="field-label">Workspace</span><div className="readonly-value">{me!.business.name}</div></div>
          </div>
          <div className="form-actions"><button type="submit" className="btn btn-primary" disabled={profileBusy}>{profileBusy ? 'Saving…' : 'Save profile'}</button></div>
        </form>
      </section>

      <section className="panel">
        <div className="panel-head"><div><h2>Change password</h2><p>Use at least 8 characters. Changing your password signs out your other devices.</p></div></div>
        <form onSubmit={savePassword} className="form-stack" noValidate>
          <InlineError message={pwError} />
          <Field label="Current password" error={pwFields.currentPassword} required>
            <input type="password" value={pw.currentPassword} onChange={(e) => setPw((p) => ({ ...p, currentPassword: e.target.value }))} autoComplete="current-password" />
          </Field>
          <div className="form-grid-2">
            <Field label="New password" error={pwFields.newPassword} required>
              <input type="password" value={pw.newPassword} onChange={(e) => setPw((p) => ({ ...p, newPassword: e.target.value }))} autoComplete="new-password" />
            </Field>
            <Field label="Confirm new password" error={pwFields.confirm} required>
              <input type="password" value={pw.confirm} onChange={(e) => setPw((p) => ({ ...p, confirm: e.target.value }))} autoComplete="new-password" />
            </Field>
          </div>
          <div className="form-actions"><button type="submit" className="btn btn-primary" disabled={pwBusy}>{pwBusy ? 'Updating…' : 'Update password'}</button></div>
        </form>
      </section>

      <section className="panel">
        <div className="panel-head"><div><h2>Sign out</h2><p>Ends this session on this device. You will need your email and password to sign in again.</p></div></div>
        <button type="button" className="btn btn-danger-outline" onClick={signOut} disabled={signingOut}><LogOut size={16} /> {signingOut ? 'Signing out…' : 'Sign out of CrewFlow'}</button>
      </section>
    </div>
  )
}

/* ---------- page ---------- */

export function SettingsPage() {
  const { me } = useAuth()
  const isOwner = me!.user.role === 'OWNER'
  const isTech = me!.user.role === 'TECHNICIAN'
  const [params, setParams] = useSearchParams()
  const tabParam = params.get('tab') ?? 'business'
  const settings = useQuery({ queryKey: ['settings'], queryFn: () => api<SettingsData>('/settings') })

  if (settings.isLoading) return <PageLoader label="Loading settings…" />
  if (settings.error) return <ErrorState message={errorMessage(settings.error)} onRetry={() => settings.refetch()} />
  if (!settings.data) return null
  const data = settings.data

  if (isTech) {
    return (
      <div>
        <PageHeader eyebrow="Settings" title="Account" subtitle="Update your name, change your password or sign out." />
        <AccountSection />
      </div>
    )
  }

  const tabs = [
    { id: 'business', label: 'Business profile', icon: Building2 },
    ...(isOwner ? [{ id: 'team', label: 'Team & permissions', icon: Users }] : []),
    { id: 'jobs', label: 'Job settings', icon: Briefcase },
    { id: 'invoices', label: 'Invoice settings', icon: ReceiptText },
    { id: 'sample', label: 'Sample data', icon: Info },
    { id: 'account', label: 'Account', icon: User },
  ]
  const activeTab = tabs.some((t) => t.id === tabParam) ? tabParam : 'business'
  const setTab = (id: string) => {
    setParams((prev) => {
      const next = new URLSearchParams(prev)
      next.set('tab', id)
      return next
    }, { replace: true })
  }

  return (
    <div>
      <PageHeader
        eyebrow="Workspace"
        title="Settings"
        subtitle={isOwner ? 'Manage your business profile, team access, job rules, invoice defaults and sample data.' : 'Review workspace settings and manage your own account. Business settings are read-only for managers.'}
      />
      <div className="settings-tabs" role="tablist" aria-label="Settings sections">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={activeTab === t.id} className={`settings-tab ${activeTab === t.id ? 'active' : ''}`} onClick={() => setTab(t.id)}>
            <t.icon size={17} /> {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'business' ? <BusinessSection data={data} canEdit={isOwner} /> : null}
      {activeTab === 'team' && isOwner ? <TeamSection data={data} isOwner={isOwner} currentUserId={me!.user.id} /> : null}
      {activeTab === 'jobs' && data.settings ? <JobSettingsSection key={data.settings.updatedAt} data={data} canEdit={isOwner} /> : null}
      {activeTab === 'invoices' && data.settings ? <InvoiceSettingsSection key={data.settings.updatedAt} data={data} canEdit={isOwner} /> : null}
      {activeTab === 'sample' ? <SampleSection data={data} isOwner={isOwner} /> : null}
      {activeTab === 'account' ? <AccountSection /> : null}
    </div>
  )
}
