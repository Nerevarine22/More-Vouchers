import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { validAddress, keys, receipt, channel, failed, raw, unique } from '../lib/chain.js'
import { report, mergeRetry } from '../public/report.js'
import { scan } from '../lib/scan.js'
import { page, LIMIT, validate } from '../lib/provider.js'
const load = (name) => JSON.parse(readFileSync(new URL('./fixture/' + name + '.json', import.meta.url)))
const c = load('channel'),
  wallet = c.agent
const refs = load('ev').data.filter((e) =>
  ['computeChannel.ChannelOpened', 'computeChannel.Settled'].includes(e.event),
)
const [openRef, closeRef] = refs
const [rate, profile] = keys(c.channelId)
const storage = [
  {
    blockHash: openRef.blockHash,
    block: openRef.blockHash,
    changes: [
      [rate, '0x00c817a8040000000000000000000000'],
      [profile, '0x01'],
    ],
  },
]
const state = { spec: 1014057, openSpec: 1014057, storage }
function settle(op = load('op'), cl = load('cl'), opts = {}) {
  const receipts = new Map([
    [op.hash, receipt(op, openRef)],
    [cl.hash, receipt(cl, closeRef)],
  ])
  return channel(c, refs, receipts, { ...state, ...opts })
}
function summarize(rows) {
  return report([{ rows, errors: [], attempts: [], channelCount: rows.length, transactionCount: 0 }])
}
test('finalized FLOPScan fixture joins actual fees, paid escrow, miner and Agent ledger only', () => {
  const row = settle()
  assert.equal(row.miner, 425000000000000000n)
  assert.equal(row.escrow, 500000000000000000n)
  assert.equal(row.work, 124044n)
  assert.equal(row.fees, 1160246874095064391n)
  assert.equal(row.closeFee, 0n)
  assert.equal(row.vouchers, 2480880000000001n)
  assert.deepEqual(row.issuance, { tx: closeRef.extrinsicHash, extrinsicIndex: 194, eventIndex: 6 })
  assert.equal(row.tariff, 124044n * 20000000000n + 1n)
  assert.equal(row.premium, row.escrow - row.tariff)
  assert.equal(summarize([row]).ratio, 1494283795204994n)
})
test('a different ledger mint reaches the UI even when the tariff and asset mirror disagree', () => {
  const cl = load('cl')
  cl.events[6].data.units = '123'
  const r = settle(load('op'), cl)
  assert.equal(r.tariff, 2480880000000001n)
  const m = summarize([r])
  assert.equal(m.vouchers, 123n)
  assert.equal(m.premiums.after.vouchers, 123n)
  assert.equal(m.premiums.after.noExtra, null)
  cl.events[6].data.beneficiary = c.miner
  const missing = settle(load('op'), cl)
  assert.equal(missing.vouchers, undefined)
  assert.equal(summarize([missing]).premiums.after.vouchers, null)
})
test('duplicate fee event, duplicated reference and tip are counted once', () => {
  const op = load('op')
  op.events[8].data.tip = '999'
  op.events.push(structuredClone(op.events[8]))
  assert.equal(settle(op).fees, 1160246874095064391n)
  const cl = load('cl')
  cl.events.push(structuredClone(cl.events[6]))
  assert.equal(settle(op, cl).vouchers, 2480880000000001n)
  assert.equal(unique([...refs, ...refs], (e) => e.blockHash + '-' + e.eventIndex).length, 2)
})
test('sponsor-paid fee excluded, third-party funded channel segregated', () => {
  const op = load('op')
  op.events[8].data.who = c.miner
  assert.equal(settle(op).fees, 0n)
  op.events[1].data.from = c.miner
  const row = settle(op)
  assert.equal(row.kind, 'external')
  assert.equal(summarize([row]).paid, null)
})
test('paid failed opening with no channel ID, unrelated call rejected', () => {
  const tx = load('op')
  tx.success = false
  tx.events = tx.events.slice(8).map((e, i) => ({ ...e, id: tx.blockHash + '-112-' + i }))
  tx.events[1].method = 'ExtrinsicFailed'
  const row = failed(tx, wallet, state.spec)
  assert.equal(row.kind, 'failed')
  assert.equal(row.fees, 1160246874095064391n)
  assert.equal(summarize([row, settle()]).spent, 2820493748190128782n)
  assert.throws(() => failed({ ...tx, section: 'balances' }, wallet, state.spec))
})
test('pending locks excluded from spend, paid fee visible', () => {
  const op = load('op')
  const row = channel(
    { ...c, status: 'open', paymentStatus: 'LOCKED' },
    [openRef],
    new Map([[op.hash, receipt(op, openRef)]]),
    state,
  )
  const m = summarize([row])
  assert.equal(m.pending, 500000000000000000n)
  assert.equal(m.paid, row.openingFee)
  assert.equal(m.spent, null)
  assert.equal(m.ratio, null)
})
test('full timeout refund nets escrow once and preserves fees', () => {
  const op = load('op'),
    rt = load('rt'),
    id = rt.params[0]
  for (const e of op.events) if (e.data.channelId) e.data.channelId = id
  const o = { ...openRef, data: { channelId: id } }
  const x = {
    event: 'computeChannel.TimedOutRefunded',
    data: { channelId: id },
    observationHead: 'finalized',
    extrinsicHash: rt.hash,
    blockNumber: rt.blockNumber,
    blockHash: rt.blockHash,
    extrinsicIndex: 28,
    eventIndex: 3,
  }
  const r = channel(
    { ...c, channelId: id, refunded: c.escrow, statusBlockNumber: rt.blockNumber, status: 'timedout' },
    [o, x],
    new Map([
      [op.hash, receipt(op, o)],
      [rt.hash, receipt(rt, x)],
    ]),
    state,
  )
  assert.equal(r.escrow, 0n)
  assert.equal(r.returned, 500000000000000000n)
  assert.equal(r.fees, raw(op.events[8].data.actualFee) + raw(rt.events[5].data.actualFee))
  assert.equal(r.premium, undefined)
})
test('missing tariff, changed runtime, incomplete turns and forced closes have no premium', () => {
  const op = load('op')
  delete op.params[0].modelHash
  assert.equal(settle(op).premium, undefined)
  for (const s of [{ storage: null }, { spec: 1014058 }, { spec: 1014060, openSpec: 1014060 }]) {
    const row = settle(undefined, undefined, s)
    assert.equal(row.tariff, undefined)
    assert.equal(summarize([row]).priced, 0)
  }
  const cl = load('cl')
  cl.params[6][0].gN = '1'
  assert.equal(settle(undefined, cl).premium, undefined)
  cl.events[9].data.cooperative = false
  assert.equal(settle(undefined, cl).cooperative, false)
})
test('missing Agent issuance does not become a zero or a balance estimate', () => {
  const cl = load('cl')
  cl.events[6].data.beneficiary = c.miner
  const m = summarize([settle(undefined, cl)])
  assert.equal(m.vouchers, null)
  assert.equal(m.ratio, null)
  assert.equal(m.partial, true)
})
test('bad SS58 blocked before network and incorrect genesis stops discovery', async () => {
  assert(validAddress(wallet))
  assert(!validAddress(wallet.slice(0, -1) + 'x'))
  await assert.rejects(
    scan({ address: 'invalid' }, () => assert.fail()),
    /SS58/,
  )
  await assert.rejects(
    scan({ address: wallet }, async () =>
      Response.json([
        { id: 0, result: c.channelId },
        { id: 1, result: c.channelId },
      ]),
    ),
    /genesis/,
  )
})
test('pagination overlaps one receipt, detects drift and preserves verified retry results', async () => {
  validate({
    address: wallet,
    cursor: { head: { block: 1600000, hash: c.channelId } },
    cached: [c.channelId],
  })
  const a = { ...c, channelId: '0x' + 'a'.repeat(64) }
  const p = { api: async () => ({ data: [c, a], pagination: { offset: 11, hasMore: false } }) }
  assert(LIMIT.channels <= 50)
  assert.deepEqual((await page(p, wallet, { offset: 12, last: c.channelId }, true)).items, [a])
  await assert.rejects(page(p, wallet, { offset: 12, last: a.channelId }, true), /moved/)
  const old = { head: { hash: c.channelId }, rows: [settle()] }
  assert.equal(mergeRetry(old, { ...old, rows: [], reused: [c.channelId], errors: [] }).rows.length, 1)
})
