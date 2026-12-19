import { accountId, check, storageKeys, raw, validHash } from './chain.js'
import { spec, specAt, hashAt } from './provider.js'

// Runtime 1014057 metadata. Re-verify layout and recovery rules on any upgrade.
const CLOCK = '0xd39f9508314957b74c787c4abb8c95bb2f811fa84d1f4ed0119744d547da04f1'
const GLOBAL_PAUSE = '0xd59e920472e662e0970602a893d489c0b85315461fe80879b1cb3cf51c729728'
const CHANNEL_PAUSE =
  '0xd59e920472e662e0970602a893d489c09ed2e3bdb0c31197d4a2853dea92dc1e227dc1b78a09dc4c4a31206589ac6d8638436f6d707574654368616e6e656c'
const stateKeys = (id) =>
  storageKeys(id, [
    '7759ccc18de172078306ca5973251a7b', // Channels
    '6ad0691af7b285f7855961737137ac7c', // Disputes
    '3c7efdf5477568305929eaf83ff104d2', // SettledTurns
  ])
const u128 = (buf, i) => buf.readBigUInt64LE(i) + (buf.readBigUInt64LE(i + 8) << 64n)
const unknown = (c, reason) => ({ id: c.channelId, status: 'Unknown', reason })

export function assess(c, w, state) {
  try {
    const { version, clock, hex, paused, dispute, turns } = state
    check(version === 1014057, 'Unsupported recovery runtime')
    check(/^0x(?:[0-9a-f]{2})+$/.test(hex), 'Missing channel state')
    const b = Buffer.from(hex.slice(2), 'hex')
    check(b.length >= 256 && b[128] <= 5, 'Unsupported channel encoding')
    check(
      c.observationHead === 'finalized' &&
        c.agent === w &&
        accountId(w) &&
        b.subarray(0, 32).equals(accountId(w)),
      'Refund beneficiary not confirmed',
    )
    check(accountId(c.miner) && b.subarray(32, 64).equals(accountId(c.miner)), 'Miner mismatch')
    const id = c.channelId,
      tag = b[237]
    if (tag === 2) {
      check(
        c.status === 'settled' || c.paymentStatus === 'REFUNDED',
        'Closed state conflicts with index',
      )
      return { id, status: c.paymentStatus === 'REFUNDED' ? 'Refunded' : 'Spent' }
    }
    check(
      c.marketKind === 'spot' && c.paymentStatus === 'LOCKED' && [0, 3].includes(tag),
      'Unsupported recovery path',
    )
    check(
      validHash(c.modelHash) && c.modelHash === '0x' + b.subarray(64, 96).toString('hex'),
      'Model mismatch',
    )
    const gross = u128(b, 193)
    check(gross > 0n && gross === raw(c.escrow), 'Unverified escrow balance')
    // Open has no enum payload, PendingAck carries its own u32 deadline.
    const tail = tag === 3 ? 242 : 238
    check(
      b[tail] === 0 &&
        [0, 1].includes(b[tail + 1]) &&
        b.length === tail + 18 + 32 * b[tail + 1] &&
        u128(b, b.length - 16) === 0n &&
        turns === null &&
        dispute === null,
      'Work, dispute or settlement status uncertain',
    )
    const opened = b.readUInt32LE(229)
    const deadline = tag === 3 ? b.readUInt32LE(238) : opened + b.readUInt32LE(213)
    check(
      Number.isSafeInteger(clock) &&
        clock >= opened &&
        opened > 0 &&
        deadline > opened &&
        deadline <= 0xffffffff,
      'Invalid finalized recovery clock',
    )
    const action = tag === 3 ? 'expireForceOpen' : 'timeout'
    if (clock < deadline) return { id, status: 'Still locked', gross, deadline, action }
    check(clock > deadline, 'At deadline. Await a later finalized block.')
    check(paused === false, 'Recovery pause status uncertain')
    return { id, status: 'Available to reclaim', gross, deadline, action }
  } catch (e) {
    return unknown(c, e.message)
  }
}

// SCALE RuntimeDispatchInfo = two compact weight fields, dispatch class, u128 fee.
export function decodeFee(hex) {
  if (!/^0x(?:[0-9a-f]{2})+$/.test(hex)) return null
  const b = Buffer.from(hex.slice(2), 'hex')
  let i = 0
  for (let j = 0; j < 2; j++) {
    if (i >= b.length) return null
    const mode = b[i] & 3
    i += mode === 3 ? 5 + (b[i] >> 2) : 1 << mode
  }
  if (i + 17 !== b.length || b[i] > 2) return null
  const fee = u128(b, i + 1)
  return fee > 0n ? fee : null
}
export async function recoverySnapshot(p, channels, w, head) {
  if (!channels.length) return []
  const keys = channels.flatMap((c) => stateKeys(c.channelId))
  try {
    const [version, result] = await p.batch(specAt(head.hash), [
      'state_queryStorageAt',
      [CLOCK, GLOBAL_PAUSE, CHANNEL_PAUSE, ...keys],
      head.hash,
    ])
    check(result?.length === 1 && result[0].block === head.hash, 'Finalized recovery state missing')
    const values = new Map(result[0].changes)
    const encoded = values.get(CLOCK)
    check(/^0x[0-9a-f]{72}$/.test(encoded), 'Finality clock missing')
    const clock = Buffer.from(encoded.slice(2, 10), 'hex').readUInt32LE()
    const [canonical] = await p.batch(hashAt(clock))
    check(
      clock > 0 && clock <= head.block && canonical === '0x' + encoded.slice(10),
      'Finality clock not canonical',
    )
    const paused = values.get(GLOBAL_PAUSE) !== null || values.get(CHANNEL_PAUSE) !== null
    const rows = channels.map((c) => {
      const [hex, dispute, turns] = stateKeys(c.channelId).map((k) => values.get(k))
      if (c.statusBlockNumber > head.block) return unknown(c, 'Channel changed after snapshot')
      return assess(c, w, { version: spec(version), clock, paused, hex, dispute, turns })
    })
    const eligible = rows.filter((r) => r.status === 'Available to reclaim')
    if (eligible.length) {
      // Read-only fee query for a 139-byte representative transaction. No extrinsic is signed or submitted.
      const fees = await p
        .batch(
          ...eligible.map((r) => [
            'state_call',
            'TransactionPaymentCallApi_query_call_info',
            (r.action === 'timeout' ? '0x6705' : '0x670b') + r.id.slice(2) + '8b000000',
            head.hash,
          ]),
        )
        .catch(() => [])
      eligible.forEach((r, i) => {
        r.fee = decodeFee(fees[i])
        r.net = r.fee == null ? null : r.gross - r.fee
      })
    }
    return rows
  } catch (e) {
    return channels.map((c) => unknown(c, e.message))
  }
}
