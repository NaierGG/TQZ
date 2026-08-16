import { actorFromRequest, prepareChallenge, requireBetaAccess, withActorCookie } from "../../../../db/game-store";

export async function POST(request: Request) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    const challenge = await prepareChallenge(actor);
    return withActorCookie(Response.json(challenge), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to prepare chart." },
      { status: error instanceof Error && error.message === "BETA_ACCESS_REQUIRED" ? 403 : 500 },
    );
  }
}
