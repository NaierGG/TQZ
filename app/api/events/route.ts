import { actorFromRequest, trackEvent, withActorCookie } from "../../../db/game-store";

export async function POST(request: Request) {
  const actor = await actorFromRequest(request);
  const payload = (await request.json()) as { name?: string; data?: object };
  if (payload.name) await trackEvent(actor.id, payload.name, payload.data || {});
  return withActorCookie(new Response(null, { status: 204 }), actor);
}
