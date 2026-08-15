import { createHash } from "node:crypto";
import { createReadStream, readFileSync } from "node:fs";
import { createInterface } from "node:readline";

import {
  DATASET_INTERVALS,
  type ChallengeImportRecord,
  validateChallengeImport,
  validateDatasetDescriptor,
} from "../lib/challenge-dataset";

type GeneratedManifest = {
  datasetId: string;
  cutoffMonth: string;
  allowlist: string[];
  challengeCount: number;
  outputSha256: string;
};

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
  });

  const ids = new Set<string>();
  const groups = new Map<string, number>();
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
    const group = `${challenge.privateSource.interval}|${challenge.correctSide}`;
    groups.set(group, (groups.get(group) ?? 0) + 1);
    count += 1;
  }

  if (count !== manifest.challengeCount) {
    throw new Error(`Expected ${manifest.challengeCount} challenges, found ${count}.`);
  }
  const actualHash = challengeHash.digest("hex");
  if (actualHash !== manifest.outputSha256) throw new Error("Challenge file checksum does not match manifest.");
  for (const interval of DATASET_INTERVALS) {
    for (const side of ["BUY", "SELL"] as const) {
      const countForGroup = groups.get(`${interval}|${side}`) ?? 0;
      if (countForGroup !== 625) {
        throw new Error(`${interval}/${side} contains ${countForGroup} challenges instead of 625.`);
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
    }),
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
