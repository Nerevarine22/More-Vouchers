import { blake2b } from '@noble/hashes/blake2.js'
export const GENESIS = '0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800'
export const AGENT = '0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee'
export const validHash = (s) => typeof s === 'string' && /^0x[0-9a-f]{64}$/.test(s)
export function check(ok, msg) {
  if (!ok) throw new Error(msg)
}

export function validAddress(address) {
  return !!accountId(address)
}

export function accountId(address) {
  if (typeof address !== 'string' || address.length !== 48) return false
  let value = 0n
  for (const c of address) {
    const index = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'.indexOf(c)
    if (index < 0) return false
    value = value * 58n + BigInt(index)
  }
  const bytes = Buffer.from(value.toString(16).padStart(70, '0'), 'hex')
  if (bytes.length !== 35 || bytes[0] !== 42) return false
  const checksum = blake2b(Buffer.concat([Buffer.from('SS58PRE'), bytes.subarray(0, 33)]))
  return bytes[33] === checksum[0] && bytes[34] === checksum[1] ? bytes.subarray(1, 33) : null
}

export function raw(value) {
  const s = String(value)
  check(
    (typeof value === 'string' || Number.isSafeInteger(value)) &&
      s.length <= 55 &&
      /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(s),
    'Missing or invalid amount',
  )
  return BigInt(s.replaceAll(',', ''))
}

// Twox128(ComputeChannel) + Twox128(item) + Blake2_128Concat(channelId).
export function storageKeys(id, items) {
  check(validHash(id), 'Invalid channel ID')
  const prefix = '0x130ba67ef498736437f36679a246a754'
  const suffix =
    Buffer.from(blake2b(Buffer.from(id.slice(2), 'hex'), { dkLen: 16 })).toString('hex') + id.slice(2)
  return items.map((item) => prefix + item + suffix)
}
export function keys(id) {
  return storageKeys(id, ['7c1431464a623438ada1a2380b77b73e', '21b29c0255fe971b6d1a2e00d029129f'])
}

// BasePerTurn (u128) verified against historical metadata, in atoms.
const baseBySpec = new Map([
  [1014047, 1n],
  [1014049, 1n],
  [1014057, 1n],
])
export function tariff(row, storage, turns) {
  const base = baseBySpec.get(row.openSpec)
  if (base == null || row.openSpec !== row.spec || row.profile !== '1' || row.market !== 'spot') return
  const [rateKey, profileKey] = keys(row.id)
  if (storage?.[0]?.block !== row.openHash) return
  const map = new Map(storage[0].changes)
  const hex = map.get(rateKey)
  if (map.get(profileKey) !== '0x01' || !/^0x[a-f0-9]{32}$/.test(hex)) return
  const rate = BigInt('0x' + Buffer.from(hex.slice(2), 'hex').reverse().toString('hex'))
  if (!Array.isArray(turns) || !turns.length || !turns.every((t, i) => raw(t.turnIndex) === BigInt(i)))
    return
  if (turns.reduce((s, t) => s + raw(t.gN), 0n) !== row.work) return
  const price = row.work * rate + base * BigInt(turns.length)
  return {
    rate,
    base,
    turns: turns.length,
    tariff: price,
    premium: row.escrow > price ? row.escrow - price : 0n,
  }
}

export function unique(items, key) {
  const map = new Map()
  for (const item of items) {
    const k = key(item)
    if (map.has(k))
      check(JSON.stringify(map.get(k)) === JSON.stringify(item), 'Conflicting duplicate records')
    map.set(k, item)
  }
  return [...map.values()]
}
function one(items, msg) {
  check(items.length === 1, msg)
  return items[0]
}
function matching(events, name) {
  return events.filter((e) => e.section + '.' + e.method === name)
}
export function receipt(tx, ref, success = true) {
  check(
    validHash(tx.hash) &&
      validHash(tx.blockHash) &&
      tx.hash === ref.extrinsicHash &&
      tx.blockHash === ref.blockHash &&
      tx.blockNumber === ref.blockNumber &&
      tx.success === success,
    'Transaction mismatch',
  )
  const events = unique(tx.events, (e) => e.id)
  const prefix = tx.blockHash + '-' + ref.extrinsicIndex + '-'
  check(events.length && events.every((e, i) => e.id === prefix + i), 'Incomplete transaction events')
  one(
    matching(events, success ? 'system.ExtrinsicSuccess' : 'system.ExtrinsicFailed'),
    'Missing dispatch result',
  )
  if (ref.event) {
    const e = events[ref.eventIndex]
    check(
      e && e.section + '.' + e.method === ref.event && e.data.channelId === ref.data.channelId,
      'Channel event mismatch',
    )
  }
  const paid = one(
    matching(events, 'transactionPayment.TransactionFeePaid'),
    'Fee payer unverified',
  ).data
  check(validAddress(paid.who), 'Invalid fee payer')
  // The event reports the final amount including any tip.
  return { events, payer: paid.who, fee: raw(paid.actualFee), tx }
}
export function feeFor(r, w) {
  return r.payer === w ? r.fee : 0n
}
const methods =
  /^(?:openChannel\w*|forceOpen\w*|expireForceOpen|timeout|settle|forceSettle|finalize|topUpEscrow|forceAck|submitToplocEvidence|registerSessionEvidence)$/
export function inference(tx) {
  return tx.section === 'computeChannel' && methods.test(tx.method)
}
export function failed(tx, wallet, spec) {
  check(inference(tx) && !tx.success, 'Unsupported failure')
  const index = Number(tx.events[0].id.split('-')[1])
  const r = receipt(
    tx,
    {
      extrinsicHash: tx.hash,
      blockHash: tx.blockHash,
      blockNumber: tx.blockNumber,
      extrinsicIndex: index,
    },
    false,
  )
  check(!matching(r.events, 'computeChannel.ChannelOpened').length, 'Ambiguous failed attempt')
  return {
    id: tx.hash,
    kind: r.payer === wallet ? 'failed' : 'external',
    status: 'Failed ' + tx.method,
    fees: feeFor(r, wallet),
    block: tx.blockNumber,
    time: tx.timestamp,
    spec,
    payer: r.payer,
    txs: [tx.hash],
    finalized: true,
    walletFunded: r.payer === wallet,
  }
}

export function channel(c, refs, receipts, state) {
  const { agent: w, channelId: id } = c
  check(
    c.observationHead === 'finalized' &&
      refs.every((x) => x.data.channelId === id && x.observationHead === 'finalized'),
    'Missing finalized events',
  )
  const opened = one(
    refs.filter((e) => e.event === 'computeChannel.ChannelOpened'),
    'Opening missing',
  )
  const open = receipts.get(opened.extrinsicHash)
  const d = open.events[opened.eventIndex].data
  check(
    opened.blockNumber === c.openedBlock &&
      d.agent === w &&
      d.miner === c.miner &&
      raw(d.escrow) === raw(c.escrow),
    'Opening mismatch',
  )
  const locked = raw(d.escrow)
  const transfers = matching(open.events, 'balances.Transfer').filter(
    (e) => raw(e.data.amount) === locked,
  )
  const funding = one(transfers, 'Funding unverified').data
  check(validAddress(funding.from) && validAddress(funding.to), 'Funding address missing')
  const txs = [...receipts.keys()]
  const fees = [...receipts.values()].reduce((s, x) => s + feeFor(x, w), 0n)
  const row = {
    id,
    txs,
    model: c.modelHash || d.measuredRoot,
    precision: open.tx.params?.[0]?.precision,
    opened: c.openedBlock,
    openHash: opened.blockHash,
    openTime: open.tx.timestamp,
    block: c.statusBlockNumber,
    time: c.updatedAt,
    openSpec: state.openSpec,
    spec: state.spec,
    profile: matching(open.events, 'computeChannel.ChannelFeeProfilePinned')[0]?.data.profile,
    market: c.marketKind,
    original: locked,
    payer: funding.from,
    openingFee: feeFor(open, w),
    fees,
    paidFees: [...receipts.values()]
      .filter((r) => r.payer === w)
      .map((r) => ({ hash: r.tx.hash, block: r.tx.blockNumber, amount: r.fee })),
    status: c.status,
  }
  row.walletFunded = funding.from === w
  if (!row.walletFunded) return { ...row, kind: 'external', status: 'Externally funded' }
  for (const r of receipts.values()) {
    // The RPC decoder isolates a completed settlement within a miner-paid batch.
    if (r.settlementScope && r.payer !== w) continue
    const shared = r.events.some(
      (e) => e.section === 'computeChannel' && e.data.channelId && e.data.channelId !== id,
    )
    if (r.tx.section === 'computeChannel' && !shared) continue
    const auxiliary = refs
      .filter((e) => e.extrinsicHash === r.tx.hash)
      .every((e) =>
        /CapacityReservationDropped|CalibrationSnapshotted|SessionEvidenceRegistered|ToplocEvidenceSubmitted/.test(
          e.event,
        ),
      )
    if (auxiliary && r.payer !== w) continue
    const calls = r.tx.params?.[0]
    check(
      !shared &&
        r.tx.section === 'utility' &&
        r.tx.method === 'batchAll' &&
        Array.isArray(calls) &&
        calls.every(
          (x) =>
            x.section === 'computeChannel' &&
            x.args.channel_id === id &&
            ['submitToplocEvidence', 'settle'].includes(x.method),
        ),
      'Shared or wrapped transaction',
    )
  }
  check(
    !refs.some((e) => /topup|topped|increased|penalty|slashed/i.test(e.event)),
    'Modified escrow or penalty',
  )
  if (['open', 'pendingack', 'pending_ack'].includes(c.status) && c.paymentStatus === 'LOCKED')
    return { ...row, kind: 'pending', pending: locked, status: 'Pending' }
  const close = one(
    refs.filter((e) =>
      [
        'computeChannel.Settled',
        'computeChannel.TimedOutRefunded',
        'computeChannel.ForceOpenExpired',
      ].includes(e.event),
    ),
    'Unsupported close',
  )
  const end = receipts.get(close.extrinsicHash)
  const data = end.events[close.eventIndex].data
  check(close.blockNumber === c.statusBlockNumber, 'Close mismatch')
  row.block = close.blockNumber
  row.time = end.tx.timestamp
  row.finalized = true
  row.closeFee = feeFor(end, w)
  const scoped = end.settlementScope?.events ?? end.events
  const outgoing = matching(scoped, 'balances.Transfer').filter((e) => e.data.from === funding.to)
  const returned = outgoing.filter((e) => e.data.to === w).reduce((s, e) => s + raw(e.data.amount), 0n)
  check(returned <= locked && w !== c.miner, 'Ambiguous refund')
  row.escrow = locked - returned
  row.returned = returned
  if (close.event.endsWith('TimedOutRefunded') || close.event.endsWith('ForceOpenExpired')) {
    check(
      returned === raw(data.refunded) && returned === raw(c.refunded) && returned === locked,
      'Refund mismatch',
    )
    check(
      !matching(end.events, 'ledger.Issued').some(
        (e) => e.data.instrument === AGENT && e.data.beneficiary === w,
      ),
      'Unexpected refund issuance',
    )
    return { ...row, kind: 'refund', status: 'Refunded', vouchers: 0n }
  }
  check(
    c.settlement?.extrinsicHash === end.tx.hash &&
      c.settlement.eventIndex === close.eventIndex &&
      c.settlement.extrinsicIndex === close.extrinsicIndex &&
      c.settlement.blockNumber === close.blockNumber &&
      c.settlement.blockHash === close.blockHash,
    'Settlement mismatch',
  )
  row.work = raw(data.aggregateGn)
  row.miner = raw(data.minerPaid)
  check(row.work === raw(c.aggregateGn) && row.miner === raw(c.minerPaid), 'Settlement amounts differ')
  const paid = outgoing.filter((e) => e.data.to === c.miner).reduce((s, e) => s + raw(e.data.amount), 0n)
  const audit = matching(scoped, 'computeChannel.AuditFeeEarmarked').reduce(
    (s, e) => s + raw(e.data.amount),
    0n,
  )
  check(
    row.miner === paid &&
      locked === outgoing.reduce((s, e) => s + raw(e.data.amount), 0n) + audit + raw(data.burned),
    'Escrow flow incomplete',
  )
  const issues = matching(scoped, 'ledger.Issued').filter(
    (e) => e.data.instrument === AGENT && e.data.beneficiary === w,
  )
  if (issues.length === 1) {
    row.vouchers = raw(issues[0].data.units)
    row.issuance = {
      tx: end.tx.hash,
      extrinsicIndex: close.extrinsicIndex,
      eventIndex: end.events.indexOf(issues[0]),
    }
  }
  const nested =
    end.tx.method === 'batchAll' && !end.settlementScope
      ? end.tx.params[0].find((x) => x.method === 'settle')
      : null
  const coop =
    data.cooperative === true &&
    c.cooperative === true &&
    (end.tx.method === 'settle' || !!nested || !!end.settlementScope) &&
    raw(data.burned) === 0n &&
    returned === 0n
  if (coop && validHash(c.modelHash) && open.tx.params?.[0]?.modelHash === c.modelHash) {
    try {
      const turns = end.settlementScope?.turns ?? nested?.args.verified_turns ?? end.tx.params?.[6]
      Object.assign(row, tariff(row, state.storage, turns))
    } catch {
      /* Malformed historical terms cannot establish a premium. */
    }
  }
  return {
    ...row,
    kind: 'settled',
    status: coop ? 'Cooperative' : data.cooperative === false ? 'Forced' : 'Other settlement',
    cooperative: coop,
  }
}
