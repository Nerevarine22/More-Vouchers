import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { rpcReceipts } from '../lib/rpc-receipts.js'
import { anchor, provider } from '../lib/provider.js'
import { ratio } from '../public/report.js'
const { agent, channelId } = JSON.parse(readFileSync(new URL('./fixture/channel.json', import.meta.url)))
const p = provider(fetch)
const head = await anchor(p)
const current = await p.api('compute-channels/' + channelId)
assert.equal(current.agent, agent)
assert.equal(current.channelId, channelId)
const row = await rpcReceipts(p, head).inspect(current)
assert.equal(row.kind, 'settled')
assert.equal(row.escrow, 500000000000000000n)
assert.equal(row.miner, 425000000000000000n)
assert.equal(row.openingFee, 1160246874095064391n)
assert.equal(row.closeFee, 0n)
assert.equal(row.vouchers, 2480880000000001n)
assert.equal(row.work, 124044n)
assert.equal(row.tariff, 2480880000000001n)
assert.equal(row.issuance.eventIndex, 6)
const result = ratio(row.vouchers, row.escrow + row.fees)
console.log(
  'Receipt-only efficiency in 10^-18 units',
  result,
  'Reconstructed tariff',
  row.tariff,
  'Requests',
  p.count(),
)
assert.equal(result / 1000000000000n, 1494n)
