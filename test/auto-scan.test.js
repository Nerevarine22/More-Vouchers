import assert from 'node:assert/strict'
import test from 'node:test'
import { scanPages, report } from '../public/report.js'
import { page, provider } from '../lib/provider.js'

const head = { block: 1645199, hash: 'finalized' }
const genesis = 'testnet'
const signal = new AbortController().signal
const part = (start, count, total = 38) => ({
  head,
  genesis,
  total,
  channelCount: count,
  transactionCount: 0,
  rows: [],
  recovery: Array.from({ length: count }, (_, i) => ({ id: String(start + i), status: 'Spent' })),
  errors: [],
  attempts: [],
  reused: [],
  next:
    start + count < total
      ? { head, channels: { offset: start + count, last: String(start + count - 1) }, txs: null }
      : null,
})
const wallet = [part(0, 12), part(12, 11), part(23, 11), part(34, 4)]

test('one action publishes partial totals and scans 38 channels at one snapshot', async () => {
  const pages = [],
    seen = []
  await scanPages(
    pages,
    0,
    async ({ index, cursor }) => {
      assert.deepEqual(cursor, wallet[index - 1]?.next)
      return wallet[index]
    },
    () => {
      const m = report(pages)
      seen.push([m.channels, m.complete, m.recovery.covered])
    },
    signal,
  )
  assert.deepEqual(seen, [
    [12, false, false],
    [23, false, false],
    [34, false, false],
    [38, true, true],
  ])
})

test('stop preserves completed pages, discards a late response and permits resume', async () => {
  const controller = new AbortController()
  const pages = []
  await assert.rejects(
    scanPages(
      pages,
      0,
      async ({ index }) => {
        if (index === 1) controller.abort()
        return wallet[index]
      },
      () => {},
      controller.signal,
    ),
    { name: 'AbortError' },
  )
  assert.equal(pages.length, 1)
  await scanPages(
    pages,
    1,
    async ({ index }) => wallet[index],
    () => {},
    signal,
  )
  assert.equal(report(pages).channels, 38)
})

test('temporary explorer failure retries on the same block then advances', async () => {
  const pages = [],
    indices = []
  await scanPages(
    pages,
    0,
    async ({ index, cursor, cached }) => {
      indices.push(index)
      if (indices.length === 1)
        return { ...part(0, 0), next: null, partial: true, errors: ['Channel page · Provider HTTP 503'] }
      if (indices.length === 2) {
        assert.deepEqual(cursor, { head })
        assert.deepEqual(cached, [])
      }
      return wallet[index]
    },
    () => {},
    signal,
  )
  assert.deepEqual(indices, [0, 0, 1, 2, 3])
  assert.equal(report(pages).complete, true)
})

test('stale snapshot or stalled cursor cannot append a second page', async () => {
  for (const invalid of [{ ...wallet[1], head: { hash: 'replacement' } }, wallet[0]]) {
    const pages = []
    await assert.rejects(
      scanPages(
        pages,
        0,
        async ({ index }) => (index === 0 ? wallet[0] : invalid),
        () => {},
        signal,
      ),
      /Restart/,
    )
    assert.deepEqual(pages, [wallet[0]])
  }
})

test('a 50-channel run uses actual overlap and stops before page six', async () => {
  const pages = []
  const rows = Array.from({ length: 80 }, (_, i) => ({
    channelId: '0x' + i.toString(16).padStart(64, '0'),
    agent: 'agent',
    observationHead: 'finalized',
  }))
  const p = {
    api: async (path) => {
      const u = new URL(path, 'https://example.org')
      const offset = Number(u.searchParams.get('offset')),
        limit = Number(u.searchParams.get('limit'))
      return {
        data: rows.slice(offset, offset + limit),
        pagination: { offset, hasMore: true, total: 80 },
      }
    },
  }
  await scanPages(
    pages,
    0,
    async ({ cursor }) => {
      const result = await page(p, 'agent', cursor?.channels, true)
      return {
        ...part(cursor?.channels.offset ?? 0, result.items.length, 80),
        next: { head, channels: result.next, txs: null },
      }
    },
    () => {},
    signal,
  )
  assert.deepEqual(
    pages.map((p) => p.channelCount),
    [12, 11, 11, 11, 5],
  )
  assert.equal(pages.at(-1).next.channels.offset, 50)
  assert.equal(report(pages).complete, false)
})

test('client disconnect cancels a provider retry and issues no additional calls', async () => {
  const controller = new AbortController()
  const p = provider(async () => {
    controller.abort()
    return new Response(null, { status: 503 })
  }, controller.signal)
  await assert.rejects(p.api('compute-channels'), { name: 'AbortError' })
  assert.equal(p.count(), 1)
})
