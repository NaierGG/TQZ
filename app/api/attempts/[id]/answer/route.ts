import { actorFromRequest, answerChallenge, requireBetaAccess, withActorCookie } from "../../../../../db/game-store";
import type { Side } from "../../../../../lib/game";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    const { id } = await context.params;
    const payload = (await request.json()) as { choice?: Side; sessionId?: string };
    const choice = payload.choice;
    if (!choice || !["BUY", "SELL", "TIMEOUT"].includes(choice)) {
      return Response.json({ error: "A valid choice is required." }, { status: 400 });
    }
    const result = await answerChallenge(actor, id, choice, payload.sessionId?.slice(0, 64));
    return withActorCookie(Response.json(result), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to score answer." },
      { status: error instanceof Error && error.message === "BETA_ACCESS_REQUIRED" ? 403 : 400 },
    );
  }
}
