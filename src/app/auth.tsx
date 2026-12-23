import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'

import type { MeResponse } from '../shared/types'
import { api, ApiError } from './api'

interface AuthValue {
  me: MeResponse | null
  loading: boolean
  error: unknown
  login: (email: string, password: string) => Promise<void>
  signup: (payload: Record<string, unknown>) => Promise<void>
  logout: () => Promise<void>
  refresh: () => Promise<MeResponse | null>
}

const AuthContext = createContext<AuthValue | null>(null)

async function fetchMe(): Promise<MeResponse | null> {
  try {
    return await api<MeResponse>('/auth/me')
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) return null
    throw error
  }
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const queryClient = useQueryClient()
  const meQuery = useQuery({
    queryKey: ['me'],
    queryFn: fetchMe,
    retry: false,
    refetchOnWindowFocus: false,
  })

  const login = useCallback(
    async (email: string, password: string) => {
      await api('/auth/login', { method: 'POST', body: { email, password } })
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' })
      await meQuery.refetch()
    },
    [meQuery, queryClient],
  )

  const signup = useCallback(
    async (payload: Record<string, unknown>) => {
      await api('/auth/signup', { method: 'POST', body: payload })
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' })
      await meQuery.refetch()
    },
    [meQuery, queryClient],
  )

  const logout = useCallback(async () => {
    try {
      await api('/auth/logout', { method: 'POST' })
    } finally {
      queryClient.setQueryData(['me'], null)
      queryClient.removeQueries({ predicate: (q) => q.queryKey[0] !== 'me' })
    }
  }, [queryClient])

  const refresh = useCallback(async () => {
    const result = await meQuery.refetch()
    return result.data ?? null
  }, [meQuery])

  const value = useMemo<AuthValue>(
    () => ({
      me: meQuery.data ?? null,
      loading: meQuery.isPending,
      error: meQuery.error,
      login,
      signup,
      logout,
      refresh,
    }),
    [meQuery.data, meQuery.isPending, meQuery.error, login, signup, logout, refresh],
  )

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth(): AuthValue {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}
