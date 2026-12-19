import { scan } from '../lib/scan.js'
import { validate } from '../lib/provider.js'
export const config = { maxDuration: 55 }
export default async function handler(req, res) {
  function send(status, data) {
    res.writeHead(status, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    })
    res.end(JSON.stringify(data, (_, v) => (typeof v === 'bigint' ? String(v) : v)))
  }
  if (req.method !== 'POST') return send(405, { error: 'Use POST' })
  if (req.headers['content-type']?.split(';')[0] !== 'application/json')
    return send(415, { error: 'Expected JSON' })
  let input
  try {
    if (req.body) input = req.body
    else {
      let str = ''
      for await (const part of req) {
        str += part
        if (str.length > 5000) throw Error()
      }
      input = JSON.parse(str)
    }
    if (JSON.stringify(input).length > 5000) throw Error()
    validate(input)
  } catch {
    return send(400, { error: 'Enter a valid FLOP Testnet SS58 address or restart the check.' })
  }
  const stream = req.headers.accept === 'application/x-ndjson'
  function emit(event) {
    if (!res.destroyed)
      res.write(JSON.stringify(event, (_, v) => (typeof v === 'bigint' ? String(v) : v)) + '\n')
  }
  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store, no-transform',
      'X-Content-Type-Options': 'nosniff',
      'X-Accel-Buffering': 'no',
    })
  }
  const controller = new AbortController()
  res.once?.('close', () => controller.abort())
  try {
    const result = await scan(input, fetch, stream ? emit : undefined, controller.signal)
    if (controller.signal.aborted) return
    if (!stream) return send(200, result)
    emit({ result })
    res.end()
  } catch (e) {
    if (controller.signal.aborted) return
    const error = {
      partial: true,
      error: 'Partial scan · loaded receipts only. ' + e.message + '. No verified block coverage.',
    }
    if (!stream) return send(503, error)
    emit(error)
    res.end()
  }
}
