// Local Resend stand-in for smoke tests. Run alongside the dev server:
//   node scripts/mock-resend.mjs
// Point the dev server at it with RESEND_API_BASE_URL=http://127.0.0.1:8799.
import { createServer } from 'node:http'

const PORT = Number(process.env.MOCK_RESEND_PORT || 8799)
const messages = []
let failAll = false

function json(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify(body))
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || '/', `http://127.0.0.1:${PORT}`)
  if (req.method === 'GET' && url.pathname === '/messages') {
    return json(res, 200, { messages })
  }
  if (req.method === 'DELETE' && url.pathname === '/messages') {
    messages.length = 0
    return json(res, 200, { ok: true })
  }
  if (req.method === 'POST' && url.pathname === '/mode') {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { body = {} }
    failAll = Boolean(body.fail)
    return json(res, 200, { ok: true, fail: failAll })
  }
  if (req.method === 'POST' && url.pathname === '/emails') {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let body = {}
    try { body = JSON.parse(raw || '{}') } catch { body = {} }
    const recipients = Array.isArray(body.to) ? body.to.map(String) : [String(body.to || '')]
    if (failAll || recipients.some((to) => to.toLowerCase().includes('fail'))) {
      return json(res, 500, { message: 'Mock Resend provider failure.' })
    }
    const id = `mock-${Date.now()}-${messages.length + 1}`
    messages.push({
      id,
      from: body.from ?? '',
      to: recipients,
      reply_to: body.reply_to ?? null,
      subject: body.subject ?? '',
      text: body.text ?? '',
      html: body.html ?? '',
    })
    return json(res, 200, { id })
  }
  if (req.method === 'GET' && url.pathname === '/health') {
    return json(res, 200, { ok: true, failAll, count: messages.length })
  }
  return json(res, 404, { error: 'Not found' })
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Mock Resend listening on http://127.0.0.1:${PORT}`)
})
