import { afterEach, describe, expect, it } from "vitest";
import { createLinkCode, formatLinkCode, linkUrl, parseLinkCode, takeLinkCodeFromUrl } from "../src/lib/link";

afterEach(() => window.history.replaceState(null, "", "/"));

describe("link codes", () => {
  it("creates codes that survive every way of passing them on", () => {
    for (let i = 0; i < 200; i++) {
      const code = createLinkCode();
      // The pattern the worker checks, see LINK_CODE_PATTERN there.
      expect(code).toMatch(/^[2-9A-HJKMNP-TV-Z]{8}$/);
      for (const input of [code, formatLinkCode(code), ` ${code.toLowerCase()} `, linkUrl(code)]) {
        expect(parseLinkCode(input)).toBe(code);
      }
    }
  });

  it("refuses anything else", () => {
    for (const input of ["", "ABCD", "ABCD-23456", "ABCD-234O", "https://example.com/"]) expect(parseLinkCode(input)).toBeNull();
  });

  it("takes the code out of the address", () => {
    window.history.replaceState(null, "", "/?a=1#link=ABCD-2345");
    expect(takeLinkCodeFromUrl()).toBe("ABCD2345");
    expect(window.location.href).toMatch(/\/\?a=1$/);
    expect(takeLinkCodeFromUrl()).toBeNull();
  });
});
