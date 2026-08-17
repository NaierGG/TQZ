# Tqz

Tqz is a mobile-first PWA that turns anonymous historical candlestick windows into five-second BUY-or-SELL Reels. The normal view shows 30 normalized past candles; holding for 250 ms opens the full 80-candle analysis view. After a call is locked, 10 future candles reveal over one second and the tenth close determines the result.

The active bank is built from real Binance Spot USDT history. Every accepted challenge has a final move of at least 1.25 ATR, seven or more future closes in the result direction, directional efficiency of at least 0.40, and no adverse wick beyond 0.75 ATR. The mix is fixed at 80% trend continuation and 20% support/resistance reversal. Symbol, exchange, timeframe, date, raw price, setup type, answer, and future candles never appear before the answer is scored.

Closed-beta access uses a shared invite code and a signed 30-day cookie. Once admitted, players enter infinite FREEPLAY immediately; previous learning-program records remain stored for historical continuity but no survey or daily lock gates play.

## Local development

```bash
npm install
npm run dev
```

Product state and the active historical dataset are stored in D1. The service worker caches only the application shell. A blank local database reports that real market challenges are being prepared until a generated dataset is imported. Local previews use `TQZ-LOCAL-BETA`.

Hosted deployments require `BETA_INVITE_CODE_HASH`, `BETA_ACCESS_SECRET`, and `BETA_REPORT_TOKEN` in Sites runtime settings. The invite code itself is never committed.

## Quality checks

```bash
npm test
npm run lint
```

## Historical challenge generation

The v2 generator reuses checksum-verified Binance monthly archives and never relaxes a bucket when strict candidates are insufficient:

```bash
python scripts/generate_challenges.py outputs/binance outputs/challenges-v2.jsonl \
  --download-manifest outputs/binance/download-manifest.json

npx tsx scripts/validate_challenges.ts \
  outputs/challenges-v2.jsonl outputs/challenges-v2.manifest.json
```

The resulting `binance-spot-2026-07-v2` bank contains exactly 5,000 challenges: 4,000 continuation and 1,000 reversal setups, balanced BUY/SELL inside each interval and setup bucket. The manifest records rejection reasons, strict clarity metrics, source-symbol caps, and the output checksum.

Import uses a temporary bearer secret and idempotent batches of at most 25. Activation validates count, bucket balance, per-symbol caps, source spacing, and checksums, retires the previous dataset, and cancels only unfinished old attempts. Completed attempts, XP, streaks, statistics, and historical datasets are preserved.

```bash
python scripts/import_challenges.py https://example.com \
  outputs/challenges-v2.jsonl outputs/challenges-v2.manifest.json \
  --token "$CHALLENGE_IMPORT_TOKEN" --activate
```

Remove `CHALLENGE_IMPORT_ENABLED` and `CHALLENGE_IMPORT_TOKEN` immediately after activation.
