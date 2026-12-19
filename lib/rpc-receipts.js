import { blake2b } from '@noble/hashes/blake2.js'
import { channel, check, failed, keys, receipt, validHash } from './chain.js'
import { hashAt, spec, specAt } from './provider.js'
import { CHANGE } from '../public/formula.js'

// Twox128(System) + Twox128(Events). All data is read at canonical block hashes.
const EVENTS = '0x26aa394eea5630e07c48ae0c9558cef780d41e5e16056765bc8461851072c9d7'
const RUNTIMES = new Set([1014047, 1014049, 1014057])
const txHash = (encoded) =>
  '0x' + Buffer.from(blake2b(Buffer.from(encoded.slice(2), 'hex'), { dkLen: 32 })).toString('hex')

async function registry(p, hash) {
  const [[metadata], { TypeRegistry, Metadata }] = await Promise.all([
    p.batch(['state_getMetadata', hash]),
    import('@polkadot/types'),
  ])
  check(metadata?.startsWith('0x6d657461'), 'Runtime metadata unavailable')
  const reg = new TypeRegistry()
  reg.setMetadata(new Metadata(reg, metadata))
  return reg
}

// Keep original extrinsic event positions for both fee verification and voucher links.
function transaction(reg, block, events, hash, index) {
  const encoded = block.extrinsics[index]
  const ext = reg.createType('Extrinsic', encoded)
  const time = reg.createType('Extrinsic', block.extrinsics[0]).method
  check(time.section === 'timestamp' && time.method === 'set', 'Missing block timestamp')
  const timestamp = time.args[0].toNumber()
  const list = []
  for (const { phase, event } of events) {
    if (!phase.isApplyExtrinsic || phase.asApplyExtrinsic.toNumber() !== index) continue
    const { section, method } = event
    const data = {}
    if (['computeChannel', 'balances', 'ledger', 'transactionPayment'].includes(section)) {
      event.meta.fields.forEach((field, i) => {
        const name = field.name.toString().replace(/_([a-z])/g, (_, c) => c.toUpperCase())
        const value = event.data[i]
        data[name] = name === 'cooperative' ? value.toJSON() : value.toString()
      })
    }
    list.push({ section, method, data, id: hash + '-' + index + '-' + list.length })
  }
  const { section, method } = ext.method
  const tx = {
    hash: txHash(encoded),
    blockHash: hash,
    blockNumber: Number(block.header.number),
    sender: ext.signer.toString(),
    timestamp,
    section,
    method,
    params: [],
    events: list,
    success: list.some((e) => e.section === 'system' && e.method === 'ExtrinsicSuccess'),
  }
  return { tx, call: ext.method }
}

function turns(call, id) {
  check(
    call.section === 'computeChannel' && call.method === 'settle' && call.args[0].toHex() === id,
    'Settlement call mismatch',
  )
  return call.args[6].map((t) => ({ turnIndex: t.turnIndex.toNumber(), gN: t.gN.toString() }))
}

export function settlementScope(call, events, target, id) {
  check(
    call.section === 'utility' && ['batchAll', 'batch', 'forceBatch'].includes(call.method),
    'Unsupported settlement wrapper',
  )
  const calls = call.args[0]
  const ends = []
  events.forEach((event, i) => {
    if (event.section === 'utility' && ['ItemCompleted', 'ItemFailed'].includes(event.method))
      ends.push(i)
  })
  const item = ends.findIndex((i) => i > target)
  check(
    ends.length === calls.length &&
      item >= 0 &&
      events[ends[item]].method === 'ItemCompleted' &&
      calls.every((c) => c.section === 'computeChannel'),
    'Ambiguous batch boundaries',
  )
  const slice = events.slice(item ? ends[item - 1] + 1 : 0, ends[item])
  const settlements = slice.filter((e) => e.section === 'computeChannel' && e.method === 'Settled')
  check(
    settlements.length === 1 &&
      settlements[0] === events[target] &&
      !slice.some(
        (e) => e.section === 'computeChannel' && e.data.channelId && e.data.channelId !== id,
      ) &&
      settlements[0].data.channelId === id,
    'Ambiguous batch settlement',
  )
  return { events: slice, turns: turns(calls[item], id) }
}

function readChannelEvent(reg, block, raw, hash, id, method, wallet) {
  const events = reg.createType('Vec<EventRecord>', raw)
  const targets = events.filter(
    ({ phase, event }) =>
      phase.isApplyExtrinsic &&
      event.section === 'computeChannel' &&
      event.method === method &&
      event.data[0].toHex() === id,
  )
  check(targets.length === 1, 'Missing or ambiguous channel event')
  const index = targets[0].phase.asApplyExtrinsic.toNumber()
  const { tx, call } = transaction(reg, block, events, hash, index)
  const eventIndex = tx.events.findIndex(
    (e) => e.section === 'computeChannel' && e.method === method && e.data.channelId === id,
  )
  check(eventIndex >= 0, 'Channel event position missing')
  const ref = {
    event: 'computeChannel.' + method,
    data: { channelId: id },
    observationHead: 'finalized',
    blockNumber: tx.blockNumber,
    blockHash: hash,
    extrinsicIndex: index,
    extrinsicHash: tx.hash,
    eventIndex,
  }
  const verified = receipt(tx, ref)
  if (method === 'Settled') {
    if (call.section === 'utility') {
      check(verified.payer !== wallet, 'Wallet-paid batch needs separate fee attribution')
      verified.settlementScope = settlementScope(call, verified.events, eventIndex, id)
    } else tx.params[6] = turns(call, id)
  } else {
    check(call.section === 'computeChannel', 'Unsupported channel wrapper')
    if (method === 'ChannelOpened') {
      check(call.method.startsWith('openChannel'), 'Opening requires a separate funding receipt')
      tx.params[0] = call.args[0].toJSON()
    }
  }
  return { ref, verified }
}

// A page can span upgrades. Never decode an opening with the settlement's metadata.
export function rpcReceipts(p, head) {
  const decoders = new Map()
  async function read(hash, height, storageKeys) {
    check(validHash(hash), 'Invalid block hash')
    const [data, raw, version, storage] = await p.batch(
      ['chain_getBlock', hash],
      ['state_getStorage', EVENTS, hash],
      specAt(hash),
      ...(storageKeys ? [['state_queryStorageAt', storageKeys, hash]] : []),
    )
    const block = data?.block
    const number = Number(block?.header?.number)
    check(raw && block?.extrinsics?.length, 'Block data unavailable')
    check(
      Number.isSafeInteger(number) && number <= head.block && (height == null || number === height),
      'Receipt block mismatch',
    )
    const runtime = spec(version)
    check(number !== CHANGE && RUNTIMES.has(runtime), 'Unsupported receipt runtime')
    if (!decoders.has(runtime)) decoders.set(runtime, registry(p, hash))
    return { reg: await decoders.get(runtime), block, raw, storage, number, runtime }
  }

  async function inspect(c) {
    const { channelId: id, openedBlock: start, statusBlockNumber: end } = c
    check(
      c.observationHead === 'finalized' &&
        start <= end &&
        end <= head.block &&
        Number.isSafeInteger(start) &&
        start > 0 &&
        Number.isSafeInteger(end) &&
        validHash(id),
      'Unverified block range',
    )
    const close =
      c.status === 'settled' ? 'Settled' : c.paymentStatus === 'REFUNDED' ? 'TimedOutRefunded' : null
    check(close || (c.status === 'open' && c.paymentStatus === 'LOCKED'), 'Unsupported channel status')
    const [first, last] = await p.batch(hashAt(start), ...(close ? [hashAt(end)] : []))
    if (close === 'Settled') check(last === c.settlement?.blockHash, 'Settlement not canonical')
    const open = await read(first, start, keys(id))
    const opening = readChannelEvent(open.reg, open.block, open.raw, first, id, 'ChannelOpened', c.agent)
    const refs = [opening.ref]
    const receipts = new Map([[opening.ref.extrinsicHash, opening.verified]])
    let closeSpec = open.runtime
    if (close) {
      const target = start === end ? open : await read(last, end)
      closeSpec = target.runtime
      const result = readChannelEvent(target.reg, target.block, target.raw, last, id, close, c.agent)
      check(!receipts.has(result.ref.extrinsicHash), 'Shared opening and close')
      refs.push(result.ref)
      receipts.set(result.ref.extrinsicHash, result.verified)
    }
    return channel(c, refs, receipts, { spec: closeSpec, openSpec: open.runtime, storage: open.storage })
  }

  async function failure(item, wallet) {
    const { reg, block, raw, number, runtime } = await read(item.blockHash)
    const [canonical] = await p.batch(hashAt(number))
    check(canonical === item.blockHash, 'Failure not finalized')
    const index = block.extrinsics.findIndex((ext) => txHash(ext) === item.hash)
    check(index >= 0, 'Missing failed call')
    const events = reg.createType('Vec<EventRecord>', raw)
    const { tx } = transaction(reg, block, events, canonical, index)
    check(
      tx.sender === wallet && tx.section === item.section && tx.method === item.method,
      'Failed transaction mismatch',
    )
    return failed(tx, wallet, runtime)
  }
  return { inspect, failure }
}
