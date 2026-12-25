import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  server: {
    // In production one Worker serves both the app and /room.
    proxy: { "/room": { target: "http://localhost:8787", ws: true } },
  },
  test: {
    environment: "jsdom",
    globals: true,
  },
});
