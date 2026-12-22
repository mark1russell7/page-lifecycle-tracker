import { playwright } from "@vitest/browser-playwright";
import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";
import { BROWSER_HOST, freePorts } from "./tooling/free-port.ts";

// The browser server gets a free port, not the default port of Vitest (refer to tooling/free-port.ts)
const browserPort = await freePorts()();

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
      // In Vitest 5, the browser server takes its port from the api option
      api: { host: BROWSER_HOST, port: browserPort, strictPort: true },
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
