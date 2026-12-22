import { defineConfig, mergeConfig } from "vitest/config";
import viteConfig from "./vite.config.ts";

/**
 * The Node.js tests of the site: the build helpers and the pure modules of the app. They need no browser.
 * The file `vitest.browser.config.ts` has the tests in Chromium, and the script `test` starts the two.
 */
export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      name: "site (node)",
      environment: "node",
      include: ["tooling/**/*.test.ts", "src/**/*.test.{ts,tsx}"],
      exclude: ["**/node_modules/**", "**/*.browser.test.{ts,tsx}"],
    },
  }),
);
