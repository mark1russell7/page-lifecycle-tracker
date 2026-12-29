import { BROWSER_API } from "@mark1russell7/site-pages/vite";
import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

/**
 * The browser tests of the site. They render each route in Chromium, with the real library. The script
 * `test:browser` starts them, and it needs the Chromium of Playwright.
 */
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      name: "site (browser)",
      include: ["src/**/*.browser.test.{ts,tsx}"],
      testTimeout: 60_000,
      // In Vitest 5, the browser server takes its port from the api option. Vite takes the first free port from this one up.
      api: BROWSER_API,
      browser: {
        enabled: true,
        headless: true,
        provider: playwright(),
        screenshotFailures: false,
        instances: [{ browser: "chromium" }],
      },
    },
  }),
);
