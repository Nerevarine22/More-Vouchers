import assert from 'node:assert/strict'
import test from 'node:test'
import { settlementScope, rpcReceipts } from '../lib/rpc-receipts.js'
import { provider } from '../lib/provider.js'
import { readFileSync } from 'node:fs'

const c = JSON.parse(readFileSync(new URL('./fixture/channel.json', import.meta.url)))
const call = (id) => ({
  section: 'computeChannel',
  method: 'settle',
  args: [
    { toHex: () => id },
    null,
    null,
    null,
    null,
    null,
    [{ turnIndex: { toNumber: () => 0 }, gN: 124044n }],
  ],
})
const batch = { section: 'utility', method: 'forceBatch', args: [[call('other'), call(c.channelId)]] }
const settled = (channelId) => ({ section: 'computeChannel', method: 'Settled', data: { channelId } })
const completed = { section: 'utility', method: 'ItemCompleted' }
const issuance = { section: 'ledger', method: 'Issued', data: { units: '123' } }
const events = [
  { section: 'ledger', method: 'Issued', data: { units: '456' } },
  settled('other'),
  completed,
  issuance,
  settled(c.channelId),
  completed,
  { section: 'transactionPayment', method: 'TransactionFeePaid' },
]

test('miner batch isolates only the matching call, preserving original issuance index', () => {
  const scope = settlementScope(batch, events, 4, c.channelId)
  assert.deepEqual(scope.events, [issuance, events[4]])
  assert.equal(events.indexOf(scope.events[0]), 3)
  assert.deepEqual(scope.turns, [{ turnIndex: 0, gN: '124044' }])
})

test('failed, crossed, ambiguous and truncated batches cannot attribute a mint', () => {
  const broken = events.with(5, { section: 'utility', method: 'ItemFailed' })
  assert.throws(() => settlementScope(batch, broken, 4, c.channelId))
  assert.throws(() => settlementScope(batch, events, 1, c.channelId))
  assert.throws(() => settlementScope(batch, events.slice(0, 5), 4, c.channelId))
  assert.throws(() => settlementScope(batch, events.with(3, settled('other')), 4, c.channelId))
  assert.throws(() =>
    settlementScope({ ...batch, args: [[call('other'), call('other')]] }, events, 4, c.channelId),
  )
})

test('direct verifier refuses a noncanonical settlement before reading any events', async () => {
  const p = { batch: async () => [c.channelId, c.channelId] }
  const rpc = rpcReceipts(p, { block: c.statusBlockNumber })
  await assert.rejects(rpc.inspect(c), /not canonical/)
  await assert.rejects(rpc.inspect({ ...c, statusBlockNumber: c.statusBlockNumber + 1 }), /block range/)
})

test('temporary index outages respect Retry-After and the same request budget', async () => {
  let calls = 0
  const p = provider(async () =>
    ++calls === 1
      ? new Response(null, { status: 503, headers: { 'Retry-After': '1' } })
      : Response.json({ ok: true }),
  )
  const start = performance.now()
  assert.deepEqual(await p.api('compute-channels'), { ok: true })
  assert.ok(performance.now() - start >= 950)
  assert.equal(p.count(), 2)
  const down = provider(
    async () => new Response(null, { status: 503, headers: { 'Retry-After': '60' } }),
  )
  await assert.rejects(down.api('compute-channels'), /HTTP 503/)
  assert.equal(down.count(), 1)
})
