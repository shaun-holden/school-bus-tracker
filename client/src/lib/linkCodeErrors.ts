// Q236: the parent's link-code toast text for a failed POST /api/link-child.
// `message` is apiRequest's error text ("<status>: <body>", e.g.
// `400: {"message":"Invalid or expired code"}`) or a network error. Only fixed
// texts are returned, never the server's words, and every unusable code gets
// the same text, so the screen gives no hint about which codes exist.
export const LINK_CODE_TOO_MANY_TRIES = "Too many tries. Please wait 15 minutes, then try again.";
export const LINK_CODE_ALREADY_LINKED = "You are already linked to this child's account.";
export const LINK_CODE_NO_PORTAL =
  "Your school's plan doesn't include the parent portal. Please contact your school.";
export const LINK_CODE_INVALID =
  "This code isn't valid or has expired. Check it for typos, or ask your school for a new one.";
// Q239: the server didn't answer about the code (a 5xx, a timeout, no
// connection), so the code itself may be fine.
export const LINK_CODE_TRY_AGAIN =
  "We couldn't link the code right now. Check your connection and try again.";
// Q243: a 401 means the session ended, so trying again can't work.
export const LINK_CODE_SIGN_IN_AGAIN = "Your session ended. Please sign in again.";

export function linkCodeErrorText(message: string): string {
  const text = String(message ?? "").toLowerCase();
  if (/^429: /.test(text) || text.includes("too many tries")) return LINK_CODE_TOO_MANY_TRIES;
  if (text.includes("already linked")) return LINK_CODE_ALREADY_LINKED;
  if (text.includes("parent portal")) return LINK_CODE_NO_PORTAL;
  if (/^401: /.test(text)) return LINK_CODE_SIGN_IN_AGAIN;
  if (/^5\d\d: /.test(text)) return LINK_CODE_TRY_AGAIN;
  if (/^4\d\d: /.test(text)) return LINK_CODE_INVALID;
  return LINK_CODE_TRY_AGAIN;
}
