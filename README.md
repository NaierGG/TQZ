# Blind Chart

Blind Chart is a mobile-first PWA that turns anonymous candlestick windows into five-second BUY-or-SELL challenges. The browser receives only normalized OHLC indices; symbol, exchange, timeframe, date, raw price, and future candles stay server-side until the call is locked.

## Local development

```bash
npm install
npm run dev
```

The local Cloudflare D1 binding seeds a deterministic challenge bank and a demo weekly leaderboard on first use. Product state is stored in D1, while the service worker caches only the application shell.

## Quality checks

```bash
npm test
npm run lint
```

## Historical challenge generation

Download Binance Spot monthly kline archives, install `scripts/requirements.txt`, and run:

```bash
python scripts/generate_challenges.py /path/to/archives data/challenges.jsonl --limit 50000
```

The generator validates OHLC rows, computes Wilder ATR(14), rejects ambiguous/no-hit windows, normalizes the entry close to 100, assigns bootstrap difficulty, and balances the output. `privateSource` must be imported into a private table or removed before any public API response.
