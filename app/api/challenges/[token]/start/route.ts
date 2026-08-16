import { actorFromRequest, requireBetaAccess, startChallenge, withActorCookie } from "../../../../../db/game-store";

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    const { token } = await context.params;
    const started = await startChallenge(actor, token, request.headers.get("x-tqz-session")?.slice(0, 64));
    return withActorCookie(Response.json(started), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to start chart." },
      { status: error instanceof Error && error.message === "BETA_ACCESS_REQUIRED" ? 403 : 400 },
    );
  }
}
