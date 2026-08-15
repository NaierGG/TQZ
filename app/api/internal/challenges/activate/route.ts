import {
  activateChallengeDataset,
  assertChallengeImportAuthorized,
} from "../../../../../db/game-store";

export async function POST(request: Request) {
  try {
    assertChallengeImportAuthorized(request);
    const payload = (await request.json()) as { datasetId?: string };
    if (!payload.datasetId) {
      return Response.json({ error: "Dataset id is required." }, { status: 400 });
    }
    return Response.json(await activateChallengeDataset(payload.datasetId));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Activation failed.";
    if (message === "IMPORT_DISABLED") return new Response(null, { status: 404 });
    if (message === "IMPORT_UNAUTHORIZED") {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
    return Response.json({ error: message }, { status: 400 });
  }
}
