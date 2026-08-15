import { actorFromRequest, startChallenge, withActorCookie } from "../../../../../db/game-store";

export async function POST(
  request: Request,
  context: { params: Promise<{ token: string }> },
) {
  try {
    const actor = await actorFromRequest(request);
    const { token } = await context.params;
    const started = await startChallenge(actor, token);
    return withActorCookie(Response.json(started), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to start chart." },
      { status: 400 },
    );
  }
}
