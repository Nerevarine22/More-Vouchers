import test from 'node:test'
import assert from 'node:assert/strict'
import { CHANGE, AT, classify, formula, windows } from '../public/formula.js'
import { report } from '../public/report.js'

function session(block, changes = {}) {
  const before = block < CHANGE
  return {
    id: 'ch' + block,
    block,
    opened: block - 400,
    time: AT + 2000 * (block - CHANGE),
    spec: before ? 1014049 : 1014057,
    finalized: true,
    walletFunded: true,
    kind: 'settled',
    status: 'Cooperative',
    model: 'model',
    precision: 'BF16',
    work: 1000n,
    fees: 2n,
    openingFee: 2n,
    escrow: 8n,
    vouchers: before ? 20n : 10n,
    ...changes,
  }
}
const data = [-3, -2, -1, 1, 2, 3].map((i) => session(CHANGE + i))
const compare = (rows, opts = {}) => formula({ rows, complete: true, head: { block: 1600000 }, ...opts })
test('classifies a legacy settlement by block and retains original mint', () => {
  const old = session(CHANGE - 1, { vouchers: 4123n })
  assert.equal(classify(old), 'Before')
  assert.equal(compare([old]).periods[0].vouchers, 4123n)
})
test('mixed transition block excluded for both runtime labels', () => {
  const mixed = [session(CHANGE), session(CHANGE, { spec: 1014049 })]
  const f = compare([...data, ...mixed])
  assert.equal(f.transition, 2)
  assert.deepEqual(
    f.periods.map((p) => p.count),
    [3, 3],
  )
  assert.equal(f.basisPoints, -5000n)
})
test('settlement inside the window includes an opening fee before the window exactly once', () => {
  const x = session(CHANGE + 1, { opened: 1400000, fees: 12n, openingFee: 10n })
  assert.equal(classify(x), 'After')
  assert.equal(compare([x]).periods[1].spent, 20n)
  const page = { rows: [x], errors: [], attempts: [], channelCount: 1, transactionCount: 1 }
  assert.equal(report([page], CHANGE).spent, 20n)
  assert.equal(report([page], CHANGE + 1).spent, null)
  assert.equal(report([{ ...page, rows: [x, x] }], CHANGE).spent, 20n)
  const missing = compare([...data, { ...x, openingFee: undefined }])
  assert.equal(missing.periods[1].valid, false)
  assert.equal(missing.basisPoints, null)
})
test('thin history, missing receipts or an unfinished window suppress change', () => {
  assert.equal(compare(data.slice(1)).basisPoints, null)
  assert.equal(compare(data, { complete: false }).basisPoints, null)
  assert.equal(compare(data, { head: { block: CHANGE + 1 } }).basisPoints, null)
  assert.equal(
    compare(data.map((x) => ({ ...x, escrow: 0n, fees: 0n, openingFee: 0n }))).basisPoints,
    null,
  )
  assert.equal(compare(data.map((x) => ({ ...x, vouchers: 0n }))).basisPoints, null)
})
test('broker-funded, pending and external sessions are absent from both cohorts', () => {
  const extras = [
    session(CHANGE + 10, { walletFunded: false }),
    session(CHANGE - 12, { kind: 'external' }),
    session(CHANGE - 10, { kind: 'pending' }),
  ]
  const f = compare([...data, ...extras])
  assert.equal(f.periods[0].spent, 30n)
  assert.equal(f.periods[1].spent, 30n)
  assert.equal(f.basisPoints, -5000n)
})
test('unknown block or unconfirmed settlement is explicitly excluded', () => {
  const f = compare([
    ...data,
    session(CHANGE + 5, { finalized: false }),
    session(CHANGE - 2, { block: null }),
    session(CHANGE + 7, { spec: 1014049 }),
  ])
  assert.equal(f.unknown.length, 3)
  assert.equal(f.basisPoints, null)
})
test('outer boundaries are included, older and later blocks are outside', () => {
  for (const [i, p] of windows.entries()) {
    assert.equal(classify(session(i ? p.to : p.from, { time: i ? p.end : p.start })), p.label)
    assert.equal(classify(session(i ? p.to + 1 : p.from - 1)), 'outside')
  }
})
test('ratio of sums includes failed and refund fees with heterogeneous denominators', () => {
  const f = compare([
    ...data.slice(0, 5),
    session(CHANGE + 3, { escrow: 18n, vouchers: 40n }),
    session(CHANGE + 4, { kind: 'failed', fees: 6n }),
    session(CHANGE + 5, { kind: 'refund', escrow: 0n, fees: 4n }),
  ])
  const after = f.periods[1]
  assert.equal(after.spent, 50n)
  assert.equal(after.vouchers, 60n)
  assert.equal(after.ratio, 1200000000000000000n)
  assert.equal(f.basisPoints, -4000n)
})
test('pairs cannot be reused or matched across workloads, models or precision', () => {
  for (const change of [{ model: 'b' }, { precision: 'INT8' }, { work: 1201n }, { status: 'Forced' }]) {
    const f = compare([...data.slice(0, 5), session(CHANGE + 3, change)])
    assert.equal(f.pairs, 2)
    assert.equal(f.basisPoints, null)
  }
  const f = compare([...data, session(CHANGE + 4, { model: 'c', vouchers: 40000n })])
  assert.equal(f.subset, true)
  assert.equal(f.basisPoints, -5000n)
})
