/**
 * A peer id is the SHA-256 of a secret only this page and the server see. Ids
 * are broadcast to the room, so without this link anyone could reconnect under
 * a device's id the moment it drops off, and receive what is meant for it.
 */
export async function derivePeerId(token: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
