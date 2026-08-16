# Tqz

Tqz is a mobile-first PWA that turns anonymous candlestick windows into five-second BUY-or-SELL challenges. The browser receives only normalized OHLC indices; symbol, exchange, timeframe, date, raw price, and future candles stay server-side until the call is locked.

The closed beta uses a matched seven-day learning program: Day 1 includes 10 uncoached diagnostic calls and 5 coached calls, Days 2–6 unlock 5 coached calls per day, and Day 7 unlocks the 10-call assessment before freeplay. Explanations separate the visible setup from the barrier outcome so neutral structures are not presented as directional guarantees. Production access is protected by a shared invite code and a signed 30-day cookie; ChatGPT sign-in remains optional for preserving a guest profile across devices.

## Local development

```bash
npm install
npm run dev
```

Product state and the active historical challenge dataset are stored in D1, while the service worker caches only the application shell. A blank local database reports that real market challenges are being prepared until a generated dataset is imported.

Local previews use `TQZ-LOCAL-BETA`. Hosted deployments require `BETA_INVITE_CODE_HASH`, `BETA_ACCESS_SECRET`, and `BETA_REPORT_TOKEN` in Sites runtime settings. The invite code itself is never committed. The aggregate, non-identifying beta report is available from `/api/internal/beta/report` with the report bearer token.

## Quality checks

```bash
npm test
npm run lint
```

## Historical challenge generation

Download and checksum-verify the Binance Spot monthly kline archives, then generate the balanced challenge bank:

```bash
python scripts/download_binance_data.py outputs/binance --start 2020-01 --top-assets 25
python scripts/generate_challenges.py outputs/binance outputs/challenges.jsonl \
  --download-manifest outputs/binance/download-manifest.json --limit 5000
```

The downloader ranks active Spot USDT assets by median daily quote volume, verifies every official SHA-256 checksum, and records the fixed 25-symbol allowlist. The generator normalizes timestamp units, rejects gaps and invalid OHLC rows, computes Wilder ATR(14), removes ambiguous/no-hit windows, normalizes entry close to 100, assigns bootstrap difficulty, and balances the four intervals and BUY/SELL outcomes. Import is performed through the temporary protected dataset route; source metadata never appears in public challenge responses.

Before deployment, validate all 5,000 records with the same rules used by the import API:

```bash
npx tsx scripts/validate_challenges.ts outputs/challenges.jsonl outputs/challenges.manifest.json
```

Set a temporary `CHALLENGE_IMPORT_TOKEN` and `CHALLENGE_IMPORT_ENABLED=true` on the deployment, upload idempotent batches of 25, activate only after the server-side count and balance checks pass, then remove both values. The importer returns 404 unless the explicit enable flag is present:

```bash
python scripts/import_challenges.py https://example.com \
  outputs/challenges.jsonl outputs/challenges.manifest.json \
  --token "$CHALLENGE_IMPORT_TOKEN" --activate
```
