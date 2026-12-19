import { CHANGE, START_BLOCK } from './formula.js'
const sum = (rows, key) => rows.reduce((n, r) => n + BigInt(r[key]), 0n)

// The upgrade split spans every loaded page, independently of the 24-hour comparison.
export function premiumPeriod(row) {
  if (row.kind !== 'settled' || row.walletFunded !== true) return null
  if (!row.finalized || !Number.isSafeInteger(row.block) || row.block <= 0) return 'unknown'
  if (row.block === CHANGE) return 'transition'
  return row.block < CHANGE ? 'before' : 'after'
}

export function premiumSplit(rows) {
  const groups = { before: [], after: [], transition: [], unknown: [] }
  for (const row of rows) {
    const period = premiumPeriod(row)
    if (period) groups[period].push(row)
  }
  const periods = {}
  for (const [period, settlements] of Object.entries(groups)) {
    const priced = settlements.filter(
      (r) => r.cooperative === true && r.premium != null && r.tariff != null && r.escrow != null,
    )
    // Join by settlement, never by amount. Check the cap only for the
    // interpretation and projections, never to select on-chain issuance.
    const matched = period === 'after' ? priced.filter((r) => r.vouchers != null) : []
    const reconciled =
      matched.length > 0 &&
      matched.every((r) => {
        const spend = BigInt(r.escrow)
        const tariff = BigInt(r.tariff)
        return r.spec === 1014057 && BigInt(r.vouchers) === (spend < tariff ? spend : tariff)
      })
    const escrow = priced.length ? sum(priced, 'escrow') : null
    const premium = priced.length ? sum(priced, 'premium') : null
    periods[period] = {
      count: settlements.length,
      priced: priced.length,
      escrow,
      premium,
      tariff: priced.length ? sum(priced, 'tariff') : null,
      shareBps: escrow > 0n ? (premium * 10000n + escrow / 2n) / escrow : null,
      matched: matched.length,
      noExtra: reconciled ? sum(matched, 'premium') : null,
      matchedPremium: matched.length ? sum(matched, 'premium') : null,
      matchedEscrow: matched.length ? sum(matched, 'escrow') : null,
      matchedTariff: matched.length ? sum(matched, 'tariff') : null,
      vouchers: matched.length ? sum(matched, 'vouchers') : null,
      receipts: priced.sort((a, b) =>
        BigInt(a.premium) > BigInt(b.premium) ? -1 : BigInt(a.premium) < BigInt(b.premium) ? 1 : 0,
      ),
    }
  }
  return periods
}

// A fixed-budget illustration only. Never used for actual ledger balances or historical issuance.
export function voucherScenario(after, percent) {
  if (!Number.isInteger(percent) || percent < 0 || percent > 100) return null
  const { matchedTariff, matchedEscrow, vouchers, noExtra } = after
  if (
    matchedTariff == null ||
    matchedTariff <= 0n ||
    vouchers == null ||
    vouchers <= 0n ||
    matchedEscrow == null ||
    noExtra == null ||
    noExtra <= 0n ||
    matchedTariff + noExtra !== matchedEscrow
  )
    return null
  const shifted = (noExtra * BigInt(percent)) / 100n
  function project(cost) {
    // Use the totals directly so the displayed rate never introduces a rounding error.
    const additional = (shifted * vouchers) / cost
    return { rate: ratio(vouchers, cost), additional, total: vouchers + additional }
  }
  return { shifted, current: project(matchedEscrow), tariff: project(matchedTariff) }
}

export function ratio(v, s) {
  if (v == null || !s) return null
  const scale = 10n ** 18n
  return (v * scale + s / 2n) / s
}
function metrics(rows, complete) {
  const settled = rows.filter((r) => r.kind === 'settled')
  const priced = settled.filter((r) => r.premium != null)
  const issued = settled.filter((r) => r.vouchers != null)
  const vouchers = issued.length
    ? sum(issued, 'vouchers')
    : !settled.length && rows.some((r) => r.kind === 'refund' && r.vouchers != null)
      ? 0n
      : null
  const escrow = rows.length
    ? sum(
        rows.filter((r) => r.kind !== 'failed'),
        'escrow',
      )
    : null
  const fees = rows.length ? sum(rows, 'fees') : null
  const spent = rows.length ? escrow + fees : null
  return {
    count: rows.length,
    settled: settled.length,
    priced: priced.length,
    issued: issued.length,
    vouchers,
    spent,
    escrow,
    fees,
    ratio: complete && issued.length === settled.length ? ratio(vouchers, spent) : null,
    premium: priced.length ? sum(priced, 'premium') : null,
    first: rows.length ? Math.min(...rows.map((r) => r.time)) : null,
    last: rows.length ? Math.max(...rows.map((r) => r.time)) : null,
  }
}

export function recoveryTotals(pages, complete) {
  const byId = new Map()
  for (const page of pages) {
    for (const r of page.recovery ?? []) {
      if (byId.has(r.id)) complete = false
      byId.set(r.id, r)
    }
  }
  const states = [...byId.values()]
  const available = states.filter((r) => r.status === 'Available to reclaim')
  const locked = states.filter((r) => r.status === 'Still locked')
  const unknown = states.filter((r) => r.status === 'Unknown')
  const covered =
    complete && !unknown.length && states.length === pages.reduce((n, p) => n + p.channelCount, 0)
  const quoted =
    covered && available.length > 0 && available.every((r) => r.fee != null && r.net != null)
  return {
    states,
    covered,
    byId,
    available,
    unknown,
    locked,
    gross: covered ? sum(available, 'gross') : null,
    fees: quoted ? sum(available, 'fee') : null,
    net: quoted ? sum(available, 'net') : null,
    stillLocked: covered ? sum(locked, 'gross') : null,
  }
}

export function report(pages, since = 0) {
  const rowsById = new Map(),
    attempts = new Set(),
    joined = new Set(),
    errors = []
  for (const page of pages) {
    errors.push(...page.errors)
    for (const a of page.attempts) attempts.add(a)
    for (const r of page.rows) {
      if (rowsById.has(r.id)) errors.push('History shifted between pages. Run a fresh check.')
      rowsById.set(r.id, r)
      for (const hash of r.txs || []) joined.add(hash)
    }
  }
  const all = [...rowsById.values()]
  const unresolved = [...attempts].filter((h) => !joined.has(h))
  if (unresolved.length)
    errors.push(unresolved.length + ' wallet calls still need matching channel receipts.')
  const more = !!pages.at(-1).next
  const start = Math.max(START_BLOCK, since + 1)
  const rows = all
    .filter(
      (r) =>
        r.kind === 'missing' ||
        r.block >= start ||
        (r.kind === 'pending' && r.paidFees?.some((f) => f.block >= start)),
    )
    .map((r) => {
      if (r.kind !== 'pending' || !r.paidFees) return r
      const fees = sum(
        r.paidFees.filter((f) => f.block >= start),
        'amount',
      )
      return { ...r, fees }
    })
    .sort((a, b) => b.time - a.time)
  const verified = rows.filter((r) => r.kind !== 'missing')
  const blocks = verified.flatMap((r) =>
    [r.opened, r.block, ...(r.paidFees || []).map((f) => f.block)].filter((n) => n >= start),
  )
  const cost = rows.filter((r) => ['settled', 'failed', 'refund'].includes(r.kind))
  const pending = rows.filter((r) => r.kind === 'pending')
  const failed = cost.filter((r) => r.kind === 'failed')
  const regime = (r) => (r.block === CHANGE ? 'Mixed block' : r.spec)
  const specs = [...new Set(cost.map(regime))]
  const total = pages[0].total
  if (!more && total != null && total !== pages.reduce((n, p) => n + p.channelCount, 0))
    errors.push('Channel total differs from the loaded index.')
  if (cost.some((r) => !r.spec)) errors.push('Voucher runtime unavailable.')
  if (cost.some((r) => r.kind === 'settled' && r.vouchers == null))
    errors.push('Agent issuance missing for one or more settlements.')
  const incomplete = more || errors.length > 0 || pages.some((p) => p.partial && !p.next)
  const recovery = recoveryTotals(pages, !incomplete)
  const unpriced = cost.some((r) => r.cooperative && r.tariff == null)
  if (recovery.unknown.length)
    errors.push(recovery.unknown.length + ' channels have unverified recovery state.')
  else if (!incomplete && !recovery.covered && pages.some((p) => p.head?.hash || p.recovery))
    errors.push('Finalized recovery coverage is incomplete.')
  const complete = !incomplete && !errors.length && !unpriced
  const groups = specs.map((spec) => ({
    spec,
    ...metrics(
      cost.filter((r) => regime(r) === spec),
      complete && Number.isSafeInteger(spec),
    ),
  }))
  const m = metrics(cost, complete && groups.length === 1 && Number.isSafeInteger(specs[0]))
  const pendingFees = pending.length ? sum(pending, 'fees') : null
  return {
    ...m,
    recovery,
    refunded: cost.some((r) => r.kind === 'refund')
      ? sum(
          cost.filter((r) => r.kind === 'refund'),
          'returned',
        )
      : null,
    networkFees: m.fees == null ? pendingFees : m.fees + (pendingFees ?? 0n),
    premiums: premiumSplit(rows),
    rows,
    groups,
    total,
    more,
    complete,
    errors,
    verified: verified.length,
    partial: !complete,
    head: pages[0].head,
    range: blocks.length ? [Math.min(...blocks), Math.max(...blocks)] : null,
    channels: pages.reduce((s, p) => s + p.channelCount, 0),
    txs: pages.reduce((s, p) => s + p.transactionCount, 0),
    pending: pending.length ? sum(pending, 'pending') : null,
    pendingFees,
    paid: m.spent == null ? pendingFees : m.spent + (pendingFees ?? 0n),
    failed: failed.length ? sum(failed, 'fees') : null,
  }
}

export function needsReceipt(row) {
  return (
    row.kind === 'missing' ||
    !row.spec ||
    (row.kind === 'settled' && (row.vouchers == null || (row.cooperative && row.tariff == null)))
  )
}

// A single action follows advancing cursors only. Page retries reuse verified
// rows, and both indexes stay pinned to the first finalized block.
export async function scanPages(pages, index, request, publish, signal) {
  const firstOffset = index ? (pages[index - 1].next.channels?.offset ?? 0) : 0
  const endOffset = firstOffset + 50 - (firstOffset % 50)
  let retries = 0
  for (let step = 0; step < 5; step++, index++) {
    if (index && !pages[index - 1].next) break

    async function read(retryingIndex = false) {
      signal.throwIfAborted()
      const old = pages[index]
      const cursor = index ? pages[index - 1].next : old && { head: old.head }
      const cached = old?.rows
        .filter((r) => !needsReceipt(r))
        .map((r) => r.id)
        .slice(0, 62)
      const data = await request({ index, cursor, cached })
      signal.throwIfAborted()
      if (pages.length && (data.genesis !== pages[0].genesis || data.head.hash !== pages[0].head.hash))
        throw Error('Snapshot changed. Restart the check.')
      if (data.errors.some((e) => e.includes('History moved')))
        throw Error('History moved. Start a fresh check.')
      if (retryingIndex && data.errors.some((e) => /^(Channel|Account) page · Provider /.test(e)))
        return old
      const part = old ? mergeRetry(old, data) : data
      if (part.next) {
        if (part.next.head.hash !== part.head.hash || !['channels', 'txs'].some((k) => part.next[k]))
          throw Error('Invalid continuation. Restart the check.')
        for (const kind of ['channels', 'txs']) {
          const next = part.next[kind]
          if (
            next &&
            (cursor?.[kind] === null ||
              !Number.isSafeInteger(next.offset) ||
              next.offset <= (cursor?.[kind]?.offset ?? 0))
          )
            throw Error('History did not advance. Restart the check.')
        }
      }
      if (old && JSON.stringify(old.next) === JSON.stringify(part.next)) pages[index] = part
      else pages.splice(index, pages.length - index, part)
      publish(index, !!old)
      return part
    }

    let part = await read()
    // Retry transient index loss before following a cursor that omits that index.
    while (retries < 2 && part.errors.some((e) => /^(Channel|Account) page · Provider /.test(e))) {
      retries++
      part = await read(true)
    }
    if (part.errors.some((e) => e.startsWith('Channel page'))) break
    if (!part.next || index !== pages.length - 1 || part.next.channels?.offset >= endOffset) break
  }
}

// Rotate through unresolved pages so a persistent gap cannot block older activity.
export function scanGaps(pages, summary, lastRetry = -1) {
  if (!summary.partial) return null
  const targets = []
  const missing = new Set()
  const labels = []
  if (pages.some((p) => p.errors.some((e) => e.startsWith('Channel page'))))
    labels.push('Channel index unavailable')
  if (pages.some((p) => p.errors.some((e) => e.startsWith('Account page'))))
    labels.push('Account history unavailable')
  pages.forEach((page, index) => {
    const receipts = page.rows.filter(needsReceipt)
    for (const r of receipts) missing.add(r.id)
    if (receipts.length || page.errors.length || page.recovery?.some((r) => r.status === 'Unknown'))
      targets.push(index)
  })
  if (missing.size)
    labels.push(missing.size + (missing.size === 1 ? ' missing receipt' : ' missing receipts'))
  if (summary.recovery.unknown.length) labels.push('Escrow status incomplete')
  if (summary.more) {
    targets.push(pages.length)
    const remaining = summary.total - summary.channels
    labels.push(
      remaining > 0
        ? remaining + (remaining === 1 ? ' more channel' : ' more channels')
        : 'Older activity remaining',
    )
  }
  return {
    label: labels.join(' · ') || 'Incomplete history',
    // A gap without a retriable page (e.g. index drift) needs a fresh scan.
    index: targets.find((index) => index > lastRetry) ?? targets[0] ?? null,
  }
}

export function mergeRetry(page, fresh) {
  if (page.head.hash !== fresh.head.hash) throw Error('Snapshot changed. Restart the check.')
  const old = new Map(page.rows.map((r) => [r.id, r]))
  if (fresh.errors.some((s) => /^(Channel|Account) page/.test(s)))
    throw Error('The index is still unavailable or changed. Retry or start a new check.')
  const rows = fresh.rows.map((r) => {
    const prior = old.get(r.id)
    if (
      prior &&
      prior.kind !== 'missing' &&
      (r.kind === 'missing' || (prior.tariff != null && r.tariff == null))
    )
      return prior
    return r
  })
  for (const id of fresh.reused) {
    if (!old.has(id)) throw Error('History moved. Start a new check.')
    rows.push(old.get(id))
  }
  const resolved = rows.filter((r) => r.kind !== 'missing').map((r) => r.id.slice(0, 10) + ' · ')
  return { ...fresh, rows, errors: fresh.errors.filter((s) => !resolved.some((id) => s.startsWith(id))) }
}
