import type { Env } from './env'

// Transactional email through Resend. The API key stays on the server and is
// never returned to clients or written to logs.

export type EmailResult = { ok: true; id: string | null } | { ok: false; reason: 'not_configured' | 'provider_error'; status?: number }

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

export function invitationSender(env: Env): string | null {
  const value = env.INVITE_FROM_EMAIL?.trim() || env.RESET_FROM_EMAIL?.trim()
  return value || null
}

export function invitationEmailConfigured(env: Env): boolean {
  return Boolean(env.RESEND_API_KEY && invitationSender(env))
}

export interface InvitationEmailInput {
  to: string
  businessName: string
  inviterName: string
  roleLabel: string
  fullName?: string | null
  message?: string | null
  link: string
  expiresAt: number
  replyTo?: string | null
}

export function invitationEmailSubject(businessName: string): string {
  return `You have been invited to join ${businessName} on CrewFlow`
}

export function buildInvitationEmail(input: InvitationEmailInput): { subject: string; text: string; html: string } {
  const subject = invitationEmailSubject(input.businessName)
  const expiryUtc = new Date(input.expiresAt).toUTCString()
  const greeting = input.fullName ? `Hello ${input.fullName},` : 'Hello,'
  const message = input.message?.trim()
  const text = [
    greeting,
    '',
    `${input.inviterName} invited you to join ${input.businessName} on CrewFlow as a ${input.roleLabel}.`,
    message ? `\nPersonal message from ${input.inviterName}:\n${message}\n` : '',
    `Accept the invitation and set your password using this secure link:\n${input.link}`,
    '',
    `This invitation link expires in 72 hours, on ${expiryUtc}. It can be used one time only.`,
    '',
    `If you were not expecting this invitation, you can ignore this email. No password has been created for you yet.`,
    '',
    'CrewFlow',
  ]
    .filter((line) => line !== '')
    .join('\n')

  const safe = {
    greeting: escapeHtml(greeting),
    inviter: escapeHtml(input.inviterName),
    business: escapeHtml(input.businessName),
    role: escapeHtml(input.roleLabel),
    message: message ? escapeHtml(message).replace(/\n/g, '<br />') : '',
    link: escapeHtml(input.link),
    expiry: escapeHtml(expiryUtc),
  }

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${escapeHtml(subject)}</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f1f5f9;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#0f172a;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background-color:#f1f5f9;padding:32px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background-color:#ffffff;border:1px solid #e2e8f0;border-radius:14px;overflow:hidden;">
            <tr>
              <td style="background-color:#0f2a43;padding:22px 28px;color:#ffffff;font-size:18px;font-weight:700;letter-spacing:0.2px;">
                CrewFlow
              </td>
            </tr>
            <tr>
              <td style="padding:28px;">
                <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">${safe.greeting}</p>
                <p style="margin:0 0 14px;font-size:15px;line-height:1.6;">
                  <strong>${safe.inviter}</strong> invited you to join <strong>${safe.business}</strong> on CrewFlow as a
                  <strong>${safe.role}</strong>.
                </p>
                ${
                  safe.message
                    ? `<div style="margin:0 0 16px;padding:14px 16px;background-color:#f8fafc;border-left:3px solid #0f2a43;border-radius:6px;font-size:14px;line-height:1.6;color:#334155;"><strong>Personal message from ${safe.inviter}:</strong><br />${safe.message}</div>`
                    : ''
                }
                <p style="margin:0 0 20px;font-size:15px;line-height:1.6;">
                  To accept the invitation and set your own password, use the secure link below. It expires in 72 hours,
                  on ${safe.expiry}, and it can be used one time only.
                </p>
                <p style="margin:0 0 22px;">
                  <a href="${safe.link}" style="display:inline-block;background-color:#0f2a43;color:#ffffff;text-decoration:none;font-weight:600;font-size:15px;padding:13px 22px;border-radius:9px;">
                    Accept invitation
                  </a>
                </p>
                <p style="margin:0 0 10px;font-size:13px;line-height:1.6;color:#475569;">
                  If the button does not work, copy and paste this link into your browser:
                </p>
                <p style="margin:0 0 20px;font-size:13px;line-height:1.6;word-break:break-all;"><a href="${safe.link}" style="color:#1d4ed8;">${safe.link}</a></p>
                <p style="margin:0;font-size:13px;line-height:1.6;color:#475569;">
                  If you were not expecting this invitation, you can ignore this email. No password has been created for you yet.
                </p>
              </td>
            </tr>
            <tr>
              <td style="padding:16px 28px;border-top:1px solid #e2e8f0;font-size:12px;color:#64748b;">
                CrewFlow sends this message because a business owner invited this email address to their workspace.
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`

  return { subject, text, html }
}

export async function sendInvitationEmail(env: Env, input: InvitationEmailInput): Promise<EmailResult> {
  const apiKey = env.RESEND_API_KEY
  const from = invitationSender(env)
  if (!apiKey || !from) return { ok: false, reason: 'not_configured' }
  const base = (env.RESEND_API_BASE_URL || 'https://api.resend.com').replace(/\/+$/, '')
  const content = buildInvitationEmail(input)
  try {
    const response = await fetch(`${base}/emails`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        from,
        to: [input.to],
        reply_to: input.replyTo || undefined,
        subject: content.subject,
        text: content.text,
        html: content.html,
      }),
    })
    if (!response.ok) {
      // Never log the API key. The status code is enough to diagnose provider failures.
      console.error('Invitation email failed with provider status', response.status)
      return { ok: false, reason: 'provider_error', status: response.status }
    }
    let id: string | null = null
    try {
      const data = (await response.json()) as { id?: unknown }
      if (typeof data?.id === 'string') id = data.id
    } catch {
      // The provider accepted the request; a missing JSON body is not an error.
    }
    return { ok: true, id }
  } catch (error) {
    console.error('Invitation email request failed', error instanceof Error ? error.name : 'unknown')
    return { ok: false, reason: 'provider_error' }
  }
}
