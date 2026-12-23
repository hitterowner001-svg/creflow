// Types and constants shared by the Worker and the React app.

export type Role = 'OWNER' | 'MANAGER' | 'TECHNICIAN'
export type JobStatus = 'New' | 'Scheduled' | 'In Progress' | 'Completed' | 'Cancelled'
export type JobPriority = 'Low' | 'Medium' | 'High' | 'Urgent'
export type EstimateStatus = 'Draft' | 'Sent' | 'Approved' | 'Declined' | 'Expired'
export type InvoiceStatus = 'Draft' | 'Sent' | 'Partially Paid' | 'Paid' | 'Overdue' | 'Cancelled'
export type EmploymentStatus = 'Active' | 'Inactive'

export const ROLES: Role[] = ['OWNER', 'MANAGER', 'TECHNICIAN']
export const JOB_STATUSES: JobStatus[] = ['New', 'Scheduled', 'In Progress', 'Completed', 'Cancelled']
export const JOB_PRIORITIES: JobPriority[] = ['Low', 'Medium', 'High', 'Urgent']
export const ESTIMATE_STATUSES: EstimateStatus[] = ['Draft', 'Sent', 'Approved', 'Declined', 'Expired']
export const INVOICE_STATUSES: InvoiceStatus[] = ['Draft', 'Sent', 'Partially Paid', 'Paid', 'Overdue', 'Cancelled']
export const PAYMENT_METHODS = ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Check', 'Other'] as const
export const PAYOUT_METHODS = ['Cash', 'UPI', 'Bank Transfer'] as const
export const ONLINE_PAYMENT_METHOD = 'Online'
export const EXPENSE_CATEGORIES = ['Materials', 'Fuel', 'Tools', 'Transport', 'Office', 'Other'] as const
export type ExpenseCategory = (typeof EXPENSE_CATEGORIES)[number]
export type EarningMethod = 'FIXED' | 'PERCENT' | 'CUSTOM'
export const EARNING_METHODS: EarningMethod[] = ['FIXED', 'PERCENT', 'CUSTOM']
export const INVITABLE_ROLES = ['MANAGER', 'TECHNICIAN'] as const
export type InvitableRole = (typeof INVITABLE_ROLES)[number]
export const INVITATION_EXPIRY_HOURS = 72
export type InvitationStatus = 'Pending' | 'Accepted' | 'Expired' | 'Revoked'
export interface TeamInvitation {
  id: string
  email: string
  fullName: string | null
  role: InvitableRole
  status: InvitationStatus
  message: string | null
  createdAt: number
  expiresAt: number
  acceptedAt: number | null
  resentCount: number
  lastSentAt: number | null
  inviterName: string | null
}
export const BUSINESS_TYPES = ['Plumbing', 'Electrical', 'AC Repair / HVAC', 'General Maintenance', 'Other']
export const ACTIVE_JOB_STATUSES: JobStatus[] = ['New', 'Scheduled', 'In Progress']

export const COUNTRIES: { name: string; currency: string; timezone: string }[] = [
  { name: 'United States', currency: 'USD', timezone: 'America/New_York' },
  { name: 'United Kingdom', currency: 'GBP', timezone: 'Europe/London' },
  { name: 'Canada', currency: 'CAD', timezone: 'America/Toronto' },
  { name: 'Australia', currency: 'AUD', timezone: 'Australia/Sydney' },
  { name: 'India', currency: 'INR', timezone: 'Asia/Kolkata' },
  { name: 'United Arab Emirates', currency: 'AED', timezone: 'Asia/Dubai' },
  { name: 'South Africa', currency: 'ZAR', timezone: 'Africa/Johannesburg' },
  { name: 'Nigeria', currency: 'NGN', timezone: 'Africa/Lagos' },
  { name: 'Kenya', currency: 'KES', timezone: 'Africa/Nairobi' },
  { name: 'Singapore', currency: 'SGD', timezone: 'Asia/Singapore' },
  { name: 'Germany', currency: 'EUR', timezone: 'Europe/Berlin' },
  { name: 'France', currency: 'EUR', timezone: 'Europe/Paris' },
  { name: 'Netherlands', currency: 'EUR', timezone: 'Europe/Amsterdam' },
  { name: 'Ireland', currency: 'EUR', timezone: 'Europe/Dublin' },
  { name: 'New Zealand', currency: 'NZD', timezone: 'Pacific/Auckland' },
  { name: 'Philippines', currency: 'PHP', timezone: 'Asia/Manila' },
]
export const CURRENCIES = ['USD', 'EUR', 'GBP', 'CAD', 'AUD', 'INR', 'AED', 'ZAR', 'NGN', 'KES', 'SGD', 'NZD', 'PHP']

export interface Business {
  id: string
  name: string
  businessType: string
  country: string
  currency: string
  timezone: string
  email: string | null
  phone: string | null
  address: string | null
  website: string | null
  hasLogo: boolean
  createdAt: number
  updatedAt: number
}

export interface SessionUser {
  id: string
  businessId: string
  name: string
  email: string
  role: Role
  technicianId: string | null
}

export interface BusinessSettings {
  defaultJobDurationMinutes: number
  defaultPriority: JobPriority
  jobPrefix: string
  estimatePrefix: string
  invoicePrefix: string
  nextJobNumber: number
  nextEstimateNumber: number
  nextInvoiceNumber: number
  paymentTermsDays: number
  taxRatePercent: number
  taxLabel: string
  paymentInstructions: string | null
  invoiceFooter: string | null
  updatedAt: number
}

export interface MeResponse {
  user: SessionUser
  business: Business
  settings: BusinessSettings | null
  today: string
  demo: { hasDemo: boolean; accounts: { name: string; email: string; role: string; password: string }[] }
  capabilities: { files: boolean; email: boolean; auth: 'password'; payments?: boolean }
}

export interface Customer {
  id: string
  firstName: string
  lastName: string
  companyName: string | null
  phone: string | null
  email: string | null
  billingAddress: string | null
  serviceAddress: string | null
  notes: string | null
  isDemo: boolean
  createdAt: number
  updatedAt: number
  jobCount?: number
  totalInvoicedCents?: number
  outstandingCents?: number
}

export interface Technician {
  id: string
  userId: string | null
  fullName: string
  email: string
  phone: string | null
  skills: string[]
  availability: string | null
  employmentStatus: EmploymentStatus
  isDemo: boolean
  earningMethod?: EarningMethod
  earningFixedCents?: number
  earningPercent?: number
  earningCustomCents?: number
  createdAt: number
  activeJobs?: number
  completedJobs?: number
  upcomingJobs?: number
  totalJobs?: number
}

export interface Job {
  id: string
  jobNumber: string
  title: string
  customerId: string
  customerName: string
  customerPhone: string | null
  customerEmail: string | null
  serviceAddress: string
  description: string | null
  technicianId: string | null
  technicianName: string | null
  scheduledDate: string
  startTime: string
  estimatedDurationMinutes: number
  priority: JobPriority
  status: JobStatus
  internalNotes: string | null
  isDemo: boolean
  serviceChargeCents?: number
  labourChargeCents?: number
  partsCostCents?: number
  additionalChargeCents?: number
  discountCents?: number
  taxRatePercent?: number
  taxCents?: number
  totalPriceCents?: number
  costItems?: LineItem[]
  createdAt: number
  updatedAt: number
  completedAt: number | null
}

export interface JobNote {
  id: string
  jobId: string
  authorId: string
  authorName: string
  note: string
  createdAt: number
}

export interface JobAttachment {
  id: string
  jobId: string
  fileName: string
  contentType: string
  size: number
  uploadedBy: string | null
  uploaderName: string | null
  createdAt: number
}

export interface LineItem {
  id?: string
  description: string
  quantity: number
  unitPriceCents: number
  category?: string
}

export interface Estimate {
  id: string
  estimateNumber: string
  customerId: string
  customerName: string
  jobId: string | null
  jobTitle: string | null
  status: EstimateStatus
  issueDate: string
  expirationDate: string
  taxRatePercent: number
  discountCents: number
  serviceCents: number
  labourCents: number
  partsCents: number
  additionalCents: number
  notes: string | null
  subtotalCents: number
  taxCents: number
  totalCents: number
  convertedInvoiceId: string | null
  isDemo: boolean
  createdAt: number
  updatedAt: number
  items?: LineItem[]
}

export interface Invoice {
  id: string
  invoiceNumber: string
  customerId: string
  customerName: string
  jobId: string | null
  jobTitle: string | null
  status: InvoiceStatus
  issueDate: string
  dueDate: string
  taxRatePercent: number
  discountCents: number
  notes: string | null
  subtotalCents: number
  taxCents: number
  totalCents: number
  paidAmountCents: number
  outstandingCents: number
  isDemo: boolean
  createdAt: number
  updatedAt: number
  items?: LineItem[]
  payments?: Payment[]
}

export interface Payment {
  id: string
  invoiceId: string
  amountCents: number
  method: string
  reference: string | null
  paidAt: string
  note: string | null
  recordedByName: string | null
  isDemo: boolean
  createdAt: number
}

export interface Expense {
  id: string
  title: string
  category: ExpenseCategory
  amountCents: number
  expenseDate: string
  paymentMethod: string
  description: string | null
  hasReceipt: boolean
  receiptName: string | null
  recordedByName: string | null
  isDemo: boolean
  createdAt: number
  updatedAt: number
}

export interface TechnicianEarning {
  id: string
  technicianId: string
  technicianName?: string
  jobId: string | null
  jobNumber: string | null
  jobTitle: string | null
  invoiceId: string | null
  invoiceNumber: string | null
  method: EarningMethod
  grossEarningCents: number
  adjustmentCents: number
  finalEarningCents: number
  paidAmountCents: number
  pendingCents: number
  status: 'Pending' | 'Partially Paid' | 'Paid'
  earningDate: string
  createdAt: number
  payouts?: { id: string; payoutId: string; amountCents: number; payoutDate: string; method: string; reference: string | null }[]
}

export interface CalendarJob {
  id: string
  jobNumber: string
  title: string
  customerId: string
  customerName: string
  technicianId: string | null
  technicianName: string | null
  scheduledDate: string
  startTime: string
  estimatedDurationMinutes: number
  priority: JobPriority
  status: JobStatus
  isDemo: boolean
}

export interface NotificationItem {
  id: string
  type: string
  title: string
  body: string | null
  link: string | null
  readAt: number | null
  createdAt: number
}

export interface ActivityItem {
  id: string
  action: string
  entityType: string
  entityId: string | null
  summary: string
  userName: string | null
  createdAt: number
}
