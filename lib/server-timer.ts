const CHOICE_DURATION_MS = 5_000;

export function synchronizedRemainingMs({
  expiresAt,
  serverNow,
  requestStartedAt,
  responseReceivedAt,
}: {
  expiresAt: number;
  serverNow: number;
  requestStartedAt: number;
  responseReceivedAt: number;
}) {
  const roundTripMs = Math.max(0, responseReceivedAt - requestStartedAt);
  const estimatedServerAtResponse = serverNow + roundTripMs / 2;
  return Math.max(0, Math.min(CHOICE_DURATION_MS, expiresAt - estimatedServerAtResponse));
}
