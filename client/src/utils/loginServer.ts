// A self-hosted installation can have a path prefix. Never share its credentials with
// another prefix, protocol or port, or remember credentials for an insecure connection.
export function loginServer(base: string): string | null {
  try {
    const url = new URL(base);
    if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) return null;
    return url.href;
  } catch {
    return null;
  }
}
