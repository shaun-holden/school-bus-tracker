// Q493: the one hash for invite, setup and reset tokens (sha256, hex). The
// database stores only this hash, so it must never change, or open invites
// and reset links stop working. No imports from server code, so tests can
// load it on its own.
import crypto from "crypto";

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}
