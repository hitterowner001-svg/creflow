import { useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { Link, Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertCircle, ArrowLeft, Briefcase, CalendarDays, CheckCircle2, Loader2, ReceiptText, ShieldCheck } from 'lucide-react'

import { BUSINESS_TYPES, COUNTRIES, CURRENCIES } from '../../shared/types'
import { api, ApiError, errorMessage } from '../api'
import { useAuth } from '../auth'
import { Field, InlineError } from '../ui'

const FALLBACK_TIMEZONES = [
  'UTC',
  'America/New_York',
  'America/Chicago',
  'America/Denver',
  'America/Los_Angeles',
  'America/Toronto',
  'Europe/London',
  'Europe/Berlin',
  'Europe/Paris',
  'Asia/Kolkata',
  'Asia/Dubai',
  'Asia/Singapore',
  'Australia/Sydney',
  'Africa/Johannesburg',
  'Africa/Lagos',
  'Pacific/Auckland',
]

function timezoneOptions(): string[] {
  try {
    const intl = Intl as unknown as { supportedValuesOf?: (key: string) => string[] }
    const list = intl.supportedValuesOf?.('timeZone')
    if (list && list.length) return list
  } catch {
    // fall through to the short list
  }
  return FALLBACK_TIMEZONES
}

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <span className="brand-mark-bar" />
      <span className="brand-mark-dot" />
    </span>
  )
}

function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="auth-page">
      <aside className="auth-brand-panel">
        <div className="auth-brand-top">
          <BrandMark />
          <span>CrewFlow</span>
        </div>
        <div className="auth-brand-copy">
          <div className="auth-eyebrow">Field service management</div>
          <h1>Run every job, crew and invoice from one place.</h1>
          <p>Stop juggling WhatsApp, spreadsheets and paper diaries. CrewFlow keeps your office and technicians on the same page.</p>
          <ul className="auth-points">
            <li>
              <span><Briefcase size={18} /></span>
              <div><strong>Jobs and schedules</strong><small>Dispatch, reschedule and catch overlaps before they happen.</small></div>
            </li>
            <li>
              <span><CalendarDays size={18} /></span>
              <div><strong>One shared calendar</strong><small>Office, manager and technician all see the same plan.</small></div>
            </li>
            <li>
              <span><ReceiptText size={18} /></span>
              <div><strong>Estimates to invoices</strong><small>Approve, convert and record payments without retyping.</small></div>
            </li>
            <li>
              <span><ShieldCheck size={18} /></span>
              <div><strong>Your workspace stays yours</strong><small>Every business gets a private, isolated workspace.</small></div>
            </li>
          </ul>
        </div>
        <div className="auth-brand-foot">For plumbing, electrical, AC repair and maintenance teams of 2–20 people.</div>
      </aside>
      <div className="auth-form-side">
        <div className="auth-mobile-brand">
          <BrandMark />
          <span>CrewFlow</span>
        </div>
        <div className="auth-card">{children}</div>
        <div className="auth-copyright">© {new Date().getFullYear()} CrewFlow</div>
      </div>
    </div>
  )
}

export function LoginPage() {
  const { me, login } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})

  if (me) return <Navigate to="/app" replace />
  const from = (location.state as { from?: string } | null)?.from

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const nextFields: Record<string, string> = {}
    if (!email.trim()) nextFields.email = 'Enter your email address.'
    if (!password) nextFields.password = 'Enter your password.'
    setFields(nextFields)
    if (Object.keys(nextFields).length) return
    setBusy(true)
    try {
      await login(email.trim(), password)
      navigate(from && from.startsWith('/app') ? from : '/app', { replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout>
      <div className="auth-head">
        <div className="auth-eyebrow">Welcome back</div>
        <h2>Sign in to your workspace</h2>
        <p>Use the email and password for your CrewFlow account.</p>
      </div>
      <form onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <Field label="Email address" error={fields.email} required>
          <input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" autoFocus />
        </Field>
        <Field label="Password" error={fields.password} required>
          <input type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="Your password" />
        </Field>
        <div className="auth-row-between">
          <span />
          <Link to="/forgot-password" className="text-link">Forgot password?</Link>
        </div>
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? <Loader2 size={17} className="spin" /> : null}
          Sign in
        </button>
      </form>
      <div className="auth-switch">
        New to CrewFlow? <Link to="/signup" className="text-link">Create a business account</Link>
      </div>
    </AuthLayout>
  )
}

export function SignupPage() {
  const { me, signup } = useAuth()
  const navigate = useNavigate()
  const timezones = useMemo(timezoneOptions, [])
  const [form, setForm] = useState({
    businessName: '',
    ownerName: '',
    email: '',
    password: '',
    businessType: 'Plumbing',
    country: 'United States',
    currency: 'USD',
    timezone: 'America/New_York',
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})

  if (me) return <Navigate to="/app" replace />

  const set = (key: keyof typeof form, value: string) => setForm((f) => ({ ...f, [key]: value }))

  const changeCountry = (country: string) => {
    const match = COUNTRIES.find((c) => c.name === country)
    setForm((f) => ({
      ...f,
      country,
      currency: match?.currency ?? f.currency,
      timezone: match?.timezone ?? f.timezone,
    }))
  }

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    const next: Record<string, string> = {}
    if (form.businessName.trim().length < 2) next.businessName = 'Enter your business name.'
    if (form.ownerName.trim().length < 2) next.ownerName = 'Enter your full name.'
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) next.email = 'Enter a valid email address.'
    if (form.password.length < 8) next.password = 'Use at least 8 characters.'
    if (!form.businessType) next.businessType = 'Choose a business type.'
    if (!form.country) next.country = 'Choose a country.'
    if (!form.currency) next.currency = 'Choose a currency.'
    if (!form.timezone) next.timezone = 'Choose a time zone.'
    setFields(next)
    if (Object.keys(next).length) return
    setBusy(true)
    try {
      await signup({ ...form, email: form.email.trim().toLowerCase(), businessName: form.businessName.trim(), ownerName: form.ownerName.trim() })
      navigate('/app', { replace: true })
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout>
      <div className="auth-head">
        <div className="auth-eyebrow">Start free</div>
        <h2>Create your business workspace</h2>
        <p>This creates a private workspace for your company. Sample records are added so you can explore every feature.</p>
      </div>
      <form onSubmit={submit} className="form-stack" noValidate>
        <InlineError message={error} />
        <div className="form-section-title">Business</div>
        <div className="form-grid-2">
          <Field label="Business name" error={fields.businessName} required>
            <input value={form.businessName} onChange={(e) => set('businessName', e.target.value)} placeholder="e.g. Northside Plumbing" autoFocus />
          </Field>
          <Field label="Business type" error={fields.businessType} required>
            <select value={form.businessType} onChange={(e) => set('businessType', e.target.value)}>
              {BUSINESS_TYPES.map((type) => <option key={type} value={type}>{type}</option>)}
            </select>
          </Field>
        </div>
        <div className="form-section-title">Owner account</div>
        <div className="form-grid-2">
          <Field label="Your full name" error={fields.ownerName} required>
            <input value={form.ownerName} onChange={(e) => set('ownerName', e.target.value)} placeholder="e.g. Sam Rivera" autoComplete="name" />
          </Field>
          <Field label="Work email" error={fields.email} required>
            <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} placeholder="you@company.com" autoComplete="email" />
          </Field>
        </div>
        <Field label="Password" error={fields.password} hint="At least 8 characters." required>
          <input type="password" value={form.password} onChange={(e) => set('password', e.target.value)} placeholder="Create a password" autoComplete="new-password" />
        </Field>
        <div className="form-section-title">Region and currency</div>
        <div className="form-grid-2">
          <Field label="Country" error={fields.country} required>
            <select value={form.country} onChange={(e) => changeCountry(e.target.value)}>
              {COUNTRIES.map((c) => <option key={c.name} value={c.name}>{c.name}</option>)}
            </select>
          </Field>
          <Field label="Currency" error={fields.currency} required>
            <select value={form.currency} onChange={(e) => set('currency', e.target.value)}>
              {CURRENCIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Time zone" error={fields.timezone} hint="Used for today’s schedule, invoice due dates and reports." required>
          <select value={form.timezone} onChange={(e) => set('timezone', e.target.value)}>
            {!timezones.includes(form.timezone) ? <option value={form.timezone}>{form.timezone}</option> : null}
            {timezones.map((tz) => <option key={tz} value={tz}>{tz.replace(/_/g, ' ')}</option>)}
          </select>
        </Field>
        <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
          {busy ? <Loader2 size={17} className="spin" /> : null}
          Create workspace
        </button>
      </form>
      <div className="auth-switch">
        Already have an account? <Link to="/login" className="text-link">Sign in</Link>
      </div>
    </AuthLayout>
  )
}

export function ForgotPasswordPage() {
  const { me } = useAuth()
  const [email, setEmail] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldError, setFieldError] = useState<string | undefined>()
  const [result, setResult] = useState<{ message: string; resetUrl?: string } | null>(null)
  const status = useQuery({
    queryKey: ['auth-status'],
    queryFn: () => api<{ emailConfigured: boolean; localResetLink: boolean }>('/auth/status'),
    retry: false,
  })
  if (me) return <Navigate to="/app" replace />

  const emailConfigured = status.data?.emailConfigured ?? false
  const localLink = status.data?.localResetLink ?? false
  const unavailable = status.data ? !emailConfigured && !localLink : false

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    setError(null)
    setFieldError(undefined)
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      setFieldError('Enter a valid email address.')
      return
    }
    setBusy(true)
    try {
      const res = await api<{ message: string; resetUrl?: string }>('/auth/forgot-password', { method: 'POST', body: { email: email.trim() } })
      setResult(res)
      if (res.resetUrl) {
        try {
          const url = new URL(res.resetUrl)
          setResult({ ...res, resetUrl: url.pathname + url.search })
        } catch {
          // keep the raw link
        }
      }
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout>
      <div className="auth-head">
        <div className="auth-eyebrow">Password help</div>
        <h2>Reset your password</h2>
        <p>Enter the email address on your CrewFlow account.</p>
      </div>
      {unavailable ? (
        <div className="notice notice-warning">
          <AlertCircle size={18} />
          <div>
            <strong>Password reset email is not set up yet</strong>
            <p>Ask your business owner to reset your password from Settings → Team &amp; permissions. If you are the owner, sign in and change it from Account.</p>
          </div>
        </div>
      ) : result ? (
        <div className="form-stack">
          <div className="notice notice-success">
            <CheckCircle2 size={18} />
            <div>
              <strong>Request received</strong>
              <p>{result.message}</p>
            </div>
          </div>
          {result.resetUrl ? (
            <div className="notice notice-info">
              <div>
                <strong>Local testing link</strong>
                <p>Email delivery is off on localhost, so the one-time link is shown here. It expires in 30 minutes.</p>
              </div>
            </div>
          ) : null}
          {result.resetUrl ? (
            <Link to={result.resetUrl} className="btn btn-primary btn-block">Open reset link</Link>
          ) : null}
          <Link to="/login" className="btn btn-secondary btn-block">Back to sign in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="form-stack" noValidate>
          <InlineError message={error} />
          <Field label="Email address" error={fieldError} required>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@company.com" autoComplete="email" autoFocus />
          </Field>
          <button type="submit" className="btn btn-primary btn-block" disabled={busy || status.isLoading}>
            {busy ? <Loader2 size={17} className="spin" /> : null}
            {emailConfigured ? 'Send reset link' : 'Create reset link'}
          </button>
          {localLink ? <p className="field-hint">On localhost, the one-time reset link is shown on this screen instead of being emailed.</p> : null}
        </form>
      )}
      <div className="auth-switch">
        <Link to="/login" className="text-link inline-link"><ArrowLeft size={15} /> Back to sign in</Link>
      </div>
    </AuthLayout>
  )
}

export function ResetPasswordPage() {
  const { me } = useAuth()
  const [params] = useSearchParams()
  const token = params.get('token') ?? ''
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fields, setFields] = useState<Record<string, string>>({})
  const [done, setDone] = useState(false)

  if (me && !done) return <Navigate to="/app" replace />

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
      await api('/auth/reset-password', { method: 'POST', body: { token, password } })
      setDone(true)
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFields(err.fields)
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <AuthLayout>
      <div className="auth-head">
        <div className="auth-eyebrow">Account security</div>
        <h2>Choose a new password</h2>
        <p>Your new password will replace the old one right away.</p>
      </div>
      {!token ? (
        <div className="form-stack">
          <div className="notice notice-warning">
            <AlertCircle size={18} />
            <div>
              <strong>This link is missing a reset token</strong>
              <p>Request a new link from the forgot password page.</p>
            </div>
          </div>
          <Link to="/forgot-password" className="btn btn-primary btn-block">Request a new link</Link>
        </div>
      ) : done ? (
        <div className="form-stack">
          <div className="notice notice-success">
            <CheckCircle2 size={18} />
            <div>
              <strong>Password updated</strong>
              <p>You can now sign in with your new password. Other sessions have been signed out.</p>
            </div>
          </div>
          <Link to="/login" className="btn btn-primary btn-block">Sign in</Link>
        </div>
      ) : (
        <form onSubmit={submit} className="form-stack" noValidate>
          <InlineError message={error} />
          <Field label="New password" error={fields.password} hint="At least 8 characters." required>
            <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" autoFocus />
          </Field>
          <Field label="Confirm new password" error={fields.confirm} required>
            <input type="password" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="new-password" />
          </Field>
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            {busy ? <Loader2 size={17} className="spin" /> : null}
            Update password
          </button>
        </form>
      )}
      <div className="auth-switch">
        <Link to="/login" className="text-link inline-link"><ArrowLeft size={15} /> Back to sign in</Link>
      </div>
    </AuthLayout>
  )
}

export function NotFoundPage() {
  return (
    <div className="center-screen">
      <div className="card not-found-card">
        <div className="eyebrow">404</div>
        <h1>Page not found</h1>
        <p>The page you asked for does not exist or has moved.</p>
        <Link to="/" className="btn btn-primary">Go to CrewFlow</Link>
      </div>
    </div>
  )
}
