import {
  assertChallengeImportAuthorized,
  importChallengeBatch,
} from "../../../../../db/game-store";
import type {
  ChallengeDatasetDescriptor,
  ChallengeImportRecord,
} from "../../../../../lib/challenge-dataset";

export async function POST(request: Request) {
  try {
    assertChallengeImportAuthorized(request);
    const payload = (await request.json()) as {
      dataset?: ChallengeDatasetDescriptor;
      challenges?: ChallengeImportRecord[];
    };
    if (!payload.dataset || !payload.challenges) {
      return Response.json({ error: "Dataset and challenges are required." }, { status: 400 });
    }
    return Response.json(await importChallengeBatch(payload.dataset, payload.challenges));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Import failed.";
    if (message === "IMPORT_DISABLED") return new Response(null, { status: 404 });
    if (message === "IMPORT_UNAUTHORIZED") {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
    return Response.json({ error: message }, { status: 400 });
  }
}
