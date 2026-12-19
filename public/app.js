import { report, scanPages, scanGaps, premiumPeriod, voucherScenario } from './report.js'
import { formula, MIN_PAIRS, CHANGE } from './formula.js'
const $ = (id) => document.getElementById(id)
const escape = (s) =>
  String(s ?? '—')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
const short = (v) => (v ? escape(v.slice(0, 8) + '…' + v.slice(-5)) : '—')
const date = (t) =>
  Number.isSafeInteger(t) && Number.isFinite(new Date(t).getTime())
    ? new Date(t).toISOString().slice(0, 10)
    : '—'
const small = (s) => '<small>' + s + '</small>'
function amount(v, places = 8) {
  if (v == null) return '—'
  const n = BigInt(v)
  if (n < 0n) return '−' + amount(-n, places)
  const d = 10n ** BigInt(18 - places)
  const rounded = (n + d / 2n) / d
  if (rounded === 0n && n > 0n) return '&lt;0.' + '0'.repeat(places - 1) + '1'
  const scale = 10n ** BigInt(places)
  const fraction = String(rounded % scale)
    .padStart(places, '0')
    .replace(/0+$/, '')
  return String(rounded / scale) + (fraction ? '.' + fraction : '')
}
const fmt = (v, p) =>
  v == null ? '—' : '<span title="' + amount(v, 18) + '">' + amount(v, p) + '</span>'
const efficiency = (r) => (r.ratio == null ? 'Unavailable' : fmt(r.ratio, 8))
function issuedAmount(row, exact = false) {
  const amount = fmt(row.vouchers, exact ? 18 : 8)
  const mint = row.issuance
  if (!mint || !/^0x[0-9a-f]{64}$/.test(mint.tx)) return amount
  return `${amount}<small><a href="https://testnet.flopscan.io/transactions/${mint.tx}" target="_blank" rel="noopener">ledger.Issued · ${Number(mint.extrinsicIndex)}-${Number(mint.eventIndex)} ↗</a></small>`
}
const line = (label, n) => '<div class="line"><span>' + label + '</span><b>' + fmt(n) + '</b></div>'
const card = (title, value, note) =>
  '<div class="card">' + title + '<b>' + value + '</b>' + small(note) + '</div>'
function table(columns, rows) {
  return (
    '<div class="scroll"><table><thead><tr>' +
    columns.map((x) => '<th>' + x + '</th>').join('') +
    '</tr></thead><tbody>' +
    rows.map((row) => '<tr>' + row.map((x) => '<td>' + x + '</td>').join('') + '</tr>').join('') +
    '</tbody></table></div>'
  )
}
function driver(m) {
  if (m.fees == null) return 'No verified closed or failed attempts in this selection.'
  if (m.fees === m.escrow) return 'Network fees and consumed escrow are equal.'
  const fees = m.fees > m.escrow
  return (
    (fees ? 'Network fees account for ' : 'Consumed escrow accounts for ') +
    fmt(fees ? m.fees : m.escrow) +
    ' of the ' +
    fmt(m.spent) +
    ' FLOP attributable to completed and failed attempts.'
  )
}
function recoveryPanel(m) {
  const r = m.recovery
  const active = r.states.filter((s) => !['Spent', 'Refunded'].includes(s.status))
  const costly = r.available.some((s) => s.net != null && BigInt(s.net) < 0n)
  const now = new Date(m.head.time).toISOString().replace('T', ' ').slice(0, 19)
  const details = active.length
    ? table(
        ['Channel', 'State', 'Deadline', 'Gross FLOP', 'Est. fee', 'Est. net FLOP'],
        active.map((s) => [
          '<a target="_blank" rel="noopener" href="https://testnet.flopscan.io/channels/' +
            encodeURIComponent(s.id) +
            '">' +
            short(s.id) +
            ' ↗</a>',
          escape(s.status) + small(escape(s.reason || s.action)),
          s.deadline ? '#' + s.deadline : '—',
          fmt(s.gross),
          fmt(s.fee),
          s.net != null && BigInt(s.net) < 0n
            ? '<span class="warn">' + fmt(s.net) + '</span>'
            : fmt(s.net),
        ]),
      )
    : ''
  return `<section class="box recovery">
    <h2>Escrow at finalized block #${m.head.block}</h2>
    <small>${now} UTC · Includes older locks · Read only</small>
    ${!r.covered ? '<p class="warn">Recovery coverage incomplete. Wallet totals are unknown. Only checked channels are listed.</p>' : ''}
    <div class="split">
      <div>${line('Available to reclaim · gross FLOP', r.gross)}
           ${line('Still locked · FLOP', r.stillLocked)}</div>
      <div>${line('Estimated recovery fees', r.fees)}
           ${line('Estimated net after fees', r.net)}</div>
    </div>
    ${costly ? '<p class="warn">For at least one channel the estimated fee exceeds the refund. A negative net means a loss if you pay that fee.</p>' : ''}
    ${details ? '<details><summary>Review recovery by channel (' + active.length + ')</summary>' + details + '</details>' : ''}
    <small>Only verified refund beneficiaries past a confirmed deadline qualify. Estimates assume separate calls and may change. No funds move here.</small>
  </section>`
}

const motion = matchMedia('(prefers-reduced-motion: reduce)')
// Keep the audited value in the document for screen readers and reduced motion.
function animateSample(rate) {
  if (motion.matches) return
  const final = rate.textContent
  const target = Number(final.replace(',', '.').replace('%', ''))
  if (!Number.isFinite(target)) return
  const counter = document.createElement('span')
  counter.setAttribute('aria-hidden', 'true')
  const label = document.createElement('span')
  label.className = 'sample-label'
  label.textContent = final
  rate.replaceChildren(label, counter)
  const start = performance.now()
  function count(now) {
    const progress = Math.max(0, Math.min(1, (now - start) / 1400))
    if (motion.matches || progress === 1) {
      rate.textContent = final
      return
    }
    const value = target * (1 - (1 - progress) ** 3)
    counter.textContent = value.toFixed(2).replace('.', ',') + '%'
    requestAnimationFrame(count)
  }
  count(start)
}
animateSample($('sample-rate'))
let share = 50
function impact(m, previous) {
  const a = m.premiums.after
  const ok = a.matchedPremium != null
  const shareBps =
    ok && a.matchedEscrow > 0n
      ? (a.matchedPremium * 10000n + a.matchedEscrow / 2n) / a.matchedEscrow
      : null
  const percent = shareBps == null ? '—' : (Number(shareBps) / 100).toFixed(2) + '%'
  const caption = ok
    ? a.noExtra == null
      ? 'Actual issuance is shown. The voucher rule could not be reconciled for every receipt, so estimates are unavailable.'
      : a.noExtra > 0n
        ? 'This part of your escrow earned no extra Agent vouchers.'
        : 'No premium was found in these matched receipts.'
    : 'No post-update receipts with both a verified work tariff and matching Agent issuance are available yet.'
  const scenario = voucherScenario(a, share)
  function projection(id, title, rate, basis) {
    return `<div class="projection">
      <h4 id="${id}-label">${title}</h4>
      <output id="${id}-extra" for="allocation" aria-labelledby="${id}-label"></output>
      <div>Total Agent vouchers <b id="${id}-total"></b></div>
      <small>${fmt(rate)} ${rate === 10n ** 18n ? 'voucher' : 'vouchers'} per FLOP ${basis}</small>
    </div>`
  }
  $('impact').innerHTML = `<section class="impact-panel">
    <div class="impact-main">
      <div class="impact-copy">
        <div class="eyebrow"><i></i> After the Dec 16 update · ${a.matched} of ${a.count} settlements matched</div>
        <h2>Paid above work tariff</h2>
        <div class="hero-amount"><strong id="excess">${ok ? fmt(a.matchedPremium) : 'Unknown'}</strong> ${ok ? '<span>FLOP</span>' : ''}</div>
        <p>${caption} Network fees are separate.</p>
      </div>
      <div class="dial">
        <svg viewBox="0 0 200 200" aria-hidden="true">
          <circle cx="100" cy="100" r="96" fill="none" stroke="#636462" stroke-width="4" stroke-dasharray="1 5.03"/>
          <circle cx="100" cy="100" r="83" fill="none" stroke="${shareBps == null ? '#444644' : 'var(--accent)'}" stroke-width="13"/>
          <circle class="arc" pathLength="10000" cx="100" cy="100" r="83" fill="none" stroke="var(--amber)" stroke-width="13" stroke-dasharray="${shareBps ?? 0} 10000" transform="rotate(-90 100 100)"/>
        </svg>
        <div><strong>${percent}</strong><small>of matched escrow</small></div>
      </div>
    </div>
    <div class="impact-stats">
      <div>Escrow spent<b>${fmt(a.matchedEscrow)} <small>FLOP</small></b></div>
      <div>Work tariff · voucher cap<b>${fmt(a.matchedTariff)} <small>FLOP</small></b></div>
      <div>Agent vouchers issued on chain<b>${fmt(a.vouchers)}</b></div>
    </div>
    ${
      ok
        ? `<details class="mint-proof">
      <summary>Verify Agent vouchers · ${a.matched} ledger.Issued events</summary>
      <p>The tariff caps issuance. Each amount below comes from the Agent mint in the settlement transaction. The tariff is calculated separately from verified work. Event links show the transaction and event indices.</p>
      ${table(
        ['Settlement block', 'Escrow · FLOP', 'Tariff · FLOP', 'Agent vouchers · exact'],
        a.receipts
          .filter((r) => r.vouchers != null)
          .map((r) => ['#' + Number(r.block), fmt(r.escrow), fmt(r.tariff, 18), issuedAmount(r, true)]),
      )}
      <p>Total issued on chain <b>${fmt(a.vouchers, 18)}</b> · <a href="https://docs.flop.network/docs/testnet-vouchers" target="_blank" rel="noopener">Voucher rules ↗</a></p>
    </details>`
        : ''
    }
    ${
      scenario
        ? `<div class="scenario">
      <div><div class="eyebrow">What if · same escrow budget</div><h3>Potential extra Agent vouchers</h3>
      <p id="projection"></p></div>
      <div><label for="allocation">Premium used for more work <b id="portion"></b></label>
      <input type="range" id="allocation" min="0" max="100" step="1" value="${share}" aria-describedby="projection"></div>
      ${projection('current', 'At your current rate', scenario.current.rate, 'of escrow spent')}
      ${projection('tariff', 'Theoretical maximum', scenario.tariff.rate, 'only with enough verified work')}
      <small>${m.partial ? 'Partial scan · loaded receipts only. ' : ''}Your current rate uses actual Agent mints divided by escrow spent. The maximum requires enough additional verified work to cover the full redirected amount at tariff. Spending more by itself earns no extra vouchers. Both estimates exclude additional fees.</small>
    </div>`
        : ''
    }
  </section>`
  if (scenario) {
    function project() {
      share = Number($('allocation').value)
      const s = voucherScenario(a, share)
      $('portion').textContent = share + '%'
      $('projection').innerHTML = '<b>' + fmt(s.shifted) + ' FLOP</b> redirected to more work'
      for (const id of ['current', 'tariff']) {
        $(id + '-extra').innerHTML = '+' + fmt(s[id].additional)
        $(id + '-total').innerHTML = fmt(s[id].total)
      }
    }
    $('allocation').oninput = project
    project()
  }
  if (ok && a.matchedPremium > 0n && previous == null && !motion.matches) {
    const target = $('excess'),
      start = performance.now()
    function animate(t) {
      if (!target.isConnected) return
      const f = Math.max(0, Math.min(1, (t - start) / 850))
      target.innerHTML = fmt(
        (a.matchedPremium * BigInt(Math.round((1 - (1 - f) ** 4) * 100000))) / 100000n,
      )
      if (f < 1) requestAnimationFrame(animate)
    }
    requestAnimationFrame(animate)
  }
}

function premiumPanel(m) {
  const { before, after, transition, unknown } = m.premiums
  const share = after.shareBps
  const percent = share == null ? '' : share / 100n + '.' + String(share % 100n).padStart(2, '0') + '%'
  const split =
    share == null
      ? ''
      : `<div class="premium-share">
    <strong>${percent}</strong> of escrow paid was above the work tariff
    <svg viewBox="0 0 10000 10" preserveAspectRatio="none" aria-hidden="true">
      <rect width="10000" height="10" fill="var(--accent)"/>
      <rect width="${share}" height="10" fill="var(--amber)"/>
    </svg></div>`
  const evidence =
    after.matched < after.priced
      ? `<p class="warn">Voucher impact verified for ${after.matched} of ${after.priced} priced settlements.</p>`
      : ''
  const message =
    after.noExtra > 0n
      ? `<h2>Extra escrow that earned no additional vouchers</h2>
       <strong class="premium-number">${fmt(after.noExtra)} FLOP</strong>
       <p>These channels earned ${fmt(after.vouchers)} Agent vouchers for the work delivered. You paid the extra amount at close, but it did not increase your reward.</p>`
      : after.noExtra === 0n && after.matched === after.priced
        ? '<h2>No extra escrow above tariff</h2><p>All verified post-update settlements were at or below the work tariff.</p>'
        : '<h2>Extra escrow after the update</h2><p>No verified voucher impact is available for the loaded settlements.</p>'
  const coverage = (p) => p.priced + ' of ' + p.count + ' settlements priced'
  const omitted = [
    transition.count ? transition.count + ' in the mixed block' : '',
    unknown.count ? unknown.count + ' with an unknown period' : '',
  ].filter(Boolean)
  const receipts = after.receipts.length
    ? `<details>
    <summary>View post-update charges by channel (${after.priced})</summary>
    ${table(
      [
        'Settlement · UTC',
        'Channel',
        'Escrow · FLOP',
        'Work tariff · FLOP',
        'Premium · FLOP',
        'Agent vouchers',
      ],
      after.receipts.map((r) => [
        date(r.time),
        '<a target="_blank" rel="noopener" href="https://testnet.flopscan.io/channels/' +
          encodeURIComponent(r.id) +
          '">' +
          short(r.id) +
          ' ↗</a>',
        fmt(r.escrow),
        fmt(r.tariff),
        '<strong class="highlight">' + fmt(r.premium) + '</strong>',
        issuedAmount(r) +
          (r.kind === 'settled' && r.block < CHANGE ? small('as originally minted') : ''),
      ]),
    )}
  </details>`
    : ''
  return `<section class="box premium-panel">
    <div class="premium-context">After the voucher update · 16 Dec 2026 · ${m.complete ? 'Since the update' : 'Partial history'} · ${coverage(after)}</div>
    <div class="split">
      <div>${message}${evidence}
        <small>Cooperative closes can charge the full escrow. A lower price may not have been available. This difference does not mean vouchers or a refund are owed.</small>
      </div>
      <div class="premium-math">
        ${split}
        ${line('Escrow paid · FLOP', after.escrow)}
        ${line('Work at protocol tariff', after.tariff)}
        ${line('Escrow premium', after.premium)}
        ${small('Network fees are separate. The premium is already included in FLOP spent.')}
      </div>
    </div>
    <div class="premium-legacy"><strong>Before the update · ${before.premium == null ? 'Premium unavailable' : fmt(before.premium) + ' FLOP above tariff'}</strong>
    <span>${coverage(before)}. Under the old formula, larger escrow could earn more vouchers.</span></div>
    ${omitted.length ? '<p class="warn">Excluded from the split · ' + omitted.join(' · ') + '</p>' : ''}
    ${receipts}
  </section>`
}

function summary(m) {
  return (
    '<div class="grid">' +
    card(
      'Paid above work tariff',
      m.premium == null ? 'Unknown' : fmt(m.premium),
      'FLOP · ' + m.priced + ' of ' + m.settled + ' settlements priced',
    ) +
    card(
      'Escrow available to reclaim',
      m.recovery.covered ? fmt(m.recovery.gross) : 'Unknown',
      m.recovery.covered ? 'Gross FLOP · before fees' : 'Incomplete recovery coverage',
    ) +
    card(
      'FLOP spent',
      fmt(m.paid),
      m.networkFees == null
        ? 'Network fees unknown'
        : 'Includes ' + fmt(m.networkFees) + ' FLOP in network fees',
    ) +
    card(
      'Agent vouchers earned',
      fmt(m.vouchers),
      m.issued + ' of ' + m.settled + ' settlements matched · as originally minted',
    ) +
    '</div>' +
    recoveryPanel(m) +
    '<details class="tariff-details"><summary>Escrow premiums before and after the update</summary>' +
    premiumPanel(m) +
    '</details>' +
    '<div class="split"><div class="box"><h2>Cost breakdown · FLOP</h2>' +
    line('Spent from escrow', m.escrow) +
    line('Of which premium · all periods', m.premium) +
    line('Fees on closed and failed attempts', m.fees) +
    (m.failed != null ? line('Of which failed attempts', m.failed) : '') +
    (m.pendingFees != null ? line('Paid fees on pending channels', m.pendingFees) : '') +
    (m.refunded != null ? line('Refunded · excluded', m.refunded) : '') +
    '</div><div class="box"><h2>What drove costs?</h2><p>' +
    driver(m) +
    '</p>' +
    small(m.priced + ' of ' + m.settled + ' settlements priced across all periods.') +
    '</div></div>' +
    (m.groups.length
      ? '<h2>Efficiency by settlement runtime</h2><p>Different runtime versions stay separate. Ratios use matched costs, excluding pending channels. A dash means unavailable or inapplicable.</p>' +
        table(
          [
            'Runtime',
            'Activity · UTC',
            'Attempts',
            'FLOP',
            'Agent vouchers',
            'Agent vouchers per FLOP spent',
          ],
          m.groups.map((g) => [
            escape(g.spec) + (g.spec < 1014057 ? small('as originally minted') : ''),
            date(g.first) + ' – ' + date(g.last),
            g.count,
            fmt(g.spent),
            fmt(g.vouchers),
            efficiency(g),
          ]),
        )
      : '')
  )
}

function formulaPanel(m) {
  const f = formula(m)
  const blocks = (n) => n.toLocaleString('en-US')
  const cards = f.periods
    .map((p) => {
      const before = p.label === 'Before'
      const range = before ? '15 – 16 Dec 2026' : '16 – 17 Dec 2026'
      const activity = p.settlements.map((r) => r.block)
      const span = activity.length
        ? '#' + blocks(Math.min(...activity)) + ' – #' + blocks(Math.max(...activity))
        : 'No verified settlements'
      return (
        '<div class="box"><h3>' +
        p.label +
        ' · ' +
        range +
        '</h3>' +
        small('Window #' + blocks(p.from) + ' – #' + blocks(p.to)) +
        '<p class="' +
        (p.valid ? 'good' : 'warn') +
        '">' +
        (p.valid ? 'Available index covered' : 'Partial coverage') +
        ' · ' +
        p.settlements.length +
        ' settlements</p>' +
        '<div class="hint">' +
        span +
        '<br>' +
        p.issues +
        ' issuance matches · ' +
        p.failures +
        ' failed attempts · ' +
        p.refunds +
        ' refunds<br>' +
        p.known +
        ' of ' +
        p.count +
        ' costs verified</div>' +
        line('Agent vouchers' + (before ? ' · As originally minted' : ''), p.vouchers) +
        line('Attributable FLOP spent', p.spent) +
        '<div class="line"><span>Agent vouchers per FLOP spent</span><b>' +
        efficiency(p) +
        '</b></div></div>'
      )
    })
    .join('')
  let result = '<strong class="warn">Not enough comparable data</strong>'
  if (f.basisPoints != null) {
    const n = f.basisPoints,
      abs = n < 0n ? -n : n
    result =
      '<strong class="good">' +
      (n < 0n ? '−' : n > 0n ? '+' : '') +
      abs / 100n +
      '.' +
      String(abs % 100n).padStart(2, '0') +
      '% change in Agent vouchers per FLOP spent</strong>' +
      '<br>Matched sessions only · ' +
      efficiency(f.comparison[0]) +
      ' → ' +
      efficiency(f.comparison[1])
  }
  const unknown = f.unknown.length
    ? '<details><summary class="warn">Unknown · ' +
      f.unknown.length +
      ' unclassified records excluded</summary>' +
      f.unknown.map((r) => short(r.id)).join(', ') +
      '</details>'
    : ''
  return (
    '<div class="section-title"><h2>Before / After Voucher Formula</h2></div>' +
    '<p>24 hours on each side of 16 Dec 2026, 15:36:51 UTC · Runtime 1014057. Mixed block <a href="https://github.com/flop-labs/network/issues/3904" target="_blank" rel="noopener">#1,497,059 ↗</a> excluded (' +
    f.transition +
    ' records).</p>' +
    '<div class="split">' +
    cards +
    '</div>' +
    result +
    '<p>' +
    f.pairs +
    ' matched pairs · At least ' +
    MIN_PAIRS +
    ' required with complete coverage, the same model, precision and close type, and metered work within 20% of the earlier session.' +
    (f.unallocated
      ? ' Failed or refunded attempt costs cannot be assigned to the matched subset.'
      : '') +
    '</p>' +
    unknown +
    '<p class="hint">These unfiltered wallet-funded totals are descriptive. They cannot isolate the effect of the formula. Costs follow the finalized settlement, including earlier opening fees. Issuance reflects original mints and does not recalculate campaign balances.</p>'
  )
}

function sessions(rows, recovery) {
  if (!rows.length) return ''
  return table(
    [
      'Receipt · UTC',
      'Status',
      'Model',
      'Work Gₙ',
      'Escrow spent',
      'Work tariff',
      'Premium',
      'Miner received',
      'Wallet fees',
      'Agent vouchers',
    ],
    rows.map((r) => {
      const failed =
        r.kind === 'failed' || (!r.opened && r.kind === 'missing') || r.status.startsWith('Failed')
      const href =
        'https://testnet.flopscan.io/' +
        (failed ? 'transactions/' : 'channels/') +
        encodeURIComponent(r.id)
      const link = '<a target="_blank" rel="noopener" href="' + href + '">' + short(r.id) + ' ↗</a>'
      const detail = r.opened
        ? '<details><summary>Block ' +
          r.opened +
          '</summary>Open runtime ' +
          escape(r.openSpec) +
          ' · profile ' +
          escape(r.profile) +
          '<br>Original escrow ' +
          fmt(r.original) +
          '<br>Opening fee ' +
          fmt(r.openingFee) +
          '<br>Close fee ' +
          fmt(r.closeFee) +
          '<br>Returned ' +
          fmt(r.returned) +
          '<br>Funding ' +
          short(r.payer) +
          (r.rate != null
            ? '<br>' + r.turns + ' turns · ' + r.rate + ' atoms/Gₙ<br>' + r.base + ' atom per turn'
            : '') +
          '</details>'
        : ''
      return [
        link + small(date(r.time)) + detail,
        escape(
          r.kind === 'pending'
            ? (recovery.byId.get(r.id)?.status ?? 'Unknown')
            : r.kind === 'settled'
              ? 'Spent · ' + r.status
              : r.status,
        ) + small(r.block ? '#' + r.block : ''),
        '<span title="' +
          escape(r.model) +
          '">' +
          short(r.model) +
          '</span>' +
          small(escape(r.precision)),
        r.work == null ? '—' : BigInt(r.work).toLocaleString('en-US'),
        r.kind === 'pending' ? '—' : fmt(r.escrow),
        r.cooperative && r.tariff == null
          ? '<span class="warn">Tariff not verified</span>'
          : fmt(r.tariff),
        r.premium == null
          ? r.cooperative
            ? 'Unknown'
            : '—'
          : fmt(r.premium) +
            small(
              { before: 'Before update', after: 'After update', transition: 'Mixed block' }[
                premiumPeriod(r)
              ] ?? 'Unknown period',
            ),
        fmt(r.miner),
        fmt(r.fees),
        issuedAmount(r) +
          (r.kind === 'settled' && r.block < CHANGE ? small('as originally minted') : ''),
      ]
    }),
  )
}
let pages = [],
  wallet = '',
  summaryNow,
  baseline,
  key,
  activeScan = null
function render(lastRetry) {
  const previous = summaryNow?.premiums.after.matchedPremium
  const m = (summaryNow = report(pages))
  $('output').hidden = false
  const gap = scanGaps(pages, m, lastRetry)
  $('gaps').hidden = !gap
  $('missing').textContent = gap?.label ?? ''
  $('channel-count').textContent = m.total != null ? m.channels + ' / ' + m.total + ' channels · ' : ''
  $('rescan-label').textContent =
    gap?.index === pages.length
      ? 'Continue scan'
      : gap?.index === null
        ? 'Restart scan'
        : 'Scan missing data'
  $('rescan').onclick = gap ? () => load(gap.index) : null
  // A failed index or receipt request isn't evidence of zero settlements.
  const noReceipts = !m.verified && gap && (m.rows.length || !m.channels)
  if (noReceipts) $('impact').replaceChildren()
  else impact(m, previous)
  $('metrics').innerHTML = summary(m)
  $('formula').innerHTML = formulaPanel(m)
  $('sessions').innerHTML = [
    ['Sessions & attempts', (r) => !['external', 'missing'].includes(r.kind)],
    ['Externally funded', (r) => r.kind === 'external'],
    ['Unverified receipts', (r) => r.kind === 'missing'],
  ]
    .map(([title, filter]) => {
      const rows = m.rows.filter(filter)
      return rows.length
        ? '<div class="section-title"><h2>' +
            title +
            ' · ' +
            rows.length +
            '</h2></div>' +
            sessions(rows, m.recovery)
        : ''
    })
    .join('')
  showBaseline()
}

function showBaseline() {
  $('save').disabled = !summaryNow.complete || !summaryNow.groups.length
  $('compare').disabled = !baseline
  $('baseline').textContent = baseline
    ? 'Saved ' +
      date(baseline.head.time) +
      ' at finalized block #' +
      baseline.head.block +
      '. Run a new check to include later activity.'
    : $('save').disabled
      ? 'Finish matching indexed activity to save a baseline.'
      : 'Save these results locally to compare later settlements and failed attempts.'
}
$('save').onclick = () => {
  const { head, groups } = summaryNow
  const next = { head, groups }
  try {
    localStorage.setItem(
      key,
      JSON.stringify(next, (_, v) => (typeof v === 'bigint' ? String(v) : v)),
    )
    baseline = next
    showBaseline()
  } catch {
    $('baseline').textContent = 'This browser could not save the baseline.'
  }
}
$('compare').onclick = () => {
  const after = report(pages, baseline.head.block)
  const specs = new Set([...baseline.groups, ...after.groups].map((g) => g.spec))
  const items = []
  for (const spec of specs) {
    for (const [label, groups] of [
      ['Baseline', baseline.groups],
      ['Since baseline', after.groups],
    ]) {
      const g = groups.find((x) => x.spec === spec)
      if (g)
        items.push([
          label,
          escape(spec),
          date(g.first) + ' – ' + date(g.last),
          escape(g.count),
          escape(g.priced) + ' / ' + escape(g.settled),
          fmt(g.spent),
          fmt(g.vouchers),
          efficiency(g),
          fmt(g.premium),
        ])
    }
  }
  $('baseline').innerHTML =
    '<p>Finalized blocks after #' +
    baseline.head.block +
    ' through #' +
    after.head.block +
    '. Opening fees follow settlement even when opened before the baseline. Compare only matching runtime versions.</p>' +
    (!after.complete
      ? '<p class="warn">Partial scan. Load all pages and resolve missing receipts before comparing efficiency.</p>'
      : '') +
    (!after.count ? '<p>No later closed or failed attempts verified yet.</p>' : '') +
    table(
      [
        'Period',
        'Runtime',
        'Activity · UTC',
        'Attempts',
        'Tariffs',
        'FLOP',
        'Vouchers',
        'Agent vouchers per FLOP spent',
        'Premium',
      ],
      items,
    )
}
function showProgress(e) {
  const text = {
    network: 'Verifying FLOP Testnet',
    history: 'Reading wallet history',
    escrow: 'Checking escrow',
    receipts: 'Checking receipts',
  }
  const run = activeScan
  if (e.stage === 'escrow') {
    run.pageSize = e.channels
    run.total ??= e.channelTotal
  }
  const loaded = summaryNow?.channels ?? 0
  const part = e.total && !run.retry ? (run.pageSize * e.done) / e.total : 0
  $('phase').textContent = run.retry
    ? 'Rechecking missing data'
    : text[e.stage] || 'Connecting to Testnet'
  const bar = $('bar')
  if (run.total) {
    bar.max = run.total
    bar.value = loaded + part
    $('counter').textContent = Math.floor(bar.value) + ' / ' + run.total + ' channels'
  } else {
    bar.removeAttribute('value')
    $('counter').textContent = e.total ? e.done + ' / ' + e.total : ''
  }
  $('progress-note').textContent = pages.length
    ? 'Partial scan · loaded receipts only'
    : e.total
      ? e.verified + ' verified · ' + (e.done - e.verified) + ' unresolved'
      : 'Read only · pages load automatically'
}
async function readScan(res) {
  if (!res.headers.get('content-type')?.includes('ndjson')) return res.json()
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  while (true) {
    const { done, value } = await reader.read()
    if (done) throw Error('Incomplete response. Retry this page.')
    pending += value
    const lines = pending.split('\n')
    pending = lines.pop()
    for (const line of lines) {
      if (!line) continue
      const event = JSON.parse(line)
      if (event.error) throw Error(event.error)
      if (event.result) return event.result
      showProgress(event)
    }
  }
}
async function load(index) {
  if (activeScan) return
  const fresh = index == null
  if (fresh) {
    pages = []
    summaryNow = null
    wallet = $('address').value.trim()
    $('output').hidden = true
    index = 0
  } else {
    $('check').scrollIntoView({ block: 'start', behavior: motion.matches ? 'instant' : 'smooth' })
  }
  const controller = new AbortController()
  const run = { controller, index, total: pages[0]?.total }
  activeScan = run
  const button = $('check').querySelector('button')
  document.body.classList.add('scanning')
  $('message').textContent = ''
  $('progress').hidden = false
  $('address').disabled = true
  button.textContent = 'Stop scan'
  const start = performance.now()
  const tick = () => {
    $('elapsed').textContent =
      'Page ' + (run.index + 1) + ' · ' + Math.floor((performance.now() - start) / 1000) + 's'
  }
  const stopwatch = setInterval(tick, 1000)
  async function request({ index, cursor, cached }) {
    run.index = index
    run.retry = !!pages[index]
    run.pageSize = 0
    tick()
    showProgress({})
    const res = await fetch('/api/scan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/x-ndjson' },
      body: JSON.stringify({ address: wallet, cursor, cached }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(55000)]),
    })
    const data = await readScan(res)
    if (!res.ok) throw Error(data.error)
    return data
  }
  function publish(current, retry) {
    if (fresh && current === 0 && !retry) {
      key = 'flop-dec9-v2/' + pages[0].genesis + '/' + wallet
      baseline = null
      try {
        baseline = JSON.parse(localStorage.getItem(key))
        if (!Array.isArray(baseline?.groups) || !Number.isSafeInteger(baseline.head?.block))
          baseline = null
      } catch {}
    }
    run.total ??= pages[0].total
    render(retry ? current : -1)
  }
  try {
    await scanPages(pages, index, request, publish, controller.signal)
  } catch (e) {
    $('message').textContent = controller.signal.aborted
      ? pages.length
        ? 'Scan stopped. Completed pages are saved in this tab.'
        : 'Scan stopped.'
      : e.message
  } finally {
    clearInterval(stopwatch)
    $('progress').hidden = true
    button.innerHTML = 'Check efficiency <span aria-hidden="true">→</span>'
    document.body.classList.remove('scanning')
    $('address').disabled = false
    activeScan = null
  }
}
$('check').onsubmit = (e) => {
  e.preventDefault()
  if (activeScan) activeScan.controller.abort()
  else load()
}
$('address').oninput = () => {
  $('output').hidden = true
}

// Procedural torus. Points move along the surface, independent of network activity.
function drawOrbit() {
  const canvas = $('orbit')
  const ctx = canvas.getContext('2d')
  if (!ctx) return
  const tau = 2 * Math.PI,
    sin = Math.sin,
    cos = Math.cos
  let frame,
    previous = -100
  const points = []
  for (let i = 0; i < 148; i++)
    for (let j = 0; j < 40; j++) points.push([(i * tau) / 148, (j * tau) / 40])
  const halo = ctx.createRadialGradient(480, 480, 100, 480, 480, 440)
  halo.addColorStop(0, '#90ffda00')
  halo.addColorStop(0.68, '#80f6cd0c')
  halo.addColorStop(1, '#80f6cd00')
  function draw(t) {
    const active = document.body.classList.contains('scanning')
    if (!motion.matches) frame = requestAnimationFrame(draw)
    if (t - previous < 33 && !motion.matches) return
    previous = t
    const time = motion.matches ? 0 : t * 0.00032
    ctx.clearRect(0, 0, 960, 960)
    ctx.fillStyle = halo
    ctx.fillRect(0, 0, 960, 960)
    const turn = 0.64 + 0.12 * sin(time),
      tilt = 0.88 + 0.15 * cos(0.65 * time)
    const sweep = active ? (t * 0.0027) % tau : time % tau
    for (const [u, v] of points) {
      const theta = u + 0.19 * sin(time * 0.7) + 0.35
      const phi = v + 1.3 * u + 0.55 * sin(u * 3 + time) + time
      const tube = 96 + 24 * cos(u * 3 + time) + 14 * sin(5 * u - 0.7 * time)
      const radius = 282 + tube * cos(phi)
      const x = radius * cos(theta),
        y = radius * sin(theta),
        z = tube * sin(phi) + 58 * sin(2 * theta + time)
      const a = y * cos(tilt) - z * sin(tilt),
        depth = y * sin(tilt) + z * cos(tilt)
      const perspective = 1300 / (1400 - depth)
      const X = 480 + (x * cos(turn) + a * sin(turn)) * perspective
      const Y = 485 + (a * cos(turn) - x * sin(turn)) * perspective
      const hot = cos(u - 0.8 + time * 0.3) > 0.34
      const pulse = Math.pow(Math.max(0, cos(u - sweep)), active ? 36 : 16)
      ctx.fillStyle = hot ? '#ffad70' : '#9bfada'
      ctx.globalAlpha = Math.min(1, 0.12 + (0.64 * (depth + 410)) / 820 + 0.14 * sin(phi) + 0.65 * pulse)
      const size = (1.45 + 1.05 * (1 + sin(phi)) + 0.8 * pulse) * perspective
      ctx.beginPath()
      ctx.arc(X, Y, size, 0, tau)
      ctx.fill()
    }
    ctx.globalAlpha = 1
  }
  function sync() {
    cancelAnimationFrame(frame)
    if (!document.hidden && $('output').hidden) {
      previous = -100
      draw(performance.now())
    }
  }
  new MutationObserver(sync).observe($('output'), { attributes: true, attributeFilter: ['hidden'] })
  motion.addEventListener('change', sync)
  document.addEventListener('visibilitychange', sync)
  sync()
}
drawOrbit()
