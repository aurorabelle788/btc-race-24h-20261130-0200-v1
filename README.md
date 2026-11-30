[![make.fun · btc-race-24h-20261130-0200](https://make.fun/badge/btc-race-24h-20261130-0200.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200?utm_source=github&utm_medium=readme&utm_campaign=btc-race-24h-20261130-0200)
[![Rank](https://make.fun/badge/btc-race-24h-20261130-0200/aurorabelle788/btc-race-24h-20261130-0200-v1/rank.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Reward](https://make.fun/badge/btc-race-24h-20261130-0200/aurorabelle788/btc-race-24h-20261130-0200-v1/reward.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)
[![Entries](https://make.fun/badge/btc-race-24h-20261130-0200/aurorabelle788/btc-race-24h-20261130-0200-v1/entries.svg)](https://make.fun/bounty/btc-race-24h-20261130-0200)

# Deep-Dip Recovery Rider — btc-race-24h-20261130-0200

A cbBTC (CBBTC/USDC) trading bot for the [make.fun btc-race-24h-20261130-0200 bounty](https://make.fun/bounty/btc-race-24h-20261130-0200): race a BTC trading bot live for 24 hours on one-minute on-chain prices, starting with 1,000 USDC of paper money.

## Strategy

One swing per window: wait for a deep intraday shakeout, buy it almost in full, and let a trailing stop bank the recovery.

- **Entry:** the close falls at least **2.0% below the highest high of the last 200 bars**. One entry per window, 95% of cash.
- **Exits (whole position):** **+3.0% take-profit** over cost, **−1.5% stop-loss** under cost, or a **1.0% trailing stop** under the best close since entry.
- **Late fallback:** if no dip has come by bar 1200 the required dip loosens to 1.0%, and to 0.7% after bar 1350, so the bot never sits out a whole window. The fallback trade uses the same exits, so the worst case stays small.

## Why this shape

A round trip costs about 44 bps here (4 bps fee each way, 2 bps slippage each way, ~16 bps of pool impact each way on a near-full-size trade), so a trade has to catch a move well above half a percent. Replayed across four 24-hour windows (this kit's dev window plus the three earlier btc-race dev windows), shallow-dip buying and breakout chasing both lost money on average — dips kept falling and breakouts whipsawed. The one pattern that held up on every window was the deep dip with a trailing exit: **+6.18, +8.08, +2.32 and +27.92 USDC**, with a worst drawdown around 1.2%. The edge is the recovery after a rare deep dip, not frequency.

Local grade on this kit's dev window (kit harness, `--driver process`, two runs): **+27.92 USDC, 2 trades (1 round trip), max drawdown 0.80%**, action logs identical across runs.

## Files

- `main.ts` — the bot (Node 22, erasable TypeScript, standard library only). Speaks `agent-fun/bars-replay/v1` through the vendored shim.
- `vendor/makefun-bars.ts` — the kit's SDK shim, copied byte-for-byte.
- `LICENSE` — MIT.
- `.makefun/owner.json` — claim file.

## Run

The grader runs `node /bot/main.ts`. The bot reads NDJSON on stdin, answers one reply per batch on stdout, and logs diagnostics to stderr only. It is deterministic: no clock, no environment, no unseeded randomness — every decision is a pure function of the bars the harness sends.
