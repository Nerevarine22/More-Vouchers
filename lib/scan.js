import { GENESIS, check, validHash, keys, unique, inference, failed, channel, receipt } from './chain.js'
import { provider, LIMIT, anchor, page, validate, spec, hashAt, specAt } from './provider.js'
import { recoverySnapshot } from './recovery.js'
import { START_BLOCK, START_TIME } from '../public/formula.js'
import { rpcReceipts } from './rpc-receipts.js'

// Unsupported layouts and temporary transport failures can use the indexed
// verifier. Never turn a conflicting canonical receipt into a successful scan.
async function withExplorerFallback(direct, indexed) {
  try {
    return await direct()
  } catch (error) {
    if (
      !/^(Provider |Response size limit|Block data unavailable|Runtime metadata unavailable|Unsupported |Wallet-paid batch|Opening requires)/.test(
        error.message,
      )
    )
      throw error
    return indexed()
  }
}

export async function inspect(c, p, head) {
  check(validHash(c.channelId) && c.observationHead === 'finalized', 'Unverified channel')
  check(
    c.openedBlock <= head.block && c.statusBlockNumber <= head.block,
    'Channel changed after snapshot',
  )
  const events = await p.api(
    'compute-channels/' + c.channelId + '/events?limit=' + LIMIT.events + '&offset=0',
  )
  check(
    events.pagination?.hasMore === false && events.data.length <= LIMIT.events,
    'Event page incomplete',
  )
  const refs = unique(events.data, (e) => [e.blockHash, e.extrinsicIndex, e.eventIndex].join('-'))
  const txs = unique(
    refs.map((e) => ({ hash: e.extrinsicHash, block: e.blockNumber, at: e.blockHash })),
    (x) => x.hash,
  )
  check(
    txs.length <= 10 &&
      txs.length &&
      txs.every((x) => validHash(x.hash) && validHash(x.at) && x.block <= head.block),
    'Incomplete or long event trail',
  )
  const open = refs.find((e) => e.event === 'computeChannel.ChannelOpened')
  const end = refs.find((e) => e.blockNumber === c.statusBlockNumber)
  check(open && end, 'Opening or terminal event missing')
  const blocks = [...new Map(txs.map((t) => [t.block, t.at]))]
  const data = await p.batch(
    ...blocks.map(([b]) => hashAt(b)),
    specAt(open.blockHash),
    specAt(end.blockHash),
    ['state_queryStorageAt', keys(c.channelId), open.blockHash],
  )
  check(
    txs.every((t) => data[blocks.findIndex(([b]) => b === t.block)] === t.at),
    'Block hash unverified',
  )
  const [o, s, storage] = data.slice(blocks.length)
  const receipts = new Map()
  for (const t of txs) {
    const tx = await p.api('transactions/' + t.hash)
    const ref = refs.find((e) => e.extrinsicHash === t.hash)
    const r = receipt(tx, ref)
    for (const e of refs.filter((e) => e.extrinsicHash === t.hash)) {
      const verified = r.events[e.eventIndex]
      check(
        verified?.id === e.blockHash + '-' + e.extrinsicIndex + '-' + e.eventIndex &&
          verified.section + '.' + verified.method === e.event &&
          verified.data.channelId === c.channelId,
        'Event reference mismatch',
      )
    }
    receipts.set(t.hash, r)
  }
  return channel(c, refs, receipts, { openSpec: spec(o), spec: spec(s), storage })
}
async function failure(item, w, p, head) {
  const tx = await p.api('transactions/' + item.hash)
  check(
    tx.hash === item.hash &&
      tx.blockHash === item.blockHash &&
      tx.blockNumber <= head.block &&
      tx.sender === w,
    'Failed transaction mismatch',
  )
  const [h, v] = await p.batch(hashAt(tx.blockNumber), specAt(tx.blockHash))
  check(h === tx.blockHash, 'Failure not finalized')
  return failed(tx, w, spec(v))
}

export async function scan(input, fetcher = fetch, progress = () => {}, signal) {
  validate(input)
  const { address: w, cursor } = input
  const p = provider(fetcher, signal)
  progress({ stage: 'network' })
  const head = await anchor(p, cursor?.head)
  const direct = rpcReceipts(p, head)
  progress({ stage: 'history', block: head.block })
  const errors = [],
    rows = [],
    attempts = [],
    blocks = []
  const next = { head, channels: null, txs: null }
  let total,
    channelCount = 0,
    transactionCount = 0
  const jobs = []
  const extraCalls = new Set()
  let recovery = []
  const kinds = ['channels', 'txs'].filter((kind) => cursor?.[kind] !== null)
  const history = await Promise.allSettled(
    kinds.map((kind) => page(p, w, cursor?.[kind], kind === 'channels')),
  )
  for (const [index, kind] of kinds.entries()) {
    try {
      if (history[index].status === 'rejected') throw history[index].reason
      const part = history[index].value
      next[kind] = part.next
      if (kind === 'channels') {
        total = part.total
        channelCount = part.items.length
        // A pre-cutoff opening may be live today, or may have closed inside the interval.
        progress({ stage: 'escrow', channels: part.items.length, channelTotal: total })
        recovery = await recoverySnapshot(p, part.items, w, head)
        for (const c of part.items) {
          if (
            c.statusBlockNumber < START_BLOCK &&
            (c.status === 'settled' || c.paymentStatus === 'REFUNDED')
          )
            continue
          jobs.push({
            id: c.channelId,
            block: c.openedBlock,
            time: c.openedAt,
            model: c.modelHash,
            load: () =>
              !extraCalls.has(c.channelId)
                ? withExplorerFallback(
                    () => direct.inspect(c),
                    () => inspect(c, p, head),
                  )
                : inspect(c, p, head),
          })
        }
      } else {
        transactionCount = part.items.length
        for (const t of part.items) {
          if (t.sender !== w) continue
          if (Number.isSafeInteger(t.timestamp) && t.timestamp < START_TIME) continue
          if (t.section === 'utility' && JSON.stringify(t.params).includes('computeChannel'))
            errors.push('Wrapped compute call needs manual review')
          if (!inference(t)) continue
          if (t.success === false)
            jobs.push({
              id: t.hash,
              time: t.timestamp,
              load: () =>
                withExplorerFallback(
                  () => direct.failure(t, w),
                  () => failure(t, w, p, head),
                ),
            })
          else if (t.success === true) {
            attempts.push(t.hash)
            // Additional wallet-signed work needs the full event trail for fees.
            if (['registerSessionEvidence', 'submitToplocEvidence', 'topUpEscrow'].includes(t.method))
              extraCalls.add(t.params?.[0])
          } else errors.push('Missing dispatch status')
        }
      }
    } catch (e) {
      errors.push((kind === 'channels' ? 'Channel' : 'Account') + ' page · ' + e.message)
    }
  }
  const cached = new Set(input.cached || [])
  const queue = jobs.filter((j) => !cached.has(j.id))
  const totalChecks = queue.length
  const notify = () =>
    progress({
      stage: 'receipts',
      done: rows.length,
      total: totalChecks,
      verified: rows.filter((r) => r.kind !== 'missing').length,
    })
  notify()
  async function worker() {
    while (queue.length) {
      signal?.throwIfAborted()
      const task = queue.shift()
      try {
        const row = await task.load()
        rows.push(row)
        blocks.push(row.opened ?? row.block, row.block)
      } catch (e) {
        rows.push({
          id: task.id,
          kind: 'missing',
          model: task.model,
          opened: task.block,
          time: task.time,
          status: e.message,
        })
        errors.push(task.id.slice(0, 10) + ' · ' + e.message)
      }
      notify()
    }
  }
  await Promise.all(Array.from({ length: LIMIT.concurrency }, worker))
  const more = !!(next.channels || next.txs)
  const partial =
    more ||
    recovery.some((r) => r.status === 'Unknown') ||
    errors.length > 0 ||
    rows.some(
      (r) =>
        !r.spec || (r.kind === 'settled' && (r.vouchers == null || (r.cooperative && r.tariff == null))),
    )
  return {
    genesis: GENESIS,
    head,
    total,
    channelCount,
    transactionCount,
    rows,
    recovery,
    attempts,
    errors,
    partial,
    reused: jobs.filter((j) => cached.has(j.id)).map((j) => j.id),
    range: blocks.length ? [Math.min(...blocks), Math.max(...blocks)] : null,
    requests: p.count(),
    next: more ? next : null,
  }
}
