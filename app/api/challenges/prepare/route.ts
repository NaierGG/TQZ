import { actorFromRequest, prepareChallenge, requireBetaAccess, withActorCookie } from "../../../../db/game-store";

export async function POST(request: Request) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    const challenge = await prepareChallenge(actor);
    return withActorCookie(Response.json(challenge), actor);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to prepare chart.";
    return Response.json(
      { error: message },
      { status: message === "BETA_ACCESS_REQUIRED" ? 403 : message === "LEARNING_DAY_LOCKED" ? 423 : 500 },
    );
  }
}
