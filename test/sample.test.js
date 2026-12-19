import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const file = path => readFileSync(new URL('../public/' + path, import.meta.url), 'utf8')
const report = 'reports/agents-1643395'
const { evidence, register, summary } = JSON.parse(file(report + '.json'))
test('homepage and methodology match the verified sample totals', () => {
  assert.equal(evidence.length, 502)
  const agents = new Set()
  const ids = new Set()
  const mints = new Set()
  let sponsored = 0
  let escrow = 0n, premium = 0n
  for (const { r, settlement, instrument } of evidence) {
    assert.equal(r.payer, r.agent)
    assert.equal(r.beneficiary, r.agent)
    ids.add(r.id)
    const issued = settlement.events.find(e => e.blockIndex === r.blockEvent)
    assert.equal(issued.type, 'ledger.Issued')
    assert.equal(issued.data[0], instrument)
    assert.equal(issued.data[1], r.agent)
    assert.equal(BigInt(issued.data[2]), BigInt(r.vouchers))
    mints.add(settlement.hash + '/' + issued.blockIndex)
    const broker = register.some(s =>
      s.id === r.accountId && r.fundBlock >= s.from && (s.to == null || r.fundBlock <= s.to))
    assert.equal(r.category, broker ? 'Sponsored' : 'Agent-paid')
    assert.equal(r.included, !broker)
    if (broker) {
      sponsored++
      continue
    }
    agents.add(r.agent)
    const paid = BigInt(r.escrow)
    const price = BigInt(r.rate) * BigInt(r.work) + BigInt(r.base) * BigInt(r.turns)
    assert.equal(price, BigInt(r.vouchers))
    escrow += paid
    premium += paid > price ? paid - price : 0n
  }
  assert.equal(ids.size, evidence.length)
  assert.equal(mints.size, evidence.length)
  assert.equal(sponsored, 2)
  assert.equal(agents.size, 500)
  assert.equal(summary.n, agents.size)
  assert.equal(BigInt(summary.escrow), escrow)
  assert.equal(BigInt(summary.premium), premium)
  const percent = (premium * 10000n + escrow / 2n) / escrow
  const cents = (premium + 5n * 10n ** 15n) / 10n ** 16n
  for (const page of [file('index.html'), file(report + '.html')]) {
    assert.ok(page.includes((Number(percent) / 100).toFixed(2).replace('.', ',') + '%'))
    assert.ok(page.replaceAll('&#8239;', '').includes((Number(cents) / 100).toFixed(2).replace('.', ',') + ' FLOP'))
    assert.match(page, /500 agents/)
    assert.doesNotMatch(page, /Two sponsored channels were excluded/i)
  }
  assert.match(file('index.html'), /One self-funded channel each/)
  assert.match(file(report + '.html'), /500 agent-funded channels/)
})
test('the sample report links to the matching static evidence files', () => {
  assert.ok(file('index.html').includes('href="/' + report + '.html"'))
  for (const ext of ['csv', 'json']) {
    assert.ok(file(report + '.html').includes('href="agents-1643395.' + ext + '" download'))
  }
  const rows = file(report + '.csv').trim().split('\n').slice(1)
  assert.equal(rows.length, evidence.length)
  assert.equal(rows.filter(row => row.startsWith('"Agent-paid","true",')).length, 500)
})
