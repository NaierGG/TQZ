import { actorFromRequest, getStats, withActorCookie } from "../../../db/game-store";

export async function GET(request: Request) {
  const actor = await actorFromRequest(request);
  return withActorCookie(Response.json(await getStats(actor.id)), actor);
}
