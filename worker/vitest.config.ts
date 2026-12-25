import { mkdirSync } from "node:fs";
import { defineWorkersConfig } from "@cloudflare/vitest-pool-workers/config";

// wrangler.toml serves the built web app, and the tests can't start without that
// folder. It is missing until the first build.
mkdirSync(new URL("../web/dist", import.meta.url), { recursive: true });

export default defineWorkersConfig({
  test: {
    poolOptions: {
      workers: {
        wrangler: { configPath: "../wrangler.toml" },
        miniflare: {
          unsafeEphemeralDurableObjects: true,
        },
      },
    },
  },
});
