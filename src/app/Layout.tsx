import { useEffect, useRef, useState } from 'react'
import { Link, NavLink, Navigate, Outlet, useLocation, useNavigate } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  BarChart3,
  Bell,
  Briefcase,
  CalendarDays,
  ChevronDown,
  ClipboardList,
  FileText,
  Info,
  LayoutDashboard,
  LogOut,
  Menu,
  ReceiptText,
  Settings,
  User,
  Users,
  Wrench,
  X,
  CircleDollarSign,
} from 'lucide-react'

import type { NotificationItem, Role } from '../shared/types'
import { api, errorMessage } from './api'
import { useAuth } from './auth'
import { formatLongDate, greetingFor, hourInTz, relativeTime, todayInTz } from './format'
import { Avatar, PageLoader, useToast } from './ui'

export function RequireAuth() {
  const { me, loading, error } = useAuth()
  const location = useLocation()
  if (loading) return <PageLoader label="Checking your session…" />
  if (error) {
    return (
      <div className="center-screen">
        <div className="card auth-inline-error">
          <h2>Could not reach CrewFlow</h2>
          <p>{errorMessage(error)}</p>
          <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
            Reload
          </button>
        </div>
      </div>
    )
  }
  if (!me) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />
  return <Outlet />
}

export function RequireStaff() {
  const { me } = useAuth()
  if (!me) return null
  if (me.user.role === 'TECHNICIAN') return <Navigate to="/app" replace />
  return <Outlet />
}

export function RequireOwner() {
  const { me } = useAuth()
  if (!me) return null
  if (me.user.role !== 'OWNER') return <Navigate to="/app" replace />
  return <Outlet />
}

const STAFF_NAV: { to: string; label: string; icon: typeof LayoutDashboard; end?: boolean; roles?: Role[] }[] = [
  { to: '/app', label: 'Dashboard', icon: LayoutDashboard, end: true },
  { to: '/app/jobs', label: 'Jobs', icon: Briefcase },
  { to: '/app/calendar', label: 'Calendar', icon: CalendarDays },
  { to: '/app/customers', label: 'Customers', icon: Users },
  { to: '/app/technicians', label: 'Technicians', icon: Wrench },
  { to: '/app/estimates', label: 'Estimates', icon: FileText },
  { to: '/app/invoices', label: 'Invoices', icon: ReceiptText },
  { to: '/app/expenses', label: 'Expenses', icon: CircleDollarSign },
  { to: '/app/payouts', label: 'Payouts', icon: ReceiptText, roles: ['OWNER'] },
  { to: '/app/reports', label: 'Reports', icon: BarChart3 },
  { to: '/app/settings', label: 'Settings', icon: Settings },
]

const TECH_NAV = [
  { to: '/app', label: 'Today', icon: LayoutDashboard, end: true },
  { to: '/app/jobs', label: 'My jobs', icon: ClipboardList },
  { to: '/app/calendar', label: 'Schedule', icon: CalendarDays },
  { to: '/app/earnings', label: 'Earnings', icon: CircleDollarSign },
  { to: '/app/settings', label: 'Account', icon: User },
]

const ROLE_LABEL: Record<string, string> = { OWNER: 'Owner', MANAGER: 'Manager', TECHNICIAN: 'Technician' }

function BrandMark() {
  return (
    <span className="brand-mark" aria-hidden="true">
      <span className="brand-mark-bar" />
      <span className="brand-mark-dot" />
    </span>
  )
}

function useClickOutside(onOutside: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const handler = (event: MouseEvent) => {
      if (ref.current && !ref.current.contains(event.target as Node)) onOutside()
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [onOutside])
  return ref
}

function TopActions() {
  const { me, logout } = useAuth()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const toast = useToast()
  const [notifOpen, setNotifOpen] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [signingOut, setSigningOut] = useState(false)
  const notifRef = useClickOutside(() => setNotifOpen(false))
  const menuRef = useClickOutside(() => setMenuOpen(false))
  const notifications = useQuery({
    queryKey: ['notifications'],
    queryFn: () => api<{ items: NotificationItem[]; unread: number }>('/notifications?limit=20'),
    refetchInterval: 30_000,
  })
  if (!me) return null

  const openNotification = async (n: NotificationItem) => {
    setNotifOpen(false)
    if (!n.readAt) {
      try {
        await api(`/notifications/${n.id}/read`, { method: 'POST' })
        queryClient.invalidateQueries({ queryKey: ['notifications'] })
      } catch {
        // Navigation is still useful even if marking as read fails.
      }
    }
    if (n.link) navigate(n.link)
  }

  const markAllRead = async () => {
    try {
      await api('/notifications/read-all', { method: 'POST' })
      queryClient.invalidateQueries({ queryKey: ['notifications'] })
    } catch (error) {
      toast.push(errorMessage(error), 'error')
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

  const unread = notifications.data?.unread ?? 0

  return (
    <div className="top-actions">
      <div className="popover-wrap" ref={notifRef}>
        <button
          type="button"
          className="top-icon-btn"
          aria-label={`Notifications${unread ? `, ${unread} unread` : ''}`}
          aria-expanded={notifOpen}
          onClick={() => {
            setNotifOpen((v) => !v)
            setMenuOpen(false)
          }}
        >
          <Bell size={19} />
          {unread > 0 ? <span className="notif-dot">{unread > 9 ? '9+' : unread}</span> : null}
        </button>
        {notifOpen ? (
          <div className="popover notif-popover">
            <div className="popover-head">
              <strong>Notifications</strong>
              {unread > 0 ? (
                <button type="button" className="link-btn" onClick={markAllRead}>
                  Mark all read
                </button>
              ) : null}
            </div>
            <div className="notif-list">
              {notifications.isLoading ? (
                <div className="popover-empty">Loading…</div>
              ) : notifications.error ? (
                <div className="popover-empty">{errorMessage(notifications.error)}</div>
              ) : notifications.data?.items.length ? (
                notifications.data.items.map((n) => (
                  <button key={n.id} type="button" className={`notif-item ${n.readAt ? '' : 'unread'}`} onClick={() => openNotification(n)}>
                    <span className="notif-top">
                      <strong>{n.title}</strong>
                      {!n.readAt ? <span className="unread-dot" aria-label="Unread" /> : null}
                    </span>
                    {n.body ? <span className="notif-body">{n.body}</span> : null}
                    <span className="notif-time">{relativeTime(n.createdAt)}</span>
                  </button>
                ))
              ) : (
                <div className="popover-empty">No notifications yet.</div>
              )}
            </div>
          </div>
        ) : null}
      </div>

      <div className="popover-wrap" ref={menuRef}>
        <button
          type="button"
          className="profile-trigger"
          aria-expanded={menuOpen}
          onClick={() => {
            setMenuOpen((v) => !v)
            setNotifOpen(false)
          }}
        >
          <Avatar name={me.user.name} size="sm" tone={me.user.role === 'TECHNICIAN' ? 'teal' : 'navy'} />
          <span className="profile-trigger-text">
            <strong>{me.user.name}</strong>
            <small>{ROLE_LABEL[me.user.role]}</small>
          </span>
          <ChevronDown size={15} />
        </button>
        {menuOpen ? (
          <div className="popover profile-popover">
            <div className="profile-popover-head">
              <strong>{me.user.name}</strong>
              <span>{me.user.email}</span>
              <span className="badge badge-role">{ROLE_LABEL[me.user.role]}</span>
            </div>
            <Link to="/app/settings?tab=account" className="popover-link" onClick={() => setMenuOpen(false)}>
              <User size={16} /> Account settings
            </Link>
            <button type="button" className="popover-link danger" onClick={signOut} disabled={signingOut}>
              <LogOut size={16} /> {signingOut ? 'Signing out…' : 'Sign out'}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}

function DemoBanner() {
  const { me } = useAuth()
  if (!me?.demo.hasDemo) return null
  const isTech = me.user.role === 'TECHNICIAN'
  return (
    <div className="demo-banner">
      <Info size={16} />
      <span>
        <strong>Sample data is on.</strong> Records marked “Demo” are examples for testing, not real business activity.
      </span>
      {!isTech ? <Link to="/app/settings?tab=sample">Manage sample data</Link> : null}
    </div>
  )
}

function AdminShell() {
  const { me } = useAuth()
  const location = useLocation()
  const [mobileOpen, setMobileOpen] = useState(false)
  if (!me) return null
  const isTech = me.user.role === 'TECHNICIAN'
  if (isTech) return <TechShell />
  const today = todayInTz(me.business.timezone)
  const nav = STAFF_NAV.filter((item) => !item.roles || item.roles.includes(me.user.role))
  const logo = me.business.hasLogo ? `/api/settings/logo?v=${me.business.updatedAt}` : null

  return (
    <div className="shell admin-shell">
      <aside className={`sidebar ${mobileOpen ? 'open' : ''}`}>
        <div className="sidebar-brand">
          <BrandMark />
          <span>CrewFlow</span>
          <button type="button" className="sidebar-close" onClick={() => setMobileOpen(false)} aria-label="Close navigation">
            <X size={18} />
          </button>
        </div>
        <div className="sidebar-biz">
          {logo ? <img src={logo} alt="" className="biz-logo" /> : <span className="biz-initials">{me.business.name.slice(0, 2).toUpperCase()}</span>}
          <div>
            <strong>{me.business.name}</strong>
            <small>{me.business.businessType}</small>
          </div>
        </div>
        <nav className="side-nav" aria-label="Main navigation">
          {nav.map((item) => (
            <NavLink
              key={item.to}
              to={item.to}
              end={item.end}
              onClick={() => setMobileOpen(false)}
              className={({ isActive }) => `side-link ${isActive ? 'active' : ''}`}
            >
              <item.icon size={18} />
              <span>{item.label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="sidebar-foot">
          <div className="sidebar-note">
            <strong>{ROLE_LABEL[me.user.role]} access</strong>
            <span>{me.user.role === 'OWNER' ? 'Full access to all records and settings.' : 'Operations access. Settings are read-only.'}</span>
          </div>
        </div>
      </aside>
      {mobileOpen ? <div className="sidebar-overlay" onClick={() => setMobileOpen(false)} /> : null}
      <div className="shell-main">
        <header className="topbar">
          <div className="topbar-left">
            <button type="button" className="top-icon-btn mobile-menu-btn" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
              <Menu size={20} />
            </button>
            <div className="topbar-biz">
              <span>{me.business.name}</span>
              <small>{greetingFor(hourInTz(me.business.timezone))}, {me.user.name.split(' ')[0]}</small>
            </div>
          </div>
          <div className="topbar-right">
            <span className="topbar-date">
              <CalendarDays size={15} />
              {formatLongDate(today)}
            </span>
            <TopActions />
          </div>
        </header>
        <DemoBanner />
        <main className="content" key={location.pathname}>
          <Outlet />
        </main>
      </div>
    </div>
  )
}

function TechShell() {
  const { me } = useAuth()
  const location = useLocation()
  if (!me) return null
  const today = todayInTz(me.business.timezone)
  const logo = me.business.hasLogo ? `/api/settings/logo?v=${me.business.updatedAt}` : null
  return (
    <div className="shell tech-shell">
      <header className="tech-top">
        <div className="tech-top-inner">
          <Link to="/app" className="tech-brand">
            <BrandMark />
            <span>CrewFlow</span>
          </Link>
          <nav className="tech-nav" aria-label="Main navigation">
            {TECH_NAV.map((item) => (
              <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `tech-nav-link ${isActive ? 'active' : ''}`}>
                <item.icon size={17} />
                <span>{item.label}</span>
              </NavLink>
            ))}
          </nav>
          <div className="tech-top-right">
            <div className="tech-biz">
              {logo ? <img src={logo} alt="" className="biz-logo" /> : null}
              <div>
                <strong>{me.business.name}</strong>
                <small>{formatLongDate(today)}</small>
              </div>
            </div>
            <TopActions />
          </div>
        </div>
      </header>
      <DemoBanner />
      <main className="content tech-content" key={location.pathname}>
        <Outlet />
      </main>
      <nav className="tech-bottom-nav" aria-label="Mobile navigation">
        {TECH_NAV.map((item) => (
          <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => `tech-bottom-link ${isActive ? 'active' : ''}`}>
            <item.icon size={20} />
            <span>{item.label}</span>
          </NavLink>
        ))}
      </nav>
    </div>
  )
}

export function AppShell() {
  return <AdminShell />
}
