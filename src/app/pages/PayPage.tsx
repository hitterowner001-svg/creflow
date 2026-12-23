import { useEffect, useState } from 'react'
import { useParams, useSearchParams } from 'react-router'
import { Loader2, ShieldCheck } from 'lucide-react'

import { api, errorMessage } from '../api'
import { formatMoney } from '../format'

interface PublicInvoice {
  invoiceNumber: string
  businessName: string
  currency: string
  amountDueCents: number
  invoiceTotalCents: number
  paidAmountCents: number
  status: string
  payable: boolean
  expiresAt: number
  gatewayAvailable: boolean
}

export function PayPage() {
  const { token = '' } = useParams()
  const [params] = useSearchParams()
  const [state, setState] = useState<PublicInvoice | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const load = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await api<PublicInvoice>(`/public/pay/${encodeURIComponent(token)}`)
      setState(res)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    let active = true
    const run = async () => {
      const status = params.get('status')
      const sessionId = params.get('session_id')
      if (status === 'success' && sessionId) {
        try {
          const res = await api<PublicInvoice & { paid: boolean }>(`/public/pay/${encodeURIComponent(token)}/verify`, { method: 'POST', body: { sessionId } })
          if (active) {
            setState(res)
            setNotice(res.paid ? 'Your payment was verified by the payment provider and recorded on this invoice.' : 'The payment provider has not confirmed this payment yet. Refresh in a moment or check with the business.')
            setLoading(false)
          }
          return
        } catch (err) {
          if (active) {
            setError(errorMessage(err))
            setLoading(false)
          }
          return
        }
      }
      if (status === 'cancelled' && active) setNotice('Payment was cancelled. You can try again below.')
      const res = await api<PublicInvoice>(`/public/pay/${encodeURIComponent(token)}`).catch((err) => {
        if (active) {
          setError(errorMessage(err))
          setLoading(false)
        }
        return null
      })
      if (active && res) {
        setState(res)
        setLoading(false)
      }
    }
    void run()
    return () => { active = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token])

  const startPayment = async () => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const res = await api<{ url: string }>(`/public/pay/${encodeURIComponent(token)}/checkout`, { method: 'POST', body: {} })
      window.location.href = res.url
    } catch (err) {
      setError(errorMessage(err))
      setBusy(false)
    }
  }

  return (
    <div className="center-screen" style={{ padding: 24 }}>
      <div className="card" style={{ maxWidth: 520, width: '100%' }}>
        <div className="page-eyebrow">Secure invoice payment</div>
        {loading ? (
          <div className="page-loader"><Loader2 size={24} className="spin" /><span>Loading invoice…</span></div>
        ) : error && !state ? (
          <>
            <h2>Payment link unavailable</h2>
            <p>{error}</p>
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>Try again</button>
          </>
        ) : !state ? null : (
          <>
            <h2>{state.businessName}</h2>
            <p>Invoice <strong>{state.invoiceNumber}</strong></p>
            <div className="payment-summary">
              <div><span>Invoice total</span><strong>{formatMoney(state.invoiceTotalCents, state.currency)}</strong></div>
              <div><span>Paid so far</span><strong>{formatMoney(state.paidAmountCents, state.currency)}</strong></div>
              <div className="payment-due"><span>Amount due</span><strong>{formatMoney(state.amountDueCents, state.currency)}</strong></div>
              <div><span>Payment status</span><strong>{state.status}</strong></div>
            </div>
            {notice ? <div className="notice notice-info"><ShieldCheck size={18} /><div><p>{notice}</p></div></div> : null}
            {error ? <div className="form-error" role="alert"><span>{error}</span></div> : null}
            {state.payable ? (
              state.gatewayAvailable ? (
                <>
                  <p className="field-hint">You will be sent to the payment provider to pay the outstanding amount securely. The invoice updates only after the server verifies the payment.</p>
                  <button type="button" className="btn btn-primary" onClick={startPayment} disabled={busy}>
                    {busy ? <Loader2 size={16} className="spin" /> : null} Pay {formatMoney(state.amountDueCents, state.currency)} online
                  </button>
                </>
              ) : (
                <div className="notice notice-info">
                  <ShieldCheck size={18} />
                  <div>
                    <strong>Online card payment is not set up yet</strong>
                    <p>This business has not connected an online payment provider. Ask the business for another payment method, such as bank transfer or cash.</p>
                  </div>
                </div>
              )
            ) : (
              <div className="notice notice-success"><div><strong>{state.status === 'Paid' ? 'This invoice is paid in full.' : 'This invoice cannot take online payments.'}</strong></div></div>
            )}
            <p className="field-hint" style={{ marginTop: 12 }}>This link expires on {new Date(state.expiresAt).toLocaleString()}.</p>
          </>
        )}
      </div>
    </div>
  )
}
