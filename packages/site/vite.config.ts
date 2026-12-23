import { fontPreloadPlugin, normalizeBase, staticSitePlugin } from "@mark1russell7/site-pages";
import { mdxFrontmatterPlugin, searchIndexPlugin } from "@mark1russell7/site-pages/mdx";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { mdxPlugin } from "./tooling/mdx-plugin.ts";
import { siteSearchIndex } from "./tooling/search-index.ts";
import { STATIC_SITE } from "./tooling/static-routes.ts";

/**
 * The Vite configuration of the site. Set `SITE_BASE` to deploy below a path,
 * as GitHub Pages does: `SITE_BASE=page-lifecycle-tracker` gives
 * `/page-lifecycle-tracker/`. Git Bash on Windows changes "/x" into a Windows
 * path, thus there use the form without slashes. `SITE_URL` gives the
 * absolute address for the canonical links and the sitemap.
 */
export default defineConfig({
  base: normalizeBase(process.env["SITE_BASE"]),
  plugins: [
    mdxFrontmatterPlugin(),
    mdxPlugin(),
    react({ include: /\.(mdx|js|jsx|ts|tsx)$/ }),
    fontPreloadPlugin({ name: "plt-site:font-preload", order: "bundle" }),
    searchIndexPlugin(siteSearchIndex),
    staticSitePlugin(STATIC_SITE),
  ],
  optimizeDeps: {
    // The dev server and Vitest browser mode load these modules first, so they do not load the page again later.
    include: ["react", "react-dom", "react-dom/client", "react-router", "react-router/dom"],
  },
  build: {
    target: "es2022",
  },
});
