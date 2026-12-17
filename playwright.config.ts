import { defineConfig } from "@playwright/test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const dir = mkdtempSync(join(tmpdir(), "vocaroo-browser-"));
export default defineConfig({
  testDir: "tests",
  testMatch: "*.spec.ts",
  workers: 1,
  timeout: 45000,
  webServer: {
    command: "node server/index.ts",
    url: "http://127.0.0.1:39391/health",
    env: { PORT: "39391", DATA_DIR: dir },
  },
  use: {
    baseURL: "http://127.0.0.1:39391",
    extraHTTPHeaders: { "Tailscale-User-Login": "tester@example.test" },
    launchOptions: {
      args: [
        "--use-fake-device-for-media-stream",
        "--use-fake-ui-for-media-stream",
      ],
    },
  },
});
