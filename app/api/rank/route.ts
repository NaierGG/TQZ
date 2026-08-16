import { actorFromRequest, getLeaderboard, requireBetaAccess, withActorCookie } from "../../../db/game-store";

export async function GET(request: Request) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    const rows = await getLeaderboard(actor.id);
    return withActorCookie(Response.json({ rows, isGuest: actor.isGuest }), actor);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to load ranking." }, { status: 403 });
  }
}
