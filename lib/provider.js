import { GENESIS, check, validHash, validAddress } from './chain.js'
import { setTimeout as delayFor } from 'node:timers/promises'
export const LIMIT = {
  channels: 12,
  transactions: 50,
  events: 50,
  requests: 116,
  concurrency: 4,
  ms: 44000,
}
const RPC = 'https://testnet.flop.network/'
const API = 'https://testnet.flopscan.io/api/'
const timestampKey = '0xf0c365c3cf59d671eb72da0e7a4113c49f1f0515f462cdcf84e0f1d6045dfcbb'
export function provider(fetcher, signal) {
  let used = 0
  const deadline = Date.now() + LIMIT.ms
  async function request(url, body) {
    for (let attempt = 0; attempt < 5; attempt++) {
      signal?.throwIfAborted()
      const left = deadline - Date.now()
      check(left > 0 && used < LIMIT.requests, 'Time or request limit reached')
      used++
      let delay = 0
      try {
        const timeout = AbortSignal.timeout(Math.min(left, 6500))
        const r = await fetcher(url, {
          signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
          redirect: 'error',
          ...(body
            ? {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              }
            : {}),
        })
        if (!r.ok) {
          await r.body?.cancel()
          const retry = r.headers.get('retry-after')
          if (retry) delay = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - Date.now()
          throw Error('Provider HTTP ' + r.status)
        }
        let size = 0,
          parts = []
        for await (const part of r.body) {
          size += part.length
          check(size <= 3000000, 'Response size limit')
          parts.push(part)
        }
        return JSON.parse(Buffer.concat(parts).toString())
      } catch (e) {
        if (attempt === 4 || !/^Provider HTTP (429|50[234])$/.test(e.message))
          throw Error(
            /^Provider HTTP|^Response size/.test(e.message)
              ? e.message
              : 'Provider did not return a valid response',
          )
        const wait = Math.max(delay || 0, 150 * 2 ** attempt)
        if (Date.now() + wait >= deadline || used >= LIMIT.requests) throw e
        await delayFor(wait, undefined, { signal })
      }
    }
  }
  async function batch(...calls) {
    check(calls.length <= 16, 'RPC batch limit')
    const out = await request(
      RPC,
      calls.map(([method, ...params], id) => ({ jsonrpc: '2.0', method, params, id })),
    )
    check(Array.isArray(out), 'Invalid RPC reply')
    return calls.map((_, i) => out.find((x) => x.id === i)?.result)
  }
  return { batch, api: (path) => request(API + path), count: () => used }
}
export const hashAt = (n) => ['chain_getBlockHash', n]
export const specAt = (h) => ['state_getRuntimeVersion', h]
export function spec(v) {
  return v?.specName === 'flop-testnet' && Number.isSafeInteger(v.specVersion)
    ? v.specVersion
    : undefined
}
export async function anchor(p, prior) {
  const [genesis, head] = await p.batch(hashAt(0), ['chain_getFinalizedHead'])
  check(genesis === GENESIS && validHash(head), 'Testnet genesis could not be verified')
  const h = prior?.hash ?? head
  const [header, stamp, canonical, current] = await p.batch(
    ['chain_getHeader', h],
    ['state_getStorage', timestampKey, h],
    ...(prior ? [hashAt(prior.block), ['chain_getHeader', head]] : []),
  )
  const block = Number(header?.number)
  check(
    !prior || (canonical === h && block === prior.block && block <= Number(current?.number)),
    'Snapshot could not be verified',
  )
  check(Number.isSafeInteger(block) && /^0x[0-9a-f]{16}$/.test(stamp), 'Missing finalized anchor')
  return { hash: h, block, time: Number(Buffer.from(stamp.slice(2), 'hex').readBigUInt64LE()) }
}
export async function page(p, w, cursor, channels) {
  // The overlap is read again but must not consume a new slot in the 50-channel run.
  const size = channels
    ? Math.min(LIMIT.channels, cursor ? 51 - (cursor.offset % 50) : LIMIT.channels)
    : LIMIT.transactions
  const offset = cursor ? cursor.offset - 1 : 0
  const path = channels ? 'compute-channels?agent=' + w + '&' : 'accounts/' + w + '/transactions?'
  const response = await p.api(path + 'limit=' + size + '&offset=' + offset)
  const records = channels ? response.data : response
  check(Array.isArray(records) && records.length <= size, 'Invalid history page')
  const key = channels ? 'channelId' : 'hash'
  if (channels) {
    check(
      response.pagination?.offset === offset && typeof response.pagination.hasMore === 'boolean',
      'Missing pagination',
    )
    check(
      records.every((c) => c.agent === w && validHash(c.channelId) && c.observationHead === 'finalized'),
      'Unverified channel page',
    )
  } else
    check(
      records.every((t) => validHash(t.hash)),
      'Invalid transaction index',
    )
  if (cursor) check(records[0]?.[key] === cursor.last, 'History moved. Start a fresh check')
  const more = channels ? response.pagination.hasMore : records.length === size
  if (more) check(records.length > (cursor ? 1 : 0), 'Page did not advance')
  return {
    items: records.slice(cursor ? 1 : 0),
    total: response.pagination?.total,
    next: more ? { offset: offset + records.length, last: records.at(-1)[key] } : null,
  }
}
export function validate({ address, cursor, cached }) {
  check(validAddress(address), 'Enter a valid FLOP Testnet SS58 address (prefix 42).')
  if (cached)
    check(
      cursor &&
        Array.isArray(cached) &&
        cached.length <= LIMIT.channels + LIMIT.transactions &&
        cached.every(validHash),
      'Invalid retry',
    )
  if (!cursor) return
  check(
    Number.isSafeInteger(cursor.head?.block) && cursor.head.block > 0 && validHash(cursor.head.hash),
    'Invalid anchor',
  )
  for (const x of [cursor.channels, cursor.txs])
    check(
      x == null ||
        (Number.isSafeInteger(x?.offset) && x.offset > 0 && x.offset < 1e8 && validHash(x.last)),
      'Invalid page',
    )
}
