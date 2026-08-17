"""Generate directionally clear Tqz v2 challenges from Binance Spot archives."""

from __future__ import annotations

import argparse
import bisect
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
PLAY_VISIBLE = 30
FUTURE = 10
RULE_VERSION = "clear-direction-v2"
INTERVAL_MS = {"15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000}
SCAN_STEPS = {"15m": 20, "1h": 10, "4h": 2, "1d": 1}
INTERVAL_TOTALS = {"15m": 1_750, "1h": 1_750, "4h": 1_250, "1d": 250}
SYMBOL_LIMIT = 300
MIN_SOURCE_GAP = 30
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
            or base in STABLE_BASES
            or base.endswith(LEVERAGED_SUFFIXES)
            or (allowed is not None and symbol not in allowed)
        ):
            continue
        sources.append(SourceFile(path, symbol, interval, checksum_for(path)))
    return sorted(sources, key=lambda item: (item.symbol, item.interval, item.path.name))


def read_archive(source: SourceFile) -> list[dict]:
    rows: list[dict] = []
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
                rows.append({
                    "open_time": open_time,
                    "open": open_price,
                    "high": high,
                    "low": low,
                    "close": close,
                    "quote_volume": quote_volume,
                    "source_file": source.path.name,
                    "source_sha256": source.checksum,
                })
    return rows


def continuous_segments(rows: Iterable[dict], interval: str) -> Iterable[list[dict]]:
    expected = INTERVAL_MS[interval]
    segment: list[dict] = []
    previous: int | None = None
    for row in rows:
        if row.get("duplicate"):
            if segment:
                yield segment
            segment, previous = [], None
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
    ranges = []
    for index in range(1, len(rows)):
        candle = rows[index]
        previous = float(rows[index - 1]["close"])
        ranges.append(max(
            float(candle["high"]) - float(candle["low"]),
            abs(float(candle["high"]) - previous),
            abs(float(candle["low"]) - previous),
        ))
    if len(ranges) < 14:
        return 0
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


def regression(values: list[float]) -> tuple[float, float]:
    center = (len(values) - 1) / 2
    mean = sum(values) / len(values)
    denominator = sum((index - center) ** 2 for index in range(len(values)))
    numerator = sum((index - center) * (value - mean) for index, value in enumerate(values))
    variance = sum((value - mean) ** 2 for value in values)
    slope = numerator / denominator if denominator else 0
    r_squared = numerator * numerator / (denominator * variance) if denominator and variance else 0
    return slope, r_squared


def path_efficiency(values: list[float], start: float | None = None) -> float:
    points = ([start] if start is not None else []) + values
    path = sum(abs(points[index] - points[index - 1]) for index in range(1, len(points)))
    return abs(points[-1] - points[0]) / path if path else 0


def future_signal(future: list[dict], entry: float, atr: float) -> tuple[dict | None, str]:
    final_delta = float(future[-1]["close"]) - entry
    if final_delta == 0:
        return None, "future_flat"
    sign = 1 if final_delta > 0 else -1
    side = "BUY" if sign > 0 else "SELL"
    magnitude = abs(final_delta) / atr
    agreeing_closes = sum(sign * (float(candle["close"]) - entry) > 0 for candle in future)
    efficiency = path_efficiency([float(candle["close"]) for candle in future], entry)
    adverse = max(
        0,
        *(entry - float(candle["low"]) if sign > 0 else float(candle["high"]) - entry for candle in future),
    ) / atr
    if magnitude < 1.25:
        return None, "future_too_small"
    if agreeing_closes < 7:
        return None, "future_not_persistent"
    if efficiency < 0.40:
        return None, "future_inefficient"
    if adverse > 0.75:
        return None, "future_adverse_wick"
    score = min(100.0, (
        min(magnitude / 3, 1) * 35
        + efficiency * 30
        + agreeing_closes / FUTURE * 20
        + (1 - adverse / 0.75) * 15
    ))
    return {
        "side": side,
        "sign": sign,
        "magnitude": magnitude,
        "agreeingCloses": agreeing_closes,
        "efficiency": efficiency,
        "adverseAtr": adverse,
        "score": score,
        "marketMovePct": final_delta / entry * 100,
    }, "accepted"


def setup_signal(visible: list[dict], atr: float, future: dict) -> tuple[dict | None, str]:
    play = visible[-PLAY_VISIBLE:]
    closes = [float(row["close"]) for row in play]
    sign = int(future["sign"])
    net_atr = sign * (closes[-1] - closes[0]) / atr
    slope, r_squared = regression(closes[-20:])
    regression_atr = sign * slope * 19 / atr
    ema_gap_atr = sign * (ema(closes, 8) - ema(closes, 21)) / atr
    efficiency = path_efficiency(closes[-20:])
    if (
        net_atr >= 1.0
        and regression_atr >= 0.8
        and ema_gap_atr >= 0.10
        and r_squared >= 0.35
        and efficiency >= 0.25
    ):
        strong = (
            net_atr >= 1.5
            and regression_atr >= 1.2
            and r_squared >= 0.55
            and efficiency >= 0.35
            and float(future["magnitude"]) >= 2.0
        )
        score = min(100.0, (
            min(net_atr / 3, 1) * 25
            + min(regression_atr / 2.5, 1) * 25
            + min(ema_gap_atr / 0.5, 1) * 15
            + r_squared * 20
            + efficiency * 15
        ))
        return {
            "setupType": "CONTINUATION",
            "difficulty": "EASY" if strong else "NORMAL",
            "score": score,
            "metrics": {
                "netAtr": net_atr,
                "regressionAtr": regression_atr,
                "emaGapAtr": ema_gap_atr,
                "rSquared": r_squared,
                "efficiency": efficiency,
            },
        }, "accepted"

    recent = play[-20:]
    prior_atr = sign * (closes[-1] - closes[-13]) / atr
    reference = (
        min(float(row["low"]) for row in recent)
        if sign > 0
        else max(float(row["high"]) for row in recent)
    )
    distance_atr = abs(closes[-1] - reference) / atr
    touch_indexes = [
        index for index, row in enumerate(recent)
        if (
            abs(float(row["low"]) - reference) <= atr * 0.5
            if sign > 0
            else abs(float(row["high"]) - reference) <= atr * 0.5
        )
    ]
    separated_touches = any(
        later - earlier >= 3
        for position, earlier in enumerate(touch_indexes)
        for later in touch_indexes[position + 1:]
    )
    if prior_atr <= -1.25 and distance_atr <= 0.35 and separated_touches:
        score = min(100.0, (
            min(abs(prior_atr) / 3, 1) * 40
            + (1 - distance_atr / 0.35) * 30
            + min(len(touch_indexes) / 4, 1) * 30
        ))
        return {
            "setupType": "REVERSAL",
            "difficulty": "HARD",
            "score": score,
            "metrics": {
                "priorMoveAtr": prior_atr,
                "distanceAtr": distance_atr,
                "touches": len(touch_indexes),
            },
        }, "accepted"
    return None, "setup_unclear"


def build_challenge(symbol: str, interval: str, window: list[dict]) -> tuple[dict | None, str]:
    if len(window) != VISIBLE + FUTURE:
        return None, "bad_window"
    visible, future = window[:VISIBLE], window[VISIBLE:]
    entry = float(visible[-1]["close"])
    atr = wilder_atr14(visible)
    if not math.isfinite(atr) or atr <= 0:
        return None, "bad_atr"
    future_result, reason = future_signal(future, entry, atr)
    if not future_result:
        return None, reason
    setup, reason = setup_signal(visible, atr, future_result)
    if not setup:
        return None, reason

    def normalize(candle: dict, index: int) -> dict:
        return {
            "i": index,
            "o": round(float(candle["open"]) / entry * 100, 5),
            "h": round(float(candle["high"]) / entry * 100, 5),
            "l": round(float(candle["low"]) / entry * 100, 5),
            "c": round(float(candle["close"]) / entry * 100, 5),
        }

    source_key = f"{RULE_VERSION}:{symbol}:{interval}:{int(visible[0]['open_time'])}"
    source_files = sorted({
        (str(row["source_file"]), str(row["source_sha256"])) for row in window
    })
    return {
        "id": f"bc-{hashlib.sha256(source_key.encode()).hexdigest()[:24]}",
        "visible": [normalize(row, index) for index, row in enumerate(visible)],
        "future": [normalize(row, VISIBLE + index) for index, row in enumerate(future)],
        "correctSide": future_result["side"],
        "difficulty": setup["difficulty"],
        "setupType": setup["setupType"],
        "atrPct": round(atr / entry * 100, 5),
        "marketMovePct": round(float(future_result["marketMovePct"]), 5),
        "clarityScore": round((float(future_result["score"]) + float(setup["score"])) / 2, 3),
        "ruleVersion": RULE_VERSION,
        "privateMetrics": {"future": future_result, "setup": setup["metrics"]},
        "privateSource": {
            "symbol": symbol,
            "interval": interval,
            "openTimeMs": int(visible[0]["open_time"]),
            "files": [{"name": name, "sha256": checksum} for name, checksum in source_files],
        },
    }, "accepted"


def load_allowlist(path: Path | None) -> tuple[set[str] | None, dict]:
    if path is None:
        return None, {}
    manifest = json.loads(path.read_text(encoding="utf-8"))
    symbols = manifest.get("allowlist")
    if not isinstance(symbols, list) or not symbols:
        raise ValueError("Download manifest has no allowlist")
    return set(map(str, symbols)), manifest


def bucket_quota(interval: str, setup_type: str) -> int:
    setup_total = int(INTERVAL_TOTALS[interval] * (0.8 if setup_type == "CONTINUATION" else 0.2))
    return setup_total // 2


def metric_summary(values: list[float]) -> dict[str, float]:
    ordered = sorted(values)

    def percentile(fraction: float) -> float:
        position = (len(ordered) - 1) * fraction
        lower = int(position)
        upper = min(lower + 1, len(ordered) - 1)
        weight = position - lower
        return ordered[lower] * (1 - weight) + ordered[upper] * weight

    return {
        "min": round(ordered[0], 5),
        "p10": round(percentile(0.10), 5),
        "median": round(percentile(0.50), 5),
        "p90": round(percentile(0.90), 5),
        "max": round(ordered[-1], 5),
    }


def generate(files: list[SourceFile], seed: int) -> tuple[list[dict], Counter, dict]:
    grouped: dict[tuple[str, str], list[SourceFile]] = defaultdict(list)
    for source in files:
        grouped[(source.symbol, source.interval)].append(source)
    buckets: dict[tuple[str, str, str], list[dict]] = defaultdict(list)
    reject_reasons: Counter = Counter()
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
        for segment in continuous_segments(rows, interval):
            for start in range(0, len(segment) - VISIBLE - FUTURE + 1, SCAN_STEPS[interval]):
                challenge, reason = build_challenge(
                    symbol,
                    interval,
                    segment[start:start + VISIBLE + FUTURE],
                )
                reject_reasons[reason] += 1
                if not challenge or challenge["id"] in seen:
                    continue
                seen.add(challenge["id"])
                buckets[(interval, challenge["correctSide"], challenge["setupType"])].append(challenge)

    rng = random.Random(seed)
    for bucket in buckets.values():
        rng.shuffle(bucket)
        bucket.sort(key=lambda item: item["clarityScore"], reverse=True)

    selected: list[dict] = []
    symbol_counts: Counter = Counter()
    selected_times: dict[tuple[str, str], list[int]] = defaultdict(list)
    bucket_counts: Counter = Counter()
    requirements = [
        (interval, side, setup_type, bucket_quota(interval, setup_type))
        for interval in INTERVAL_TOTALS
        for setup_type in ("REVERSAL", "CONTINUATION")
        for side in ("BUY", "SELL")
    ]
    requirements.sort(key=lambda item: len(buckets[(item[0], item[1], item[2])]))

    for interval, side, setup_type, needed in requirements:
        key = (interval, side, setup_type)
        for challenge in buckets[key]:
            if bucket_counts[key] >= needed:
                break
            symbol = challenge["privateSource"]["symbol"]
            if symbol_counts[symbol] >= SYMBOL_LIMIT:
                continue
            times = selected_times[(symbol, interval)]
            open_time = int(challenge["privateSource"]["openTimeMs"])
            position = bisect.bisect_left(times, open_time)
            neighbors = times[max(0, position - 1):position + 1]
            minimum_gap_ms = INTERVAL_MS[interval] * MIN_SOURCE_GAP
            if any(abs(open_time - other) < minimum_gap_ms for other in neighbors):
                continue
            bisect.insort(times, open_time)
            symbol_counts[symbol] += 1
            bucket_counts[key] += 1
            selected.append(challenge)
        if bucket_counts[key] != needed:
            raise ValueError(
                f"Insufficient strict candidates for {key}: need {needed}, selected {bucket_counts[key]}, pool {len(buckets[key])}"
            )

    if len(selected) != 5_000:
        raise ValueError(f"Expected 5,000 selected challenges, found {len(selected)}")
    rng.shuffle(selected)
    pool_summary = {"|".join(key): len(value) for key, value in sorted(buckets.items())}
    return selected, reject_reasons, {"pool": pool_summary, "symbolCounts": dict(sorted(symbol_counts.items()))}


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("input", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--download-manifest", type=Path)
    parser.add_argument("--seed", type=int, default=20260817)
    args = parser.parse_args()
    allowlist, download_manifest = load_allowlist(args.download_manifest)
    files = discover(args.input, allowlist)
    challenges, rejects, selection = generate(files, args.seed)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    with args.output.open("w", encoding="utf-8", newline="\n") as output:
        for challenge in challenges:
            output.write(json.dumps(challenge, separators=(",", ":")) + "\n")
    distribution = Counter(
        (
            challenge["privateSource"]["interval"],
            challenge["correctSide"],
            challenge["setupType"],
            challenge["difficulty"],
        )
        for challenge in challenges
    )
    clarity_metrics = {
        "atrPct": metric_summary([float(challenge["atrPct"]) for challenge in challenges]),
        "absoluteMarketMovePct": metric_summary([abs(float(challenge["marketMovePct"])) for challenge in challenges]),
        "futureMoveAtr": metric_summary([float(challenge["privateMetrics"]["future"]["magnitude"]) for challenge in challenges]),
        "futureEfficiency": metric_summary([float(challenge["privateMetrics"]["future"]["efficiency"]) for challenge in challenges]),
        "futureAdverseWickAtr": metric_summary([float(challenge["privateMetrics"]["future"]["adverseAtr"]) for challenge in challenges]),
        "clarityScore": metric_summary([float(challenge["clarityScore"]) for challenge in challenges]),
    }
    manifest = {
        "datasetId": f"binance-spot-{download_manifest.get('cutoffMonth', 'historical')}-v2",
        "ruleVersion": RULE_VERSION,
        "source": "Binance Spot monthly klines",
        "cutoffMonth": download_manifest.get("cutoffMonth"),
        "allowlist": sorted(allowlist or {source.symbol for source in files}),
        "challengeCount": len(challenges),
        "archiveCount": len(files),
        "historyCount": VISIBLE,
        "playHistoryCount": PLAY_VISIBLE,
        "futureCount": FUTURE,
        "distribution": {"|".join(key): value for key, value in sorted(distribution.items())},
        "clarityMetrics": clarity_metrics,
        "rejections": dict(sorted(rejects.items())),
        **selection,
        "outputSha256": hashlib.sha256(args.output.read_bytes()).hexdigest(),
    }
    manifest_path = args.output.with_suffix(".manifest.json")
    manifest_path.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({"output": str(args.output), "manifest": str(manifest_path), "challengeCount": len(challenges)}))


if __name__ == "__main__":
    main()
