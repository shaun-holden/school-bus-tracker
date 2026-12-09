// Q296: on staging, email is off, so an invited employee could never get the
// password-setup link. When STAGING_INVITE_LINKS is exactly 'true' (trimmed,
// the Q149 GPS_SIMULATOR_ENABLED rule), the routes that make a setup link
// also put it in their reply as `setupLink`, for the inviting admin to share.
// Off by default; and never on the live site: a request whose Host is the
// live domain gets no link even if the variable is set there by mistake.
// The link and its token are never logged.

/** The live site's hosts (no port). A request for one of these never gets a link. */
export const LIVE_HOSTS = ['www.schoolbustracker.org', 'schoolbustracker.org'] as const;

/** True only when STAGING_INVITE_LINKS, trimmed, is exactly 'true'. */
export function inviteLinkInReplyEnabled(): boolean {
  return process.env.STAGING_INVITE_LINKS?.trim() === 'true';
}

/** True for the live domain, from the request's Host header (port and trailing dot ignored, any case). */
export function isLiveHost(host: string | null | undefined): boolean {
  if (typeof host !== 'string') return false;
  const name = host.trim().toLowerCase().replace(/:\d+$/, '').replace(/\.$/, '');
  return (LIVE_HOSTS as readonly string[]).includes(name);
}

/**
 * The part to spread into a reply: `{ setupLink }` only when the flag is on
 * and the request has a Host that is not the live domain; otherwise `{}`, so
 * the reply has no setupLink key at all. A missing Host gets no link.
 */
export function setupLinkForReply(
  host: string | null | undefined,
  setupUrl: string | null | undefined,
): { setupLink?: string } {
  if (!setupUrl || !inviteLinkInReplyEnabled()) return {};
  if (typeof host !== 'string' || host.trim() === '' || isLiveHost(host)) return {};
  return { setupLink: setupUrl };
}
