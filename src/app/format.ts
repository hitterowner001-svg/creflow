export function parseDateStr(date: string): Date {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(Date.UTC(y, (m ?? 1) - 1, d ?? 1))
}

export function toDateStr(date: Date): string {
  return date.toISOString().slice(0, 10)
}

export function addDays(date: string, days: number): string {
  const dt = parseDateStr(date)
  dt.setUTCDate(dt.getUTCDate() + days)
  return toDateStr(dt)
}

export function todayInTz(timezone: string, at: Date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(at)
    const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
    return `${get('year')}-${get('month')}-${get('day')}`
  } catch {
    return toDateStr(at)
  }
}

export function hourInTz(timezone: string, at: Date = new Date()): number {
  try {
    const hour = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(at)
    return Number(hour) || 0
  } catch {
    return at.getHours()
  }
}

export function formatDate(date: string, opts: Intl.DateTimeFormatOptions = { month: 'short', day: 'numeric', year: 'numeric' }): string {
  try {
    return new Intl.DateTimeFormat('en-US', { ...opts, timeZone: 'UTC' }).format(parseDateStr(date))
  } catch {
    return date
  }
}

export function formatDateShort(date: string): string {
  return formatDate(date, { month: 'short', day: 'numeric' })
}

export function formatWeekday(date: string, opts: Intl.DateTimeFormatOptions = { weekday: 'short' }): string {
  return formatDate(date, opts)
}

export function formatLongDate(date: string): string {
  return formatDate(date, { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })
}

export function formatTime(time: string): string {
  const [h, m] = time.split(':').map(Number)
  if (!Number.isFinite(h) || !Number.isFinite(m)) return time
  const suffix = h >= 12 ? 'PM' : 'AM'
  const hour = h % 12 === 0 ? 12 : h % 12
  return `${hour}:${String(m).padStart(2, '0')} ${suffix}`
}

export function formatTimeRange(start: string, durationMinutes: number): string {
  const [h, m] = start.split(':').map(Number)
  const total = (h * 60 + m + durationMinutes) % (24 * 60)
  const end = `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
  return `${formatTime(start)} – ${formatTime(end)}`
}

export function formatDuration(minutes: number): string {
  if (minutes < 60) return `${minutes} min`
  const h = Math.floor(minutes / 60)
  const m = minutes % 60
  return m ? `${h} h ${m} min` : `${h} h`
}

export function formatMoney(cents: number, currency: string): string {
  const value = (Number(cents) || 0) / 100
  try {
    return new Intl.NumberFormat('en-US', { style: 'currency', currency: currency || 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value)
  } catch {
    return `${currency || 'USD'} ${value.toFixed(2)}`
  }
}

export function centsToInput(cents: number | undefined | null): string {
  if (cents === undefined || cents === null) return ''
  return (Number(cents) / 100).toFixed(2)
}

export function inputToCents(value: string): number | null {
  const clean = value.replace(/,/g, '').trim()
  if (!clean) return 0
  const n = Number(clean)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

export function formatQuantity(quantity: number): string {
  const rounded = Math.round(quantity * 100) / 100
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

export function formatDateTime(ts: number): string {
  try {
    return new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(ts))
  } catch {
    return ''
  }
}

export function relativeTime(ts: number): string {
  const diff = Date.now() - ts
  if (diff < 60_000) return 'Just now'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} min ago`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} h ago`
  if (diff < 172_800_000) return 'Yesterday'
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} days ago`
  return formatDateTime(ts)
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return '?'
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase()
}

export function slugStatus(status: string): string {
  return status.toLowerCase().replace(/[^a-z0-9]+/g, '-')
}

export function startOfWeek(date: string): string {
  const dt = parseDateStr(date)
  const day = dt.getUTCDay()
  const shift = day === 0 ? 6 : day - 1
  return addDays(date, -shift)
}

export function startOfMonth(date: string): string {
  return `${date.slice(0, 8)}01`
}

export function endOfMonth(date: string): string {
  const [y, m] = date.split('-').map(Number)
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate()
  return `${date.slice(0, 8)}${String(last).padStart(2, '0')}`
}

export function reportPresetRange(preset: string, timezone: string): { from: string; to: string } {
  const today = todayInTz(timezone)
  if (preset === 'this_week') {
    const from = startOfWeek(today)
    return { from, to: addDays(from, 6) }
  }
  if (preset === 'this_month') return { from: startOfMonth(today), to: endOfMonth(today) }
  if (preset === 'last_30') return { from: addDays(today, -29), to: today }
  return { from: today, to: today }
}

export function greetingFor(hour: number): string {
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}
