import {
  actorFromRequest,
  getLearningState,
  requireBetaAccess,
  updateLearningFeedback,
  withActorCookie,
} from "../../../../db/game-store";

export async function GET(request: Request) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    return withActorCookie(Response.json(await getLearningState(actor.id)), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to load learning progress." },
      { status: error instanceof Error && error.message === "BETA_ACCESS_REQUIRED" ? 403 : 400 },
    );
  }
}

export async function POST(request: Request) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    const payload = (await request.json()) as {
      confidenceBefore?: number;
      confidenceAfter?: number;
      explanationHelpfulness?: number;
      feedbackText?: string;
    };
    return withActorCookie(Response.json(await updateLearningFeedback(actor.id, payload)), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to save learning feedback." },
      { status: error instanceof Error && error.message === "BETA_ACCESS_REQUIRED" ? 403 : 400 },
    );
  }
}
