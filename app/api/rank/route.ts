import { actorFromRequest, getLeaderboard, withActorCookie } from "../../../db/game-store";

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  const rows = await getLeaderboard(actor.id);
  return withActorCookie(Response.json({ rows, isGuest: actor.isGuest }), actor);
}
