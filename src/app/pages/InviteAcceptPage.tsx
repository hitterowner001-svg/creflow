import { useEffect, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { AlertCircle, CheckCircle2, Loader2, ShieldCheck } from 'lucide-react'

import type { Role } from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { useAuth } from '../auth'
import { Field, InlineError } from '../ui'

interface InvitationInfo {
  businessName: string
  role: Exclude<Role, 'OWNER'>
  roleLabel: string
  email: string
  fullName: string | null
  inviterName: string | null
  message: string | null
  expiresAt: number
  existingAccount: boolean
}

interface AcceptResponse {
  ok: boolean
  role: Exclude<Role, 'OWNER'>
  redirect: string
}

export function InviteAcceptPage() {
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const navigate = useNavigate()
  const { refresh } = useAuth()
  const [info, setInfo] = useState<InvitationInfo | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let active = true
    const load = async () => {
      if (!token) {
        setLoadError('This invitation link is missing its token.')
        setLoading(false)
        return
      }
      setLoading(true)
      setLoadError(null)
      try {
        const res = await api<InvitationInfo>(`/public/invitations/${encodeURIComponent(token)}`)
        if (!active) return
        setInfo(res)
        setName(res.fullName ?? '')
      } catch (err) {
        if (active) setLoadError(errorMessage(err))
      } finally {
        if (active) setLoading(false)
      }
    }
    void load()
    return () => { active = false }
  }, [token])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    if (!info) return
    setError(null)
    const next: Record<string, string> = {}
    if (!info.existingAccount) {
      if (password.length < 8) next.password = 'Use at least 8 characters.'
      if (password.length > 128) next.password = 'Use 128 characters or fewer.'
      if (confirm !== password) next.confirm = 'The passwords do not match.'
    } else if (!password) {
      next.password = 'Enter your existing account password.'
    }
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      const res = await api<AcceptResponse>(`/public/invitations/${encodeURIComponent(token)}/accept`, {
        method: 'POST',
        body: { email: info.email, fullName: info.existingAccount ? undefined : name.trim(), password },
      })
      await refresh()
      navigate(res.redirect || '/app', { replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="center-screen" style={{ padding: 24 }}>
      <div className="card" style={{ maxWidth: 520, width: '100%' }}>
        <div className="page-eyebrow">Team invitation</div>
        {loading ? (
          <div className="page-loader"><Loader2 size={24} className="spin" /><span>Checking invitation…</span></div>
        ) : loadError ? (
          <>
            <h2>Invitation unavailable</h2>
            <div className="notice notice-warning">
              <AlertCircle size={18} />
              <div><p>{loadError}</p></div>
            </div>
            <p className="field-hint">Ask the business owner to send a new invitation, or sign in if you already accepted it.</p>
            <Link to="/login" className="btn btn-primary">Go to sign in</Link>
          </>
        ) : !info ? null : (
          <>
            <h2>Join {info.businessName}</h2>
            <p>
              {info.inviterName ? <><strong>{info.inviterName}</strong> invited you</> : 'You were invited'} to join as a{' '}
              <strong>{info.roleLabel}</strong>. Your role is set by the business owner and cannot be changed here.
            </p>
            {info.message ? (
              <div className="notice notice-info">
                <div><strong>Personal message</strong><p>{info.message}</p></div>
              </div>
            ) : null}
            <div className="form-stack">
              <Field label="Invited email address">
                <input type="email" value={info.email} readOnly disabled autoComplete="email" />
              </Field>
              {info.existingAccount ? (
                <div className="notice notice-info">
                  <ShieldCheck size={18} />
                  <div>
                    <strong>You already have a CrewFlow account for this email</strong>
                    <p>Enter your existing account password to accept the invitation. CrewFlow does not create a duplicate account.</p>
                  </div>
                </div>
              ) : null}
              <form onSubmit={submit} className="form-stack" noValidate>
                <InlineError message={error} />
                {!info.existingAccount ? (
                  <>
                    <Field label="Your full name" error={fields.fullName} hint="Optional. We use the name from the invitation or your email if it is blank.">
                      <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" placeholder="Your name" />
                    </Field>
                    <Field label="Create your password" error={fields.password} hint="At least 8 characters. You set your own password; no temporary password is shared." required>
                      <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus />
                    </Field>
                    <Field label="Confirm password" error={fields.confirm} required>
                      <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
                    </Field>
                  </>
                ) : (
                  <Field label="Existing account password" error={fields.password} required>
                    <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" autoFocus />
                  </Field>
                )}
                <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
                  {busy ? <Loader2 size={17} className="spin" /> : <CheckCircle2 size={17} />}
                  {busy ? 'Accepting invitation…' : 'Accept invitation'}
                </button>
              </form>
              <p className="field-hint">This invitation link expires on {new Date(info.expiresAt).toLocaleString()} and works one time only.</p>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
