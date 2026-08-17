import { actorFromRequest, requireBetaAccess, trackEvent, withActorCookie } from "../../../db/game-store";

const ALLOWED_EVENTS = new Set([
  "reveal_completed",
  "next_swipe",
  "analysis_mode_used",
  "explanation_viewed",
  "challenge_not_clear",
]);

export async function POST(request: Request) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    const payload = (await request.json()) as { name?: string; data?: object };
    if (!payload.name || !ALLOWED_EVENTS.has(payload.name)) {
      return Response.json({ error: "Unknown event." }, { status: 400 });
    }
    if (JSON.stringify(payload.data || {}).length > 1000) {
      return Response.json({ error: "Event data is too large." }, { status: 400 });
    }
    await trackEvent(actor.id, payload.name, payload.data || {});
    return withActorCookie(new Response(null, { status: 204 }), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to record event." },
      { status: error instanceof Error && error.message === "BETA_ACCESS_REQUIRED" ? 403 : 400 },
    );
  }
}
