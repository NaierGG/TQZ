"""Generate Blind Chart challenge JSONL from Binance public kline archives.

The input directory should contain Binance monthly Spot USDT kline zip files.
Raw symbols, timestamps, prices, and intervals are used only while generating the
private challenge bank and are never included in the public candle payload.
"""

from __future__ import annotations

import argparse
import json
import math
import random
import re
import statistics
import zipfile
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

import polars as pl

VISIBLE = 80
FUTURE = 15
INTERVALS = {"15m", "1h", "4h", "1d"}
STABLE_BASES = {"USDC", "BUSD", "TUSD", "FDUSD", "DAI", "USDP", "USDS"}
LEVERAGED_SUFFIXES = ("UP", "DOWN", "BULL", "BEAR")
COLUMNS = [
    "open_time", "open", "high", "low", "close", "volume", "close_time",
    "quote_volume", "trades", "taker_base", "taker_quote", "ignore",
]


@dataclass(frozen=True)
class SourceFile:
    path: Path
    symbol: str
    interval: str


def discover(root: Path) -> list[SourceFile]:
    sources: list[SourceFile] = []
    pattern = re.compile(r"^([A-Z0-9]+)-(15m|1h|4h|1d)-\d{4}-\d{2}\.zip$")
    for path in root.rglob("*.zip"):
        match = pattern.match(path.name)
        if not match:
            continue
        symbol, interval = match.groups()
        if not symbol.endswith("USDT") or interval not in INTERVALS:
            continue
        base = symbol.removesuffix("USDT")
        if base in STABLE_BASES or base.endswith(LEVERAGED_SUFFIXES):
            continue
        sources.append(SourceFile(path, symbol, interval))
    return sorted(sources, key=lambda item: str(item.path))


def read_archive(source: SourceFile) -> pl.DataFrame:
    with zipfile.ZipFile(source.path) as archive:
        names = [name for name in archive.namelist() if name.endswith(".csv")]
        if len(names) != 1:
            raise ValueError(f"Expected one CSV in {source.path}")
        with archive.open(names[0]) as stream:
            frame = pl.read_csv(stream, has_header=False, new_columns=COLUMNS)
    return frame.select(
        pl.col("open_time").cast(pl.Int64),
        *[pl.col(name).cast(pl.Float64) for name in ("open", "high", "low", "close", "quote_volume")],
    ).filter(
        (pl.col("high") >= pl.max_horizontal("open", "close"))
        & (pl.col("low") <= pl.min_horizontal("open", "close"))
        & (pl.col("low") > 0)
    )


def top_symbols(files: list[SourceFile], count: int) -> set[str]:
    daily = defaultdict(list)
    for source in files:
        if source.interval != "1d":
            continue
        daily[source.symbol].extend(read_archive(source)["quote_volume"].to_list())
    ranked = sorted(
        ((statistics.median(values), symbol) for symbol, values in daily.items() if values),
        reverse=True,
    )
    return {symbol for _, symbol in ranked[:count]}


def atr14(rows: list[dict[str, float]]) -> float:
    ranges = []
    for index in range(len(rows) - 14, len(rows)):
        candle = rows[index]
        previous = rows[index - 1]["close"]
        ranges.append(max(candle["high"] - candle["low"], abs(candle["high"] - previous), abs(candle["low"] - previous)))
    return sum(ranges) / len(ranges)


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


def classify(visible: list[dict[str, float]], answer: str) -> str:
    closes = [row["close"] for row in visible]
    midpoint = (max(row["high"] for row in visible[-20:]) + min(row["low"] for row in visible[-20:])) / 2
    votes = [
        "BUY" if ema(closes, 20) > ema(closes, 50) else "SELL",
        "BUY" if closes[-1] > closes[-11] else "SELL",
        "BUY" if closes[-1] > midpoint else "SELL",
        "BUY" if slope(closes[-20:]) > 0 else "SELL",
    ]
    matches = votes.count(answer)
    return ("INSANE", "INSANE", "HARD", "NORMAL", "EASY")[matches]


def build_challenge(symbol: str, interval: str, rows: list[dict[str, float]], start: int) -> dict | None:
    window = rows[start : start + VISIBLE + FUTURE]
    if len(window) != VISIBLE + FUTURE:
        return None
    visible, future = window[:VISIBLE], window[VISIBLE:]
    entry = visible[-1]["close"]
    barrier = atr14(visible)
    if not math.isfinite(barrier) or barrier <= 0:
        return None
    upper, lower = entry + barrier, entry - barrier
    answer = None
    hit_index = -1
    for index, candle in enumerate(future):
        hits_upper = candle["high"] >= upper
        hits_lower = candle["low"] <= lower
        if hits_upper and hits_lower:
            return None
        if hits_upper or hits_lower:
            answer = "BUY" if hits_upper else "SELL"
            hit_index = index
            break
    if answer is None:
        return None

    def normalize(candle: dict[str, float], index: int) -> dict:
        return {
            "i": index,
            "o": round(candle["open"] / entry * 100, 5),
            "h": round(candle["high"] / entry * 100, 5),
            "l": round(candle["low"] / entry * 100, 5),
            "c": round(candle["close"] / entry * 100, 5),
        }

    source_key = f"{symbol}:{interval}:{int(visible[0]['open_time'])}"
    return {
        "id": f"bc-{abs(hash(source_key)):016x}",
        "visible": [normalize(row, index) for index, row in enumerate(visible)],
        "future": [normalize(row, VISIBLE + index) for index, row in enumerate(future)],
        "correctSide": answer,
        "difficulty": classify(visible, answer),
        "barrierPct": round(barrier / entry * 100, 4),
        "hitIndex": hit_index,
        "privateSource": {"symbol": symbol, "interval": interval, "openTime": int(visible[0]["open_time"])},
    }


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--limit", type=int, default=50_000)
    parser.add_argument("--top-assets", type=int, default=25)
    parser.add_argument("--seed", type=int, default=20260814)
    args = parser.parse_args()

    files = discover(args.input)
    allowed = top_symbols(files, args.top_assets)
    grouped: dict[tuple[str, str], list[SourceFile]] = defaultdict(list)
    for source in files:
        if source.symbol in allowed:
            grouped[(source.symbol, source.interval)].append(source)

    generated = []
    for (symbol, interval), sources in grouped.items():
        frame = pl.concat([read_archive(source) for source in sources]).unique("open_time").sort("open_time")
        rows = frame.to_dicts()
        step = 10 if interval == "1d" else 40
        for start in range(0, len(rows) - VISIBLE - FUTURE + 1, step):
            challenge = build_challenge(symbol, interval, rows, start)
            if challenge:
                generated.append(challenge)

    random.Random(args.seed).shuffle(generated)
    buckets: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    for challenge in generated:
        key = (challenge["privateSource"]["interval"], challenge["correctSide"], challenge["difficulty"])
        buckets[key].append(challenge)
    per_bucket = max(1, args.limit // max(len(buckets), 1))
    balanced = [item for bucket in buckets.values() for item in bucket[:per_bucket]][: args.limit]
    random.Random(args.seed).shuffle(balanced)

    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8") as output:
        for challenge in balanced:
            output.write(json.dumps(challenge, separators=(",", ":")) + "\n")
    print(json.dumps({"files": len(files), "assets": len(allowed), "generated": len(balanced), "output": str(args.output)}))


if __name__ == "__main__":
    main()
