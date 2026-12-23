export interface ScheduleConflict {
  id: string
  jobNumber: string
  title: string
  startTime: string
  endTime: string
}

export class ApiError extends Error {
  status: number
  fields?: Record<string, string>
  code?: string
  conflicts?: ScheduleConflict[]

  constructor(status: number, message: string, data?: { fields?: Record<string, string>; code?: string; conflicts?: ScheduleConflict[] }) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.fields = data?.fields
    this.code = data?.code
    this.conflicts = data?.conflicts
  }
}

interface ApiOptions {
  method?: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE'
  body?: unknown
  form?: FormData
}

export async function api<T>(path: string, options: ApiOptions = {}): Promise<T> {
  const init: RequestInit = {
    method: options.method ?? 'GET',
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  }
  if (options.form) {
    init.body = options.form
  } else if (options.body !== undefined) {
    init.headers = { ...init.headers, 'Content-Type': 'application/json' }
    init.body = JSON.stringify(options.body)
  }
  let response: Response
  try {
    response = await fetch(`/api${path}`, init)
  } catch {
    throw new ApiError(0, 'Cannot reach the server. Check your connection and try again.')
  }
  const raw = await response.text()
  let data: unknown = null
  if (raw) {
    try {
      data = JSON.parse(raw)
    } catch {
      data = null
    }
  }
  if (!response.ok) {
    const d = (data ?? {}) as { error?: string; fields?: Record<string, string>; code?: string; conflicts?: ScheduleConflict[] }
    throw new ApiError(response.status, d.error || `Request failed (${response.status}).`, { fields: d.fields, code: d.code, conflicts: d.conflicts })
  }
  return data as T
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message
  if (error instanceof Error) return error.message
  return 'Something went wrong. Please try again.'
}
