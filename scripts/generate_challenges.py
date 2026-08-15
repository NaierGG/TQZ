"""Generate validated Blind Chart challenges from Binance Spot kline archives."""

from __future__ import annotations

import argparse
import csv
import hashlib
import json
import math
import random
import re
import zipfile
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Iterable

VISIBLE = 80
FUTURE = 15
INTERVAL_MS = {"15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000}
INTERVALS = set(INTERVAL_MS)
STABLE_BASES = {
    "USDC", "BUSD", "TUSD", "FDUSD", "DAI", "USDP", "USDS", "USD1",
    "AEUR", "EURI", "EUR", "GBP", "AUD", "BRL", "TRY", "BIDR", "IDRT",
    "UAH", "NGN", "RUB", "ZAR", "VAI",
}
LEVERAGED_SUFFIXES = ("UP", "DOWN", "BULL", "BEAR")


@dataclass(frozen=True)
class SourceFile:
    path: Path
    symbol: str
    interval: str
    checksum: str


def timestamp_ms(value: int) -> int:
    return value // 1_000 if value >= 100_000_000_000_000 else value


def checksum_for(path: Path) -> str:
    checksum_path = path.with_suffix(path.suffix + ".CHECKSUM")
    if not checksum_path.exists():
        raise ValueError(f"Missing checksum for {path.name}")
    expected = checksum_path.read_text(encoding="utf-8").strip().split()[0].lower()
    digest = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(chunk)
    actual = digest.hexdigest()
    if actual != expected:
        raise ValueError(f"Checksum mismatch for {path.name}")
    return actual


def discover(root: Path, allowed: set[str] | None = None) -> list[SourceFile]:
    pattern = re.compile(r"^([A-Z0-9]+)-(15m|1h|4h|1d)-\d{4}-\d{2}\.zip$")
    sources: list[SourceFile] = []
    for path in root.rglob("*.zip"):
        match = pattern.match(path.name)
        if not match:
            continue
        symbol, interval = match.groups()
        base = symbol.removesuffix("USDT")
        if (
            not symbol.endswith("USDT")
            or interval not in INTERVALS
            or base in STABLE_BASES
            or base.endswith(LEVERAGED_SUFFIXES)
            or (allowed is not None and symbol not in allowed)
        ):
            continue
        sources.append(SourceFile(path, symbol, interval, checksum_for(path)))
    return sorted(sources, key=lambda item: (item.symbol, item.interval, item.path.name))


def read_archive(source: SourceFile) -> list[dict[str, float | int | str]]:
    rows: list[dict[str, float | int | str]] = []
    with zipfile.ZipFile(source.path) as archive:
        names = [name for name in archive.namelist() if name.endswith(".csv")]
        if len(names) != 1:
            raise ValueError(f"Expected one CSV in {source.path}")
        with archive.open(names[0]) as raw:
            reader = csv.reader((line.decode("utf-8") for line in raw))
            for values in reader:
                if len(values) < 8 or not values[0].isdigit():
                    continue
                open_time = timestamp_ms(int(values[0]))
                open_price, high, low, close = map(float, values[1:5])
                quote_volume = float(values[7])
                if (
                    not all(math.isfinite(value) for value in (open_price, high, low, close, quote_volume))
                    or low <= 0
                    or high < max(open_price, close)
                    or low > min(open_price, close)
                ):
                    continue
                rows.append(
                    {
                        "open_time": open_time,
                        "open": open_price,
                        "high": high,
                        "low": low,
                        "close": close,
                        "quote_volume": quote_volume,
                        "source_file": source.path.name,
                        "source_sha256": source.checksum,
                    }
                )
    return rows


def continuous_segments(rows: Iterable[dict], interval: str) -> Iterable[list[dict]]:
    expected = INTERVAL_MS[interval]
    segment: list[dict] = []
    previous: int | None = None
    for row in rows:
        if row.get("duplicate"):
            if segment:
                yield segment
            segment = []
            previous = None
            continue
        current = int(row["open_time"])
        if previous is not None and current - previous != expected:
            if segment:
                yield segment
            segment = []
        segment.append(row)
        previous = current
    if segment:
        yield segment


def wilder_atr14(rows: list[dict]) -> float:
    if len(rows) < 15:
        raise ValueError("ATR(14) needs at least 15 candles")
    ranges = []
    for index in range(1, len(rows)):
        candle = rows[index]
        previous = float(rows[index - 1]["close"])
        ranges.append(
            max(
                float(candle["high"]) - float(candle["low"]),
                abs(float(candle["high"]) - previous),
                abs(float(candle["low"]) - previous),
            )
        )
    atr = sum(ranges[:14]) / 14
    for true_range in ranges[14:]:
        atr = ((atr * 13) + true_range) / 14
    return atr


def ema(values: list[float], period: int) -> float:
    alpha = 2 / (period + 1)
    value = values[0]
    for item in values[1:]:
        value = item * alpha + value * (1 - alpha)
    return value


def slope(values: list[float]) -> float:
    center = (len(values) - 1) / 2
    denominator = sum((index - center) ** 2 for index in range(len(values)))
    return sum((index - center) * value for index, value in enumerate(values)) / denominator


def classify(visible: list[dict], answer: str) -> str:
    closes = [float(row["close"]) for row in visible]
    midpoint = (
        max(float(row["high"]) for row in visible[-20:])
        + min(float(row["low"]) for row in visible[-20:])
    ) / 2
    votes = [
        "BUY" if ema(closes, 20) > ema(closes, 50) else "SELL",
        "BUY" if closes[-1] > closes[-11] else "SELL",
        "BUY" if closes[-1] > midpoint else "SELL",
        "BUY" if slope(closes[-20:]) > 0 else "SELL",
    ]
    return ("INSANE", "INSANE", "HARD", "NORMAL", "EASY")[votes.count(answer)]


def build_challenge(symbol: str, interval: str, window: list[dict]) -> dict | None:
    if len(window) != VISIBLE + FUTURE:
        return None
    visible, future = window[:VISIBLE], window[VISIBLE:]
    entry = float(visible[-1]["close"])
    barrier = wilder_atr14(visible)
    if not math.isfinite(barrier) or barrier <= 0:
        return None
    upper, lower = entry + barrier, entry - barrier
    answer: str | None = None
    hit_index = -1
    for index, candle in enumerate(future):
        hits_upper = float(candle["high"]) >= upper
        hits_lower = float(candle["low"]) <= lower
        if hits_upper and hits_lower:
            return None
        if hits_upper or hits_lower:
            answer = "BUY" if hits_upper else "SELL"
            hit_index = index
            break
    if answer is None:
        return None

    def normalize(candle: dict, index: int) -> dict:
        return {
            "i": index,
            "o": round(float(candle["open"]) / entry * 100, 5),
            "h": round(float(candle["high"]) / entry * 100, 5),
            "l": round(float(candle["low"]) / entry * 100, 5),
            "c": round(float(candle["close"]) / entry * 100, 5),
        }

    source_key = f"{symbol}:{interval}:{int(visible[0]['open_time'])}"
    source_files = sorted(
        {(str(row["source_file"]), str(row["source_sha256"])) for row in window}
    )
    return {
        "id": f"bc-{hashlib.sha256(source_key.encode()).hexdigest()[:24]}",
        "visible": [normalize(row, index) for index, row in enumerate(visible)],
        "future": [normalize(row, VISIBLE + index) for index, row in enumerate(future)],
        "correctSide": answer,
        "difficulty": classify(visible, answer),
        "barrierPct": round(barrier / entry * 100, 4),
        "hitIndex": hit_index,
        "privateSource": {
            "symbol": symbol,
            "interval": interval,
            "openTimeMs": int(visible[0]["open_time"]),
            "files": [{"name": name, "sha256": checksum} for name, checksum in source_files],
        },
    }


def load_allowlist(path: Path | None) -> tuple[set[str] | None, dict]:
    if path is None:
        return None, {}
    manifest = json.loads(path.read_text(encoding="utf-8"))
    symbols = manifest.get("allowlist")
    if not isinstance(symbols, list) or not symbols:
        raise ValueError("Download manifest has no allowlist")
    return set(map(str, symbols)), manifest


def generate(files: list[SourceFile], limit: int, seed: int) -> list[dict]:
    grouped: dict[tuple[str, str], list[SourceFile]] = defaultdict(list)
    for source in files:
        grouped[(source.symbol, source.interval)].append(source)
    buckets: dict[tuple[str, str], list[dict]] = defaultdict(list)
    seen: set[str] = set()
    for (symbol, interval), sources in sorted(grouped.items()):
        merged: dict[int, dict] = {}
        for source in sources:
            for row in read_archive(source):
                open_time = int(row["open_time"])
                if open_time in merged:
                    merged[open_time]["duplicate"] = True
                    continue
                merged[open_time] = row
        rows = [merged[key] for key in sorted(merged)]
        step = 10 if interval == "1d" else 40
        for segment in continuous_segments(rows, interval):
            for start in range(0, len(segment) - VISIBLE - FUTURE + 1, step):
                challenge = build_challenge(symbol, interval, segment[start : start + VISIBLE + FUTURE])
                if not challenge or challenge["id"] in seen:
                    continue
                seen.add(challenge["id"])
                buckets[(interval, challenge["correctSide"])].append(challenge)
    expected = [(interval, side) for interval in sorted(INTERVALS) for side in ("BUY", "SELL")]
    quota, remainder = divmod(limit, len(expected))
    selected: list[dict] = []
    rng = random.Random(seed)
    for index, key in enumerate(expected):
        bucket = buckets[key]
        rng.shuffle(bucket)
        needed = quota + (1 if index < remainder else 0)
        if len(bucket) < needed:
            raise ValueError(f"Insufficient {key} challenges: need {needed}, found {len(bucket)}")
        selected.extend(bucket[:needed])
    rng.shuffle(selected)
    return selected


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--download-manifest", type=Path)
    parser.add_argument("--limit", type=int, default=5_000)
    parser.add_argument("--seed", type=int, default=20260815)
    args = parser.parse_args()
    allowlist, download_manifest = load_allowlist(args.download_manifest)
    files = discover(args.input, allowlist)
    challenges = generate(files, args.limit, args.seed)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8", newline="\n") as output:
        for challenge in challenges:
            output.write(json.dumps(challenge, separators=(",", ":")) + "\n")
    distribution = Counter(
        (challenge["privateSource"]["interval"], challenge["correctSide"], challenge["difficulty"])
        for challenge in challenges
    )
    manifest = {
        "datasetId": f"binance-spot-{download_manifest.get('cutoffMonth', 'historical')}-v1",
        "source": "Binance Spot monthly klines",
        "cutoffMonth": download_manifest.get("cutoffMonth"),
        "allowlist": sorted(allowlist or {source.symbol for source in files}),
        "challengeCount": len(challenges),
        "archiveCount": len(files),
        "distribution": {"|".join(key): value for key, value in sorted(distribution.items())},
        "outputSha256": hashlib.sha256(args.output.read_bytes()).hexdigest(),
    }
    manifest_path = args.output.with_suffix(".manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(args.output), "manifest": str(manifest_path), **manifest}))


if __name__ == "__main__":
    main()
