import { expect, it } from "vitest";
import { derivePeerId } from "../src/lib/identity";

// The worker's tests use the same pair.
it("derives the id the server expects for a token", async () => {
  expect(await derivePeerId("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});
