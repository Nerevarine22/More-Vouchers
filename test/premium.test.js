import assert from 'node:assert/strict'
import test from 'node:test'
import { CHANGE } from '../public/formula.js'
import { premiumSplit, report, voucherScenario } from '../public/report.js'

function row(block, extra = {}) {
  return {
    id: 'channel' + block,
    kind: 'settled',
    cooperative: true,
    finalized: true,
    walletFunded: true,
    block,
    opened: CHANGE - 100000,
    spec: block < CHANGE ? 1014049 : 1014057,
    escrow: '100',
    tariff: '2',
    premium: '98',
    vouchers: '2',
    fees: '23',
    ...extra,
  }
}
test('premium split spans all history, uses settlement block and isolates transition', () => {
  const split = premiumSplit([
    row(CHANGE - 90000),
    row(CHANGE),
    row(CHANGE + 100000),
    row(null),
    row(CHANGE + 1, { finalized: false }),
  ])
  assert.equal(split.before.premium, 98n)
  assert.equal(split.before.noExtra, null)
  assert.equal(split.after.premium, 98n)
  assert.equal(split.after.shareBps, 9800n)
  assert.equal(split.transition.premium, 98n)
  assert.equal(split.unknown.count, 2)
})
test('actual issuance includes differing amounts and unknown rules while projections stay hidden', () => {
  const { after } = premiumSplit([
    row(CHANGE + 1),
    row(CHANGE + 2, { vouchers: null }),
    row(CHANGE + 3, { vouchers: '75' }),
    row(CHANGE + 4, { spec: 1014058 }),
    row(CHANGE + 5, { tariff: null, premium: null }),
    row(CHANGE + 6, { cooperative: false }),
    row(CHANGE + 7, { walletFunded: false }),
    row(CHANGE + 8, { kind: 'refund' }),
    row(CHANGE + 9, { kind: 'pending' }),
  ])
  assert.equal(after.count, 6)
  assert.equal(after.priced, 4)
  assert.equal(after.matched, 3)
  assert.equal(after.premium, 392n)
  assert.equal(after.noExtra, null)
  assert.equal(after.matchedPremium, 294n)
  assert.equal(after.vouchers, 79n)
  assert.equal(voucherScenario(after, 50), null)
})
test('issuance capped by spend can be below the tariff', () => {
  const { after } = premiumSplit([row(CHANGE + 1, { escrow: '1', premium: '0', vouchers: '1' })])
  assert.equal(after.matchedTariff, 2n)
  assert.equal(after.vouchers, 1n)
  assert.equal(after.noExtra, 0n)
})
test('missing premium and verified zero have different meanings', () => {
  const { before, after } = premiumSplit([row(CHANGE + 1, { escrow: '2', premium: '0' })])
  assert.equal(before.noExtra, null)
  assert.equal(before.premium, null)
  assert.equal(after.premium, 0n)
  assert.equal(after.noExtra, 0n)
  assert.equal(after.shareBps, 0n)
})
test('duplicate pages do not inflate premium or count it twice in wallet spend', () => {
  const p = {
    head: { block: CHANGE + 100 },
    rows: [row(CHANGE + 1)],
    attempts: [],
    errors: [],
    channelCount: 1,
    transactionCount: 1,
  }
  const m = report([p, p])
  assert.equal(m.premiums.after.noExtra, 98n)
  assert.equal(m.paid, 123n)
  assert.equal(m.partial, true)
})
test('the same-budget scenario only uses matched receipts after the transition', () => {
  const { after, before } = premiumSplit([
    row(CHANGE + 1),
    row(CHANGE + 2, { vouchers: null }),
    row(CHANGE - 1),
    row(CHANGE),
  ])
  assert.equal(after.matchedTariff, 2n)
  assert.equal(after.matchedEscrow, 100n)
  assert.deepEqual(voucherScenario(after, 50), {
    shifted: 49n,
    current: { rate: 20000000000000000n, additional: 0n, total: 2n },
    tariff: { rate: 1000000000000000000n, additional: 49n, total: 51n },
  })
  assert.equal(voucherScenario(after, 0).tariff.additional, 0n)
  assert.equal(voucherScenario(after, 0).current.total, 2n)
  assert.equal(voucherScenario(after, 100).tariff.additional, 98n)
  assert.equal(voucherScenario(after, 100).current.additional, 1n)
  assert.equal(voucherScenario(before, 100), null)
  assert.equal(after.vouchers, 2n)
})
test('two projections use the same redirected amount and aggregate receipts before dividing', () => {
  const unit = 10n ** 18n
  const work = 73487140000000000n
  const { after } = premiumSplit([
    row(CHANGE + 1, { escrow: unit, premium: unit - work + 1n, tariff: work - 1n, vouchers: work - 1n }),
    row(CHANGE + 2, {
      escrow: (155n * unit) / 100n,
      premium: (155n * unit) / 100n - 1n,
      tariff: 1n,
      vouchers: 1n,
    }),
    row(CHANGE + 3, { walletFunded: false }),
  ])
  const s = voucherScenario(after, 50)
  assert.equal(s.shifted, 1238256430000000000n)
  assert.equal(s.current.rate, 28818486274509804n)
  assert.equal(s.current.additional, 35684675932278509n)
  assert.equal(s.current.total, work + s.current.additional)
  assert.equal(s.tariff.additional, s.shifted)
  assert.equal(s.tariff.total, 1311743570000000000n)
  assert.equal(after.vouchers, work)
})
test('the scenario does not extrapolate unknown, zero or inconsistent data', () => {
  const { after } = premiumSplit([row(CHANGE + 1)])
  for (const percent of [-1, 101, NaN, 10.5]) assert.equal(voucherScenario(after, percent), null)
  for (const extra of [
    { noExtra: null },
    { noExtra: 0n },
    { matchedTariff: 0n },
    { matchedEscrow: 1n },
    { vouchers: null },
    { vouchers: 0n },
  ]) {
    assert.equal(voucherScenario({ ...after, ...extra }, 50), null)
  }
})
