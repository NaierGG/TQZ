import {
  assertBetaReportAuthorized,
  getBetaReport,
} from "../../../../../db/game-store";

export async function GET(request: Request) {
  try {
    assertBetaReportAuthorized(request);
    return Response.json(await getBetaReport());
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unable to build beta report.";
    if (message === "REPORT_UNAUTHORIZED") {
      return Response.json({ error: "Unauthorized." }, { status: 401 });
    }
    return Response.json({ error: message }, { status: 400 });
  }
}
