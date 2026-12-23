import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createBrowserRouter, Navigate, RouterProvider } from 'react-router'

import { AuthProvider } from './auth'
import { AppShell, RequireAuth, RequireOwner, RequireStaff } from './Layout'
import { CalendarPage } from './pages/CalendarPage'
import { CustomerDetailPage } from './pages/CustomerDetailPage'
import { CustomersPage } from './pages/CustomersPage'
import { DashboardPage } from './pages/DashboardPage'
import { EstimateDetailPage } from './pages/EstimateDetailPage'
import { EstimatesPage } from './pages/EstimatesPage'
import { EarningsPage } from './pages/EarningsPage'
import { ExpensesPage } from './pages/ExpensesPage'
import { ForgotPasswordPage, LoginPage, NotFoundPage, ResetPasswordPage, SignupPage } from './pages/AuthPages'
import { InviteAcceptPage } from './pages/InviteAcceptPage'
import { InvoiceDetailPage } from './pages/InvoiceDetailPage'
import { InvoicePrintPage } from './pages/InvoicePrintPage'
import { InvoicesPage } from './pages/InvoicesPage'
import { JobDetailPage } from './pages/JobDetailPage'
import { JobsPage } from './pages/JobsPage'
import { PayPage } from './pages/PayPage'
import { PayoutsPage } from './pages/PayoutsPage'
import { ReportsPage } from './pages/ReportsPage'
import { SettingsPage } from './pages/SettingsPage'
import { TechnicianDetailPage } from './pages/TechnicianDetailPage'
import { TechniciansPage } from './pages/TechniciansPage'
import { ToastProvider } from './ui'

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
    },
  },
})

const router = createBrowserRouter([
  { path: '/', element: <Navigate to="/app" replace /> },
  { path: '/login', element: <LoginPage /> },
  { path: '/signup', element: <SignupPage /> },
  { path: '/forgot-password', element: <ForgotPasswordPage /> },
  { path: '/reset-password', element: <ResetPasswordPage /> },
  { path: '/pay/:token', element: <PayPage /> },
  { path: '/invite', element: <InviteAcceptPage /> },
  {
    path: '/app',
    element: <RequireAuth />,
    children: [
      {
        path: 'invoices/:id/print',
        element: <RequireStaff />,
        children: [{ index: true, element: <InvoicePrintPage /> }],
      },
      {
        element: <AppShell />,
        children: [
          { index: true, element: <DashboardPage /> },
          { path: 'jobs', element: <JobsPage /> },
          { path: 'jobs/:id', element: <JobDetailPage /> },
          { path: 'calendar', element: <CalendarPage /> },
          { path: 'earnings', element: <EarningsPage /> },
          { path: 'settings', element: <SettingsPage /> },
          {
            element: <RequireStaff />,
            children: [
              { path: 'customers', element: <CustomersPage /> },
              { path: 'customers/:id', element: <CustomerDetailPage /> },
              { path: 'technicians', element: <TechniciansPage /> },
              { path: 'technicians/:id', element: <TechnicianDetailPage /> },
              { path: 'estimates', element: <EstimatesPage /> },
              { path: 'estimates/:id', element: <EstimateDetailPage /> },
              { path: 'invoices', element: <InvoicesPage /> },
              { path: 'invoices/:id', element: <InvoiceDetailPage /> },
              { path: 'expenses', element: <ExpensesPage /> },
              {
                element: <RequireOwner />,
                children: [{ path: 'payouts', element: <PayoutsPage /> }],
              },
              { path: 'reports', element: <ReportsPage /> },
            ],
          },
        ],
      },
    ],
  },
  { path: '*', element: <NotFoundPage /> },
])

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <AuthProvider>
          <RouterProvider router={router} />
        </AuthProvider>
      </ToastProvider>
    </QueryClientProvider>
  )
}
