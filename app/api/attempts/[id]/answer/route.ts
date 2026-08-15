import { actorFromRequest, answerChallenge, withActorCookie } from "../../../../../db/game-store";
import type { Side } from "../../../../../lib/game";

export async function POST(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const actor = await actorFromRequest(request);
    const { id } = await context.params;
    const payload = (await request.json()) as { choice?: Side };
    const choice = payload.choice;
    if (!choice || !["BUY", "SELL", "TIMEOUT"].includes(choice)) {
      return Response.json({ error: "A valid choice is required." }, { status: 400 });
    }
    const result = await answerChallenge(actor, id, choice);
    return withActorCookie(Response.json(result), actor);
  } catch (error) {
    return Response.json(
      { error: error instanceof Error ? error.message : "Unable to score answer." },
      { status: 400 },
    );
  }
}
