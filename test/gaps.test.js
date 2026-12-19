import assert from 'node:assert/strict'
import test from 'node:test'
import { needsReceipt, report, scanGaps } from '../public/report.js'

const empty = { rows: [], recovery: [], errors: [], attempts: [], channelCount: 0, transactionCount: 0 }
const pending = { id: 'a', kind: 'missing', status: 'Unavailable' }

test('no scan notice or action after all gaps are resolved', () => {
  const pages = [empty]
  assert.equal(scanGaps(pages, report(pages)), null)
})

test('a failed index is distinct from an empty wallet and older pages', () => {
  const pages = [{ ...empty, partial: true, errors: ['Channel page · Provider HTTP 503'] }]
  assert.deepEqual(scanGaps(pages, report(pages)), { label: 'Channel index unavailable', index: 0 })
  pages[0].errors = ['Account page · Provider HTTP 503']
  assert.equal(scanGaps(pages, report(pages)).label, 'Account history unavailable')
})

test('one action rotates between missing receipts and older channels without counting errors twice', () => {
  const pages = [
    {
      ...empty,
      total: 15,
      channelCount: 12,
      rows: [pending],
      errors: ['a · Provider HTTP 503'],
      next: { channels: { offset: 12 } },
    },
  ]
  const m = report(pages)
  assert.deepEqual(scanGaps(pages, m), { label: '1 missing receipt · 3 more channels', index: 0 })
  assert.equal(scanGaps(pages, m, 0).index, 1)
  pages.push({ ...empty, channelCount: 3, rows: [{ ...pending, id: 'b' }], partial: true })
  const next = report(pages)
  assert.deepEqual(scanGaps(pages, next, 1), { label: '2 missing receipts', index: 0 })
  assert.equal(scanGaps(pages, next, 0).index, 1)
})
test('handles older activity alone, unknown escrow, and inconsistent totals', () => {
  const gap = (p) => scanGaps([p], report([p]))
  assert.deepEqual(gap({ ...empty, next: { txs: { offset: 50 } } }), {
    label: 'Older activity remaining',
    index: 1,
  })
  assert.deepEqual(gap({ ...empty, channelCount: 1, recovery: [{ id: 'a', status: 'Unknown' }] }), {
    label: 'Escrow status incomplete',
    index: 0,
  })
  assert.equal(gap({ ...empty, total: 2 }).index, null)
})
test('only resolved receipts are reused during an additional scan', () => {
  const settled = { kind: 'settled', spec: 1014057, cooperative: true, vouchers: '0', tariff: '1' }
  assert.equal(needsReceipt(settled), false)
  assert.equal(needsReceipt({ ...settled, vouchers: null }), true)
  assert.equal(needsReceipt({ ...settled, tariff: null }), true)
  assert.equal(needsReceipt(pending), true)
  assert.equal(needsReceipt({ kind: 'pending', spec: 1014057 }), false)
})
