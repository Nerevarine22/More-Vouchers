# FLOP Efficiency Checker

Standalone, read-only Testnet checker. The static client requests scans from one Node.js endpoint. No other dashboard is required.

## Run

Use Node.js 22 or later. From this directory run `npm ci` and `npm start`. Open [the local checker](http://127.0.0.1:4173/). Set PORT to choose another port. Use `npm test` for offline tests and `npm run check:live` to check the reference receipt against FLOPScan and the RPC.

For a serverless deployment, serve `public/` at the site root, map POST /api/scan to `api/scan.js` with the Node.js runtime, install production dependencies and allow at least 55 seconds per invocation. Run `npm run build` before publishing. There are no environment secrets. A deployment was not published during local testing.

**Download agent skill** in the header and the results section downloads the [FLOP Voucher Workload Planner](public/SKILL.md) from `/SKILL.md`. The planner uses public wallet data and read-only quotes. It must not sign, spend, or recommend opening a channel without a verified full cost estimate. The prestart and build scripts check the planner title and reject HTML.

## Web Analytics

Enable [Vercel Web Analytics](https://vercel.com/docs/analytics/quickstart) in the project dashboard before deploying. Only the production origin `https://more-vouchers.vercel.app` loads the tracker. The checker and both public reports send page views with fixed paths, stripping query strings and fragments. Wallet inputs, scan results and custom events are excluded. Local and preview deployments skip tracking.

## Scope and limits

The main result uses only post-update wallet-funded cooperative settlements with a verified historical tariff and a corresponding actual Agent mint. The dial compares their premium with their consumed escrow. The slider initially redirects 50% of the premium to more work within the same escrow budget.

Both scenarios use the same receipts and actual Agent issuance. **At your current rate** divides total issuance by total escrow consumed, including the premium. **Theoretical maximum** assumes enough additional verified work to reach the issuance cap on the entire redirected amount. The tariff caps issuance and is not a price quote for buying more work. Each projection multiplies the redirected amount by the respective rate using integer units before rounding for display. Network fees stay separate. Both scenarios assume available capacity and no added fees. Neither establishes that those bookings were possible or that vouchers are owed. Projections never modify ledger data, comparisons or baselines.

The browser requests a finite NDJSON response from the same scan endpoint. Progress counts completed receipt checks including errors, with the verified count shown separately. There is no polling. Clients that omit the NDJSON Accept header continue to receive JSON.

One click pins a finalized snapshot and loads up to 50 channels in at most five successive pages. The browser displays results after each page, follows the returned cursors sequentially and retries transient index failures on up to two pages. Each page can read 12 channels and 50 account transactions with one overlapping record on subsequent pages to detect drift. **Stop scan** cancels the current request and keeps completed pages in the tab. **Continue scan** loads older activity and **Scan missing data** retries gaps using previously verified receipts. If records shift, start a fresh check.

Spend starts at block #1129903, whose Timestamp.Now is 2026-12-09 00:00:00 UTC. The preceding block is one second earlier. A settlement in scope includes its original opening fee once. Pending fees are counted by their payment block. Recovery separately checks all indexed channel ages against the same finalized state.

A channel is limited to one page of 50 events and 10 distinct transactions. Each page request has up to four concurrent workers, 116 HTTP requests including retries, at most 16 calls per RPC batch, 3 MB per response, 6.5 seconds per request and a 44-second scan deadline. HTTP 429, 502, 503 and 504 responses allow up to five attempts within those limits. Retries respect Retry-After and use increasing delays. The wallet and channel indexes are requested concurrently. Page limits, missing joins or network failures produce partial coverage. Only verified amounts contribute to subtotals. Missing inputs display as unknown. Partial scans show loaded receipt subtotals and withhold wallet ratios.

The displayed block span covers the earliest and latest verified activity. It does not prove continuous indexing between those blocks. The explorer sometimes returned HTTP 503 (Era-T reader unavailable). Its account history contains signed transactions and can omit incoming events. The scan cannot guarantee discovery of unindexed activity, undisclosed broker payments or calls through arbitrary proxy and batch wrappers. The account endpoint returns a bare array. A short page ends that index. The app does not scan a miner's history.

Addresses must pass SS58 prefix 42 and checksum validation. The local server does not persist requests or wallet addresses. FLOPScan receives the public address to look up its index. The RPC receives block and channel queries. A personal baseline is saved only on request in browser localStorage keyed by genesis and wallet. No signing or background jobs are used.

## Verified live joins

Checked on 18 December 2026 against [Testnet FLOPScan](https://testnet.flopscan.io/) and [the official network identity](https://docs.flop.network/docs/official-links). The RPC returned genesis `0x918abd58fb16306b30ef3886514cfaebffecb4de43e82b6f8ec4795c43cfd800`.

- FLOPScan `/api/compute-channels?agent=…` supplies finalized channel candidates. The separate account transactions page identifies signed attempts. The checker uses a single finalized snapshot and keeps account history gaps visible even when channel receipts are available.
- For supported channels on runtimes 1014047, 1014049 and 1014057 the checker reads the opening and closing blocks, System.Events and opening price pins directly from Testnet RPC. It decodes SCALE events and calls using separate metadata per runtime within each page, checks transaction hashes and settlement positions, and isolates a successful settlement within a non-wallet-paid batch. The batch fee is never assigned to the agent. Signed wallet calls without matching receipts keep totals partial.
- Transition-block channels, additional indexed agent-paid evidence calls and unsupported routes use the FLOPScan channel event trail and `/api/transactions/{hash}` with canonical block checks. Unavailable or ambiguous data remains partial. The checker trusts the configured RPC and explorer and does not verify state proofs.
- The account vouchers view identified the Agent instrument `0x9eeb574d95c5fec6786b691f65a4b78ca519c5241883113a15418f44f7f076ee`. Only a unique matching ledger.Issued for the agent in the settlement counts. Its assets.Issued mirror, miner issuance, transfers and balances do not count.
- Direct cooperative settlements, single-channel batchAll evidence plus settlement, miner-paid supporting evidence, pending locks and a timed-out full refund were verified live. Failed opens without IDs, sponsor fees and modified scenarios are offline regression cases. Arbitrary top-ups, slashes, ambiguous fee splits, incomplete event trails and unsupported closes stay unverified.
- Historical RPC metadata and state at opening verified ComputeChannel.ChannelPricePerGn, ChannelFeeProfiles and BasePerTurn on specs 1014047, 1014049 and 1014057. For spot profile 1, matching opening and settlement specs, and a contiguous set of verified turns reconciling to aggregate work, the reconstructed price is rate × aggregate Gₙ + one atom per turn. No current price or voucher amount is substituted. See [Yellow Paper §12.1](https://flop.finance/intro/yellowpaper/) and [direct Testnet channels](https://docs.flop.network/next/docs/send-to-specific-miner).
- The [reference channel](https://testnet.flopscan.io/channels/0xed194851eb2af7649b9b72fb8415f07f7151aa19207b9486ae4c1b653c83c0cc) opened at #1587117 and settled at #1587378. Verified escrow was 0.5 FLOP, miner payout 0.425, wallet opening fee 1.160246874095064391, wallet closing fee zero, work 124044 Gₙ, issuance 0.002480880000000001 and ratio about 0.00149428. Its opening pin was 20 billion atoms per Gₙ with one verified turn. The resulting tariff was 0.002480880000000001 FLOP and cooperative premium 0.497519119999999999 FLOP. The tests include public explorer receipts in test/fixture.

## Accounting and comparisons

All raw amounts are integers with 18 decimal places. TransactionFeePaid.actualFee already includes the tip. Escrow uses funding less verified returns once, reconciled to transfers, earmarks and burns. A cooperative premium is the positive excess of consumed escrow over the verified tariff. It is neither a refund entitlement nor a market quote.

FLOP spent includes paid fees on pending channels. The ratio uses only finalized settlement and refund costs plus attributable failed attempt fees. The fee on an open channel joins its settlement once. Personal comparisons use blocks strictly after the saved finalized head, including earlier openings that settle later. Ratios are separated by runtime. A mixed update block is isolated.

### Recovery at a finalized snapshot

The [direct channel guide](https://docs.flop.network/next/docs/send-to-specific-miner) and Testnet metadata define the timeout and unacknowledged expiry paths. The scanner checks the permanent ComputeChannel.Channels record, Aleph.LastFinalized and its canonical block hash, dispute and settled turn storage, and global and channel pauses. It matches the beneficiary, miner, model and gross escrow, and requires a supported spot channel with no transcript or consumed locked compute. The deadline is the stored finalized opening height plus SLA duration for Open, or the stored acknowledgement deadline for PendingAck. At exact equality the checker waits for a later snapshot. Settlements and returned funds are excluded. Missing evidence, unfamiliar layouts, and unsupported paths are unknown. New scans are manual.

Only runtime 1014057 is verified for live recovery. Read-only TransactionPaymentCallApi_query_call_info estimates the fee using the call and a representative 139-byte transaction length. The estimate assumes a separate wallet-paid recovery per channel with no tip. Net can be negative. No signing, transaction submission or simulation of success occurs. Eligibility and fees can change after the displayed block. The client withholds wallet totals until all indexed pages have been checked. Incomplete pages can still show per-channel evidence.

For [issue #3883](https://github.com/flop-labs/network/issues/3883), test/fixture/refund3883.json contains real [FLOPScan receipts](https://testnet.flopscan.io/channels/0x967ec0907d64e23def5dd768264958906bb7141c1ef1b0669a10dc03eed0fc05). The wallet received 1.5 FLOP back, with fees of 0.456797998213980682 and 0.546149926758293653 FLOP, and no Agent issuance. SCALE state scenarios in the regression tests are synthetic.

### Escrow premium since December 9

The summary splits verified cooperative premiums by finalized settlement block across all loaded
pages. The mixed block and unknown periods stay out of both sides. The cost breakdown retains the
combined verified premium. It is already part of escrow consumed. The post-update panel pairs each verified historical tariff with the actual ledger.Issued event in the same settlement, regardless of the amount. It exposes the original transaction, event index and exact units. Only the explanation of voucher impact and the slider require all paired receipts to reconcile to the smaller of spend and tariff under spec 1014057. See the [Testnet voucher rules](https://docs.flop.network/docs/testnet-vouchers).
Incomplete matches have separate coverage. No lost vouchers, guaranteed savings or refunds are inferred.

### Before / After Voucher Formula

The [reported update boundary](https://github.com/flop-labs/network/issues/3904) was cross-checked via chain_getBlockHash, state_getRuntimeVersion and Timestamp.Now on the Testnet RPC. Block #1497059 had hash `0x4593e42ed0424ab2308e34671ad349b7d4abd6f873bf33f94e8f2ac0bef865fc`, spec 1014057 and time 16 Dec 2026 15:36:51 UTC. It is excluded from both windows. The preceding block was on 1014049. The [announcement link supplied with the task](https://x.com/flop_labs/status/2133513533510037603) was inaccessible during the check.

| Window | UTC endpoints | Included blocks |
| --- | --- | --- |
| Before | 15 Dec 15:36:51 to 16 Dec 15:36:51 | 1455297–1497058 |
| After | 16 Dec 15:36:51 to 17 Dec 15:36:51 | 1497060–1542956 |

Outer endpoints are inclusive. The finalized settlement block determines membership. Receipt time and runtime must agree. A failed attempt belongs to its own dispatch block. The original opening fee travels with its settlement even across a window boundary. Full refunds contribute paid fees only. Pending and externally funded channels are excluded. Unknown receipts are listed and prevent a percentage. Historical units are shown as originally minted.

Each period reports total actual Agent issuance divided by total attributable spend. Unfiltered values are descriptive. The change calculation uses one-to-one matching by model hash, precision and close type, within 20% of the prior session's work. Three pairs is the chosen minimum, not a protocol requirement or statistical significance test. If matching would discard sessions while leaving failed or refund fees unallocated, the comparison is withheld. Zero denominators, incomplete indexes, unknown issuance and a zero prior ratio also suppress change. The percentage uses unrounded sums. The matching code and thresholds live in `public/formula.js`.
