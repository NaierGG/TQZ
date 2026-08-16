import {
  redeemBetaCode,
  withActorCookie,
  withBetaCookie,
} from "../../../../db/game-store";

export async function POST(request: Request) {
  try {
    const payload = (await request.json()) as { code?: string };
    if (!payload.code || payload.code.trim().length > 64) {
      return Response.json({ error: "Enter a valid beta code." }, { status: 400 });
    }
    const redemption = await redeemBetaCode(request, payload.code);
    if (!redemption.ok) {
      return Response.json(
        {
          error: redemption.blocked
            ? "Too many attempts. Try again in 30 minutes."
            : "That beta code is not valid.",
          retryAfterMs: redemption.retryAfterMs,
        },
        { status: redemption.blocked ? 429 : 401 },
      );
    }
    const response = withActorCookie(Response.json({ authorized: true }), redemption.actor);
    return withBetaCookie(response, redemption.token, redemption.secure);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Beta access is unavailable.";
    return Response.json(
      { error: message === "BETA_NOT_CONFIGURED" ? "Beta access is not configured." : message },
      { status: 503 },
    );
  }
}
