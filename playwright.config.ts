import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/screenshots",
  timeout: 60000,
  use: {
    baseURL: "http://127.0.0.1:4173",
    viewport: {
      width: 1440,
      height: 1080,
    },
  },
  webServer: {
    command:
      "npm run build && npx vite preview --host 127.0.0.1 --port 4173 --strictPort",
    url: "http://127.0.0.1:4173/",
    reuseExistingServer: true,
  },
});