import assert from 'node:assert/strict'
import test from 'node:test'
import handler from '../api/scan.js'
import { GENESIS } from '../lib/chain.js'
import { readFileSync } from 'node:fs'

const { agent: address } = JSON.parse(readFileSync(new URL('./fixture/channel.json', import.meta.url)))
const hash = '0x' + '1'.repeat(64)

function invoke(accept) {
  const parts = []
  return handler(
    { method: 'POST', body: { address }, headers: { accept, 'content-type': 'application/json' } },
    {
      writeHead(status, headers) {
        this.status = status
        this.headers = headers
      },
      write(chunk) {
        parts.push(chunk)
      },
      end(chunk) {
        if (chunk) parts.push(chunk)
      },
    },
  ).then(() => parts.map((chunk) => JSON.parse(chunk)))
}

test('progress includes unresolved checks without counting them as verified and preserves JSON output', async (t) => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    if (options.body) {
      const result = {
        chain_getBlockHash: GENESIS,
        chain_getFinalizedHead: hash,
        chain_getHeader: { number: 1600000 },
        state_getStorage: '0x0000000000000000',
      }
      return Response.json(
        JSON.parse(options.body).map(({ id, method }) => ({ id, result: result[method] })),
      )
    }
    if (url.includes('compute-channels?'))
      return Response.json({ data: [], pagination: { offset: 0, hasMore: false, total: 0 } })
    if (url.includes('accounts/'))
      return Response.json([
        {
          hash,
          sender: address,
          section: 'computeChannel',
          method: 'openChannelWithProfiledOffer',
          success: false,
        },
      ])
    return new Response(null, { status: 404 })
  })
  const events = await invoke('application/x-ndjson')
  const { result } = events.pop()
  assert.deepEqual(
    events.map((e) => e.stage),
    ['network', 'history', 'escrow', 'receipts', 'receipts'],
  )
  assert.deepEqual(events.at(-1), { stage: 'receipts', done: 1, total: 1, verified: 0 })
  assert.equal(result.partial, true)
  assert.equal(result.rows[0].kind, 'missing')
  assert.deepEqual(await invoke('application/json'), [result])
})

test('unverified network terminates the stream with a partial error and no result', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => Response.json([]))
  const events = await invoke('application/x-ndjson')
  assert.equal(events.length, 2)
  assert.equal(events[0].stage, 'network')
  assert.equal(events[1].partial, true)
  assert.match(events[1].error, /Partial scan/)
  assert.equal(events[1].result, undefined)
})
