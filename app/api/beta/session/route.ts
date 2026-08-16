import { hasBetaAccess } from "../../../../db/game-store";

export async function GET(request: Request) {
  return Response.json(
    { authorized: await hasBetaAccess(request) },
    { headers: { "Cache-Control": "no-store" } },
  );
}
