import { actorFromRequest, getProfile, requireBetaAccess, withActorCookie } from "../../../db/game-store";

export async function GET(request: Request) {
  try {
    await requireBetaAccess(request);
    const actor = await actorFromRequest(request);
    return withActorCookie(Response.json(await getProfile(actor)), actor);
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Unable to load profile." }, { status: 403 });
  }
}
