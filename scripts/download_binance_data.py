"""Download and verify Binance Spot monthly kline archives for Blind Chart."""

from __future__ import annotations

import argparse
import calendar
import concurrent.futures
import hashlib
import json
import statistics
import time
import urllib.error
import urllib.parse
import urllib.request
from datetime import UTC, date, datetime
from pathlib import Path

API = "https://api.binance.com"
VISION = "https://data.binance.vision/data/spot/monthly/klines"
INTERVALS = ("15m", "1h", "4h", "1d")
STABLE_BASES = {
    "USDC", "BUSD", "TUSD", "FDUSD", "DAI", "USDP", "USDS", "USD1",
    "AEUR", "EURI", "EUR", "GBP", "AUD", "BRL", "TRY", "BIDR", "IDRT",
    "UAH", "NGN", "RUB", "ZAR", "VAI",
}
LEVERAGED_SUFFIXES = ("UP", "DOWN", "BULL", "BEAR")


def request_bytes(url: str, retries: int = 6) -> bytes:
    for attempt in range(retries):
        try:
            request = urllib.request.Request(url, headers={"User-Agent": "BlindChartData/1.0"})
            with urllib.request.urlopen(request, timeout=45) as response:
                return response.read()
        except urllib.error.HTTPError as error:
            if error.code == 404:
                raise
            if error.code not in {418, 429, 500, 502, 503, 504} or attempt == retries - 1:
                raise
            time.sleep(min(2**attempt, 20))
        except (TimeoutError, urllib.error.URLError):
            if attempt == retries - 1:
                raise
            time.sleep(min(2**attempt, 20))
    raise RuntimeError(f"Unable to download {url}")


def json_request(path: str, params: dict | None = None):
    query = "?" + urllib.parse.urlencode(params) if params else ""
    return json.loads(request_bytes(API + path + query))


def previous_month(today: date) -> str:
    first = today.replace(day=1)
    last_previous = first.fromordinal(first.toordinal() - 1)
    return last_previous.strftime("%Y-%m")


def months(start: str, end: str):
    year, month = map(int, start.split("-"))
    end_year, end_month = map(int, end.split("-"))
    while (year, month) <= (end_year, end_month):
        yield f"{year:04d}-{month:02d}"
        month += 1
        if month == 13:
            year += 1
            month = 1


def active_usdt_symbols() -> list[str]:
    data = json_request("/api/v3/exchangeInfo")
    symbols = []
    for item in data.get("symbols", []):
        symbol = str(item.get("symbol", ""))
        base = str(item.get("baseAsset", ""))
        if (
            item.get("status") == "TRADING"
            and item.get("quoteAsset") == "USDT"
            and item.get("isSpotTradingAllowed", True)
            and base not in STABLE_BASES
            and not base.endswith(LEVERAGED_SUFFIXES)
            and symbol.endswith("USDT")
        ):
            symbols.append(symbol)
    return sorted(set(symbols))


def daily_quote_volumes(symbol: str, start_ms: int, end_ms: int) -> tuple[str, list[float]]:
    cursor = start_ms
    volumes: list[float] = []
    while cursor <= end_ms:
        rows = json_request(
            "/api/v3/klines",
            {
                "symbol": symbol,
                "interval": "1d",
                "startTime": cursor,
                "endTime": end_ms,
                "limit": 1000,
            },
        )
        if not rows:
            break
        volumes.extend(float(row[7]) for row in rows)
        next_cursor = int(rows[-1][0]) + 86_400_000
        if next_cursor <= cursor:
            break
        cursor = next_cursor
        time.sleep(0.03)
    return symbol, volumes


def rank_symbols(symbols: list[str], start: str, cutoff: str, count: int, workers: int) -> list[str]:
    start_ms = int(datetime.strptime(start + "-01", "%Y-%m-%d").replace(tzinfo=UTC).timestamp() * 1000)
    year, month = map(int, cutoff.split("-"))
    end_ms = int(
        datetime(year, month, calendar.monthrange(year, month)[1], tzinfo=UTC).timestamp() * 1000
        + 86_400_000
        - 1
    )
    ranked = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=min(workers, 8)) as pool:
        futures = [pool.submit(daily_quote_volumes, symbol, start_ms, end_ms) for symbol in symbols]
        for index, future in enumerate(concurrent.futures.as_completed(futures), 1):
            symbol, values = future.result()
            if values:
                ranked.append((statistics.median(values), symbol))
            if index % 50 == 0:
                print(json.dumps({"rankingProgress": index, "symbols": len(symbols)}), flush=True)
    ranked.sort(reverse=True)
    return [symbol for _, symbol in ranked[:count]]


def download_archive(root: Path, symbol: str, interval: str, month: str) -> dict | None:
    filename = f"{symbol}-{interval}-{month}.zip"
    url = f"{VISION}/{symbol}/{interval}/{filename}"
    try:
        checksum_bytes = request_bytes(url + ".CHECKSUM")
    except urllib.error.HTTPError as error:
        if error.code == 404:
            return None
        raise
    expected = checksum_bytes.decode("utf-8").strip().split()[0].lower()
    target_dir = root / symbol / interval
    target_dir.mkdir(parents=True, exist_ok=True)
    target = target_dir / filename
    checksum_target = target.with_suffix(target.suffix + ".CHECKSUM")
    if target.exists() and hashlib.sha256(target.read_bytes()).hexdigest() == expected:
        checksum_target.write_bytes(checksum_bytes)
        return {"name": filename, "sha256": expected, "bytes": target.stat().st_size}
    payload = request_bytes(url)
    actual = hashlib.sha256(payload).hexdigest()
    if actual != expected:
        raise ValueError(f"Checksum mismatch for {filename}")
    target.write_bytes(payload)
    checksum_target.write_bytes(checksum_bytes)
    return {"name": filename, "sha256": actual, "bytes": len(payload)}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("output", type=Path)
    parser.add_argument("--start", default="2020-01")
    parser.add_argument("--cutoff", default=previous_month(date.today()))
    parser.add_argument("--top-assets", type=int, default=25)
    parser.add_argument("--workers", type=int, default=16)
    args = parser.parse_args()
    active = active_usdt_symbols()
    allowlist = rank_symbols(active, args.start, args.cutoff, args.top_assets, args.workers)
    jobs = [
        (symbol, interval, month)
        for symbol in allowlist
        for interval in INTERVALS
        for month in months(args.start, args.cutoff)
    ]
    downloaded: list[dict] = []
    with concurrent.futures.ThreadPoolExecutor(max_workers=args.workers) as pool:
        futures = {
            pool.submit(download_archive, args.output, symbol, interval, month): (symbol, interval, month)
            for symbol, interval, month in jobs
        }
        for index, future in enumerate(concurrent.futures.as_completed(futures), 1):
            result = future.result()
            if result:
                downloaded.append(result)
            if index % 250 == 0:
                print(json.dumps({"downloadProgress": index, "jobs": len(jobs)}), flush=True)
    manifest = {
        "source": "Binance Spot monthly klines",
        "startMonth": args.start,
        "cutoffMonth": args.cutoff,
        "activeCandidates": len(active),
        "allowlist": allowlist,
        "files": sorted(downloaded, key=lambda item: item["name"]),
        "fileCount": len(downloaded),
        "totalBytes": sum(int(item["bytes"]) for item in downloaded),
    }
    manifest_path = args.output / "download-manifest.json"
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"manifest": str(manifest_path), **{k: v for k, v in manifest.items() if k != "files"}}))


if __name__ == "__main__":
    main()
