import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

import {
  type ChallengeImportRecord,
  validateChallengeImport,
  validateDatasetDescriptor,
} from "../lib/challenge-dataset";

type GeneratedManifest = {
  datasetId: string;
  ruleVersion: "clear-direction-v2";
  cutoffMonth: string;
  allowlist: string[];
  challengeCount: number;
  historyCount: 80;
  futureCount: 10;
  outputSha256: string;
};

const EXPECTED_GROUPS: Record<string, number> = {
  "15m|BUY|CONTINUATION": 700,
  "15m|SELL|CONTINUATION": 700,
  "15m|BUY|REVERSAL": 175,
  "15m|SELL|REVERSAL": 175,
  "1h|BUY|CONTINUATION": 700,
  "1h|SELL|CONTINUATION": 700,
  "1h|BUY|REVERSAL": 175,
  "1h|SELL|REVERSAL": 175,
  "4h|BUY|CONTINUATION": 500,
  "4h|SELL|CONTINUATION": 500,
  "4h|BUY|REVERSAL": 125,
  "4h|SELL|REVERSAL": 125,
  "1d|BUY|CONTINUATION": 100,
  "1d|SELL|CONTINUATION": 100,
  "1d|BUY|REVERSAL": 25,
  "1d|SELL|REVERSAL": 25,
};

const INTERVAL_MS = { "15m": 900_000, "1h": 3_600_000, "4h": 14_400_000, "1d": 86_400_000 } as const;

async function main() {
  const challengePath = process.argv[2];
  const manifestPath = process.argv[3];
  if (!challengePath || !manifestPath) {
    throw new Error("Usage: tsx scripts/validate_challenges.ts <challenges.jsonl> <manifest.json>");
  }

  const manifestBytes = readFileSync(manifestPath);
  const manifest = JSON.parse(manifestBytes.toString("utf8")) as GeneratedManifest;
  validateDatasetDescriptor({
    id: manifest.datasetId,
    expectedCount: manifest.challengeCount,
    cutoffMonth: manifest.cutoffMonth,
    allowlist: manifest.allowlist,
    manifestSha256: createHash("sha256").update(manifestBytes).digest("hex"),
    ruleVersion: manifest.ruleVersion,
    historyCount: manifest.historyCount,
    futureCount: manifest.futureCount,
  });

  const ids = new Set<string>();
  const groups = new Map<string, number>();
  const symbolCounts = new Map<string, number>();
  const sourceTimes = new Map<string, number[]>();
  const challengeHash = createHash("sha256");
  const hashStream = createReadStream(challengePath);
  for await (const chunk of hashStream) challengeHash.update(chunk);

  let count = 0;
  const lines = createInterface({ input: createReadStream(challengePath), crlfDelay: Infinity });
  for await (const line of lines) {
    if (!line.trim()) continue;
    const challenge = JSON.parse(line) as ChallengeImportRecord;
    try {
      validateChallengeImport(challenge);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`Challenge ${challenge.id} at line ${count + 1}: ${message}`);
    }
    if (ids.has(challenge.id)) throw new Error(`Duplicate challenge id: ${challenge.id}`);
    ids.add(challenge.id);
    const group = `${challenge.privateSource.interval}|${challenge.correctSide}|${challenge.setupType}`;
    groups.set(group, (groups.get(group) ?? 0) + 1);
    const symbol = challenge.privateSource.symbol;
    symbolCounts.set(symbol, (symbolCounts.get(symbol) ?? 0) + 1);
    const sourceKey = `${symbol}|${challenge.privateSource.interval}`;
    const times = sourceTimes.get(sourceKey) ?? [];
    times.push(challenge.privateSource.openTimeMs);
    sourceTimes.set(sourceKey, times);
    count += 1;
  }

  if (count !== manifest.challengeCount) {
    throw new Error(`Expected ${manifest.challengeCount} challenges, found ${count}.`);
  }
  const actualHash = challengeHash.digest("hex");
  if (actualHash !== manifest.outputSha256) throw new Error("Challenge file checksum does not match manifest.");
  for (const [group, expected] of Object.entries(EXPECTED_GROUPS)) {
    const actual = groups.get(group) ?? 0;
    if (actual !== expected) throw new Error(`${group} contains ${actual} challenges instead of ${expected}.`);
  }
  for (const [symbol, symbolCount] of symbolCounts) {
    if (symbolCount > 300) throw new Error(`${symbol} exceeds the 300 challenge limit.`);
  }
  for (const [sourceKey, times] of sourceTimes) {
    const interval = sourceKey.split("|")[1] as keyof typeof INTERVAL_MS;
    times.sort((left, right) => left - right);
    for (let index = 1; index < times.length; index += 1) {
      if (times[index] - times[index - 1] < INTERVAL_MS[interval] * 30) {
        throw new Error(`${sourceKey} contains overlapping selected windows.`);
      }
    }
  }

  console.log(
    JSON.stringify({
      datasetId: manifest.datasetId,
      challenges: count,
      uniqueIds: ids.size,
      sha256: actualHash,
      groups: Object.fromEntries([...groups].sort()),
      symbols: Object.fromEntries([...symbolCounts].sort()),
    }),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
