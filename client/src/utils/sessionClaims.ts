// Unverified local hints only. Never authorize access from a decoded payload.
export function sessionClaims(token: string | null) {
  try {
    const body = token?.split(".")[1];
    if (!body) return null;
    const claims = JSON.parse(atob(body.replace(/-/g, "+").replace(/_/g, "/")));
    if (!claims || typeof claims.user_id !== "string" || !claims.user_id) return null;
    return claims as { user_id: string; sid?: unknown; exp?: unknown; username?: unknown; tv?: unknown };
  } catch {
    return null;
  }
}
