import { actorFromRequest, prepareChallenge, withActorCookie } from "../../../../db/game-store";

export async function POST(request: Request) {
  try {
    const actor = await actorFromRequest(request);
    const challenge = await prepareChallenge(actor);
    return withActorCookie(Response.json(challenge), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to prepare chart." },
      { status: 500 },
    );
  }
}
