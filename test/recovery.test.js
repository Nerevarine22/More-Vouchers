import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { accountId, receipt, channel } from '../lib/chain.js'
import { assess, decodeFee, recoverySnapshot } from '../lib/recovery.js'
import { report } from '../public/report.js'
import { START_BLOCK, START_TIME, CHANGE, classify } from '../public/formula.js'
const { c, ev, txs } = JSON.parse(readFileSync(new URL('./fixture/refund3883.json', import.meta.url)))
const page = (rows, recovery, extra = {}) => ({
  head: { block: 1650000 },
  rows,
  recovery,
  attempts: [],
  errors: [],
  channelCount: recovery.length,
  transactionCount: 0,
  ...extra,
})
const wallet = c.agent
const id = c.channelId
const candidate = { ...c, status: 'open', paymentStatus: 'LOCKED' }
function state(tag = 0) {
  const bytes = Buffer.alloc(tag === 3 ? 260 : 256)
  accountId(c.agent).copy(bytes)
  accountId(c.miner).copy(bytes, 32)
  Buffer.from(c.modelHash.slice(2), 'hex').copy(bytes, 64)
  bytes.writeBigUInt64LE(BigInt(c.escrow), 193)
  bytes.writeUInt32LE(1200, 213)
  bytes.writeUInt32LE(c.openedBlock - 3, 229)
  bytes[237] = tag
  if (tag === 3) bytes.writeUInt32LE(c.openedBlock + 600, 238)
  return {
    hex: '0x' + bytes.toString('hex'),
    clock: c.openedBlock + 1201,
    version: 1014057,
    paused: false,
    turns: null,
    dispute: null,
  }
}

test('real #3883 refund returns 1.5 FLOP, retaining both exact wallet fees and zero issuance', () => {
  const receipts = new Map(
    txs.map((tx) => {
      const ref = ev.data.find((x) => x.extrinsicHash === tx.hash)
      return [tx.hash, receipt(tx, ref)]
    }),
  )
  const r = channel(c, ev.data, receipts, { openSpec: 1014057, spec: 1014057 })
  assert.equal(r.escrow, 0n)
  assert.equal(r.returned, 1500000000000000000n)
  assert.equal(r.openingFee, 456797998213980682n)
  assert.equal(r.closeFee, 546149926758293653n)
  assert.equal(r.vouchers, 0n)
  const m = report([page([r], [assess(c, wallet, state(2))])])
  assert.equal(m.paid, 1002947924972274335n)
  assert.equal(m.vouchers, 0n)
  assert.equal(m.recovery.gross, 0n)
  assert.equal(m.recovery.states[0].status, 'Refunded')
})
test('closed settlement has no recovery and no lock', () => {
  const r = assess({ ...c, status: 'settled', paymentStatus: 'PAID' }, wallet, state(2))
  assert.equal(r.status, 'Spent')
  assert.equal(report([page([], [r])]).recovery.gross, 0n)
})
test('open alone is insufficient, including equality at deadline and paused recovery', () => {
  const s = state(),
    deadline = c.openedBlock - 3 + 1200
  assert.equal(assess(candidate, wallet, { ...s, clock: deadline - 1 }).status, 'Still locked')
  for (const patch of [
    { clock: deadline },
    { paused: true },
    { version: 1014058 },
    { turns: '0x01000000' },
    { dispute: '0x01' },
    { hex: '0x00' },
  ])
    assert.equal(assess(candidate, wallet, { ...s, ...patch }).status, 'Unknown')
  assert.equal(assess(candidate, c.miner, s).status, 'Unknown')
})
test('confirmed timeout and unacknowledged expiry use the runtime clock', () => {
  const a = assess(candidate, wallet, state())
  assert.equal(a.status, 'Available to reclaim')
  assert.equal(a.deadline, c.openedBlock - 3 + 1200)
  assert.equal(a.gross, BigInt(c.escrow))
  assert.equal(assess(candidate, wallet, state(3)).action, 'expireForceOpen')
})
test('fee API is read only, quotes negative net and never fabricates missing fees', async () => {
  const h = '0x' + 'ab'.repeat(32),
    clock = Buffer.alloc(4)
  clock.writeUInt32LE(c.openedBlock + 1300)
  const fee = Buffer.alloc(19)
  fee.writeBigUInt64LE(2000000000000000000n, 3)
  const p = {
    batch: async (...calls) => {
      if (calls[0][0] === 'chain_getBlockHash') return [h]
      if (calls[0][0] === 'state_call') {
        assert.equal(calls[0][1], 'TransactionPaymentCallApi_query_call_info')
        return ['0x' + fee.toString('hex')]
      }
      return [
        { specName: 'flop-testnet', specVersion: 1014057 },
        [
          {
            block: h,
            changes: calls[1][1].map((key, i) => [
              key,
              ['0x' + clock.toString('hex') + h.slice(2), null, null, state().hex, null, null][i],
            ]),
          },
        ],
      ]
    },
  }
  const [r] = await recoverySnapshot(p, [candidate], wallet, { hash: h, block: c.openedBlock + 1310 })
  assert.equal(r.net, -500000000000000000n)
  assert.equal(decodeFee(null), null)
  assert.equal(decodeFee('0x00'), null)
})
const row = (block, extra = {}) => ({
  id: String(block),
  kind: 'settled',
  status: 'Cooperative',
  cooperative: true,
  walletFunded: true,
  block,
  opened: START_BLOCK - 22,
  finalized: true,
  fees: 7n,
  openingFee: 7n,
  tariff: 2n,
  premium: 8n,
  escrow: 10n,
  spec: block < CHANGE ? 1014049 : 1014057,
  work: 2n,
  vouchers: 2n,
  time: START_TIME + (block - START_BLOCK) * 2000,
  ...extra,
})
test('UTC cutoff includes midnight with earlier opening once, old locks remain independent', () => {
  assert.equal(START_TIME, Date.UTC(2026, 11, 9))
  const rows = [
    row(START_BLOCK - 1),
    row(START_BLOCK),
    row(START_BLOCK - 2, {
      kind: 'pending',
      pending: 12n,
      paidFees: [{ block: START_BLOCK - 2, amount: 7n }],
    }),
  ]
  const m = report([page(rows, [{ id, status: 'Still locked', gross: 12n }])])
  assert.equal(m.paid, 17n)
  assert.equal(m.recovery.stillLocked, 12n)
  assert.equal(m.premiums.before.premium, 8n)
  assert.equal(m.premiums.after.premium, null)
  assert.equal(classify(row(START_BLOCK)), 'outside')
  assert.equal(classify(row(CHANGE)), 'transition')
})
test('incomplete receipt or recovery coverage hides aggregate ratio and recovery zero', () => {
  for (const extra of [
    { errors: ['HTTP 503'] },
    { next: { head: {} } },
    { partial: true },
    { recovery: [] },
    { recovery: [{ id, status: 'Unknown' }] },
  ]) {
    const m = report([page([row(START_BLOCK)], [{ id, status: 'Spent' }], extra)])
    assert.equal(m.ratio, null)
    assert.equal(m.partial, true)
    assert.equal(m.recovery.gross, null)
  }
})
