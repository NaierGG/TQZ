"""Upload a generated challenge bank to a protected Tqz deployment."""

from __future__ import annotations

import argparse
import hashlib
import json
import urllib.error
import urllib.request
from pathlib import Path


def post(url: str, token: str, payload: dict):
    body = json.dumps(payload, separators=(",", ":")).encode()
    request = urllib.request.Request(
        url,
        data=body,
        method="POST",
        headers={
            "Authorization": f"Bearer {token}",
            "Content-Type": "application/json",
            "User-Agent": "TqzImporter/1.0",
        },
    )
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read())
    except urllib.error.HTTPError as error:
        raise RuntimeError(f"Import request failed ({error.code}): {error.read().decode()}") from error


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("site_url")
    parser.add_argument("challenge_file", type=Path)
    parser.add_argument("manifest_file", type=Path)
    parser.add_argument("--token", required=True)
    parser.add_argument("--batch-size", type=int, default=25)
    parser.add_argument("--activate", action="store_true")
    args = parser.parse_args()
    if not 1 <= args.batch_size <= 25:
        raise ValueError("Batch size must be between 1 and 25")
    manifest = json.loads(args.manifest_file.read_text(encoding="utf-8"))
    challenge_sha = hashlib.sha256(args.challenge_file.read_bytes()).hexdigest()
    if challenge_sha != manifest.get("outputSha256"):
        raise RuntimeError("Challenge file checksum does not match its manifest")
    manifest_sha = hashlib.sha256(args.manifest_file.read_bytes()).hexdigest()
    dataset = {
        "id": manifest["datasetId"],
        "expectedCount": manifest["challengeCount"],
        "cutoffMonth": manifest["cutoffMonth"],
        "allowlist": manifest["allowlist"],
        "manifestSha256": manifest_sha,
        "ruleVersion": manifest["ruleVersion"],
        "historyCount": manifest["historyCount"],
        "futureCount": manifest["futureCount"],
    }
    batch = []
    batch_number = 0
    imported = 0
    with args.challenge_file.open(encoding="utf-8") as stream:
        for line in stream:
            batch.append(json.loads(line))
            if len(batch) == args.batch_size:
                result = post(
                    args.site_url.rstrip("/") + "/api/internal/challenges/import",
                    args.token,
                    {"dataset": dataset, "challenges": batch},
                )
                imported = int(result["importedCount"])
                batch_number += 1
                if batch_number % 10 == 0 or imported == dataset["expectedCount"]:
                    print(json.dumps({"imported": imported}), flush=True)
                batch = []
    if batch:
        result = post(
            args.site_url.rstrip("/") + "/api/internal/challenges/import",
            args.token,
            {"dataset": dataset, "challenges": batch},
        )
        imported = int(result["importedCount"])
    if imported != dataset["expectedCount"]:
        raise RuntimeError(f"Expected {dataset['expectedCount']} imports, received {imported}")
    if args.activate:
        result = post(
            args.site_url.rstrip("/") + "/api/internal/challenges/activate",
            args.token,
            {"datasetId": dataset["id"]},
        )
        print(json.dumps(result))


if __name__ == "__main__":
    main()
