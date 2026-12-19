// Symmetric outer endpoints included. Both windows omit the mixed upgrade block.
// Timestamp.Now for the pinned genesis at #1129903 is exactly midnight.
export const START_BLOCK = 1129903
export const START_TIME = Date.parse('2026-12-09T00:00:00Z')
export const CHANGE = 1497059
export const AT = Date.parse('2026-12-16T15:36:51Z')
const DAY = 86400000
export const windows = [
  { label: 'Before', from: 1455297, to: CHANGE - 1, start: AT - DAY, end: AT, spec: 1014049 },
  { label: 'After', from: CHANGE + 1, to: 1542956, start: AT, end: AT + DAY, spec: 1014057 },
]
export const MIN_PAIRS = 3

export function classify(r) {
  if (r.kind === 'external' || r.walletFunded === false || r.kind === 'pending') return 'excluded'
  if (!r.finalized || !Number.isSafeInteger(r.block) || r.block <= 0) return 'unknown'
  if (r.block === CHANGE) return 'transition'
  if (!['settled', 'failed', 'refund'].includes(r.kind) || r.walletFunded !== true) return 'unknown'
  const w = windows.find((x) => x.from <= r.block && r.block <= x.to)
  if (!w) return 'outside'
  if (!Number.isSafeInteger(r.time) || r.time < w.start || r.time > w.end || r.spec !== w.spec)
    return 'unknown'
  return w.label
}

function costKnown(r) {
  if (r.fees == null) return false
  if (r.kind === 'failed') return true
  return (
    r.openingFee != null &&
    r.opened > 0 &&
    r.opened <= r.block &&
    r.escrow != null &&
    BigInt(r.fees) >= BigInt(r.openingFee)
  )
}
function period(w, all, covered) {
  const settlements = all.filter((r) => r.kind === 'settled')
  const issues = settlements.filter((r) => r.vouchers != null)
  const known = all.filter(costKnown)
  const valid = covered && known.length === all.length && issues.length === settlements.length
  const spent = known.length
    ? known.reduce((s, r) => s + (r.kind === 'settled' ? BigInt(r.escrow) : 0n) + BigInt(r.fees), 0n)
    : null
  const vouchers = issues.length ? issues.reduce((s, r) => s + BigInt(r.vouchers), 0n) : null
  return {
    ...w,
    settlements,
    valid,
    spent,
    vouchers,
    issues: issues.length,
    failures: all.filter((r) => r.kind === 'failed').length,
    refunds: all.filter((r) => r.kind === 'refund').length,
    known: known.length,
    count: all.length,
    ratio: valid && spent > 0n && vouchers != null ? (vouchers * 10n ** 18n + spent / 2n) / spent : null,
  }
}

// One-to-one pairing in increasing work order, within each exact model/precision/close type.
export function match(before, after) {
  const sort = (rows) =>
    rows
      .filter(
        (r) =>
          r.model &&
          r.precision &&
          r.work != null &&
          BigInt(r.work) > 0n &&
          ['Cooperative', 'Forced'].includes(r.status),
      )
      .sort((a, b) =>
        BigInt(a.work) < BigInt(b.work)
          ? -1
          : BigInt(a.work) > BigInt(b.work)
            ? 1
            : a.id.localeCompare(b.id),
      )
  const pool = sort(after),
    pairs = []
  for (const a of sort(before)) {
    const work = BigInt(a.work)
    const i = pool.findIndex(
      (b) =>
        a.model === b.model &&
        a.precision === b.precision &&
        a.status === b.status &&
        BigInt(b.work) * 5n >= work * 4n &&
        BigInt(b.work) * 5n <= work * 6n,
    )
    if (i >= 0) pairs.push([a, pool.splice(i, 1)[0]])
  }
  return pairs
}
export function formula(m) {
  const classes = m.rows.map((r) => [r, classify(r)])
  const select = (label) => classes.filter(([, c]) => c === label).map(([r]) => r)
  const unknown = select('unknown')
  const periods = windows.map((w) =>
    period(w, select(w.label), m.complete && !unknown.length && m.head.block >= w.to),
  )
  const [before, after] = periods
  const pairs = match(before.settlements, after.settlements)
  const subset = pairs.length !== before.settlements.length || pairs.length !== after.settlements.length
  // Do not spread failed or refund costs arbitrarily across a subset of models.
  const unallocated = subset && periods.some((p) => p.failures || p.refunds)
  let comparison = null,
    basisPoints = null
  if (periods.every((p) => p.valid && p.ratio != null) && pairs.length >= MIN_PAIRS && !unallocated) {
    comparison = subset
      ? windows.map((w, i) =>
          period(
            w,
            pairs.map((pair) => pair[i]),
            true,
          ),
        )
      : periods
    const [a, b] = comparison
    if (a.spent > 0n && b.spent > 0n && a.vouchers > 0n) {
      const divisor = a.vouchers * b.spent
      const n = (b.vouchers * a.spent - divisor) * 10000n
      basisPoints = (n < 0n ? -1n : 1n) * (((n < 0n ? -n : n) + divisor / 2n) / divisor)
    }
  }
  return {
    periods,
    comparison,
    basisPoints,
    pairs: pairs.length,
    subset,
    unallocated,
    unknown,
    transition: select('transition').length,
  }
}
