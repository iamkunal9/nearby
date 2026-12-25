// No I, L, O, U, 0 or 1, which are easily misread or misheard.
const ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;
const CODE_PATTERN = new RegExp(`^[${ALPHABET}]{${CODE_LENGTH}}$`);
// In the fragment, which browsers don't send to any server.
const URL_CODE = /#link=([\w-]+)/i;

/** About 39 bits: too many to guess over the network, few enough to type. */
export function createLinkCode(): string {
  let code = "";
  while (code.length < CODE_LENGTH) {
    const [byte] = crypto.getRandomValues(new Uint8Array(1));
    // Skipping the uneven rest keeps every character equally likely.
    if (byte < 256 - (256 % ALPHABET.length)) code += ALPHABET[byte % ALPHABET.length];
  }
  return code;
}

/** Accepts a code however it was typed, or a whole pasted link. */
export function parseLinkCode(input: string): string | null {
  const code = (URL_CODE.exec(input)?.[1] ?? input).replace(/[\s-]/g, "").toUpperCase();
  return CODE_PATTERN.test(code) ? code : null;
}

export function formatLinkCode(code: string): string {
  return `${code.slice(0, 4)}-${code.slice(4)}`;
}

export function linkUrl(code: string): string {
  return `${window.location.origin}/#link=${formatLinkCode(code)}`;
}

/** The code this page was opened with. Taken out of the address, so a reload or a shared address doesn't repeat it. */
export function takeLinkCodeFromUrl(): string | null {
  if (!URL_CODE.test(window.location.hash)) return null;
  const code = parseLinkCode(window.location.hash);
  window.history.replaceState(null, "", window.location.pathname + window.location.search);
  return code;
}
