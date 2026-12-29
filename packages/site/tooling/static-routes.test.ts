import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { colorTokens, headTags, PRERENDERED_ATTRIBUTE, staticSitePlugin, type StaticRoute } from "@mark1russell7/site-pages";
import { readContentFiles } from "@mark1russell7/site-pages/mdx";
import { describe, expect, it } from "vitest";
import { PRERENDERED_ATTRIBUTE as APP_PRERENDERED_ATTRIBUTE } from "../src/lib/readiness.ts";
import { articleSection } from "./article-section.ts";
import { siteSearchIndex } from "./search-index.ts";
import { contentRoutes, homeRoute, siteFacts, siteHeadOptions, siteRoutes, STATIC_SITE } from "./static-routes.ts";

const TEMPLATE = `<!doctype html><html><head><meta name="description" content="The site &amp; more." /><title>page-lifecycle-tracker: Page Lifecycle API state for JavaScript</title></head><body><div id="root"></div></body></html>`;

async function contentDir(): Promise<string> {
  const dir = await mkdtemp(path.join(tmpdir(), "plt-routes-"));
  await mkdir(path.join(dir, "docs", "concepts"), { recursive: true });
  await writeFile(path.join(dir, "docs", "index.mdx"), "---\ntitle: Documentation\ndescription: The start.\norder: 1\n---\nText");
  await writeFile(path.join(dir, "docs", "concepts", "marks.mdx"), "---\ntitle: Marks\ndescription: \"\"\norder: 2\n---\nText");
  await writeFile(path.join(dir, "docs", "concepts", "index.mdx"), "---\ntitle: Concepts\ndescription: \"\"\norder: 1\n---\nText");
  await writeFile(path.join(dir, "docs", "draft.mdx"), "---\ntitle: Draft\ndescription: A draft.\norder: 3\nstatus: draft\n---\nText");
  await writeFile(path.join(dir, "docs", "no-order.mdx"), "---\ntitle: No order\ndescription: This page has no order.\n---\nText");
  return dir;
}

describe("static routes", () => {
  it("gives the content pages the paths and the titles of the content registry, in path order, without drafts", async () => {
    expect(await contentRoutes(await contentDir())).toEqual([
      { path: "docs", title: "Documentation – page-lifecycle-tracker", heading: "Documentation", description: "The start.", section: "Docs" },
      { path: "docs/concepts", title: "Concepts – page-lifecycle-tracker", heading: "Concepts", section: "Docs" },
      { path: "docs/concepts/marks", title: "Marks – page-lifecycle-tracker", heading: "Marks", section: "Concepts" },
    ]);
  });

  it("takes the home route from the title and the description of index.html", () => {
    expect(homeRoute(TEMPLATE)).toEqual({
      path: "",
      title: "page-lifecycle-tracker: Page Lifecycle API state for JavaScript",
      heading: "Page Lifecycle API state for JavaScript",
      description: "The site & more.",
    });
    expect(homeRoute("<title>Only a name</title>").heading).toBe("Only a name");
  });

  it("lists the home page first, then the content pages", async () => {
    const routes = await siteRoutes(TEMPLATE, await contentDir());
    expect(routes.map((route) => route.path)).toEqual(["", "docs", "docs/concepts", "docs/concepts/marks"]);
  });

  it("has a route and search entries for the same pages, and no page of the site has a problem in its frontmatter", async () => {
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    const files = await readContentFiles(path.join(root, "content"));
    expect(files.flatMap(({ route, errors }) => errors.map((error) => `${route}: ${error}`))).toEqual([]);
    const { entries } = await siteSearchIndex(root);
    const routes = await contentRoutes(path.join(root, "content"));
    expect([...new Set(entries.map((entry) => entry.path))].sort()).toEqual(routes.map((route) => route.path).sort());
  });

  it("gives each page of the site a unique title and a description", async () => {
    const siteContent = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "content");
    const routes = await contentRoutes(siteContent);
    expect(routes.length).toBeGreaterThanOrEqual(14);
    expect(new Set(routes.map((route) => route.title)).size).toBe(routes.length);
    for (const route of routes) {
      expect(route.description, route.path).toBeTypeOf("string");
      expect(route.description?.length ?? 0, route.path).toBeGreaterThan(60);
      // Search engines show about 160 characters.
      expect(route.description?.length ?? 0, route.path).toBeLessThanOrEqual(180);
    }
  });

  // The build writes the page into a temporary folder, thus the test reads the file that GitHub Pages serves.
  it("writes the 404 page with its title and noindex, and no description, with no code of this site", async () => {
    expect(STATIC_SITE.notFound).toBeUndefined();
    const outDir = await mkdtemp(path.join(tmpdir(), "plt-404-"));
    await writeFile(path.join(outDir, "index.html"), TEMPLATE);
    const plugin = staticSitePlugin({ ...STATIC_SITE, env: { SITE_PRERENDER: "0" } });
    const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
    plugin.configResolved({ root, base: "/", build: { outDir }, logger: { info: () => {}, warn: () => {} } });
    await plugin.writeBundle();
    const html = await readFile(path.join(outDir, "404.html"), "utf8");
    await rm(outDir, { recursive: true, force: true });
    expect(html).toContain("<title>Page not found – page-lifecycle-tracker</title>");
    expect(html).toContain('<meta name="robots" content="noindex" />');
    expect(html).not.toContain('name="description"');
  });

  it("gives each content page the group of its folder", () => {
    expect(articleSection("docs/concepts/marks")).toBe("Concepts");
    expect(articleSection("docs/api")).toBe("Docs");
    expect(articleSection("docs")).toBe("Docs");
  });
});

describe("static site", () => {
  const library = { description: "The library.", homepage: "https://owner.github.io/plt/", license: "MIT", version: "1.2.3", author: "A. Author", keywords: ["page lifecycle"] };
  const site = siteFacts(library, undefined);
  const marks: StaticRoute = { path: "docs/concepts/marks", title: "Marks – page-lifecycle-tracker", heading: "Marks", section: "Concepts" };

  it("takes the facts of the site from the package.json of the library, and SITE_URL before the home page", () => {
    expect(site).toMatchObject({ url: "https://owner.github.io/plt/", name: "page-lifecycle-tracker", softwareDescription: "The library.", version: "1.2.3", author: "A. Author" });
    expect(siteFacts(library, "https://example.com/docs").url).toBe("https://example.com/docs/");
    expect(siteFacts({}, undefined)).toMatchObject({ url: "http://localhost/", license: "MIT" });
  });

  it("gives a content page its section and the text alternative of its diagram", () => {
    const tags = headTags(marks, [marks], site, siteHeadOptions("Fallback.", true));
    expect(tags).toContain('<meta property="article:section" content="Concepts" />');
    expect(tags).toMatch(/<meta property="og:image:alt" content="Marks, a page of the page-lifecycle-tracker documentation\. A state diagram[^"]+" \/>/);
  });

  it("names no image when the build makes no images", () => {
    const tags = headTags(marks, [marks], site, siteHeadOptions("Fallback.", false));
    expect(tags).not.toContain("og:image");
    expect(tags).toContain('<meta name="twitter:card" content="summary" />');
  });

  it("finds each color of styles/tokens.css one time, with the state colors", async () => {
    const tokens = colorTokens(await readFile(new URL("../src/styles/tokens.css", import.meta.url), "utf8"));
    expect(tokens).toContainEqual(["#0f8a5f", "--state-active"]);
    expect(tokens).toContainEqual(["#6b56e0", "--state-hidden"]);
    expect(new Set(tokens.map(([color]) => color)).size).toBe(tokens.length);
  });

  // The app finds the HTML of the build through this attribute (refer to `src/app/prerender-handoff.ts`).
  it("marks a prerendered page with the attribute that the app reads", () => {
    expect(APP_PRERENDERED_ATTRIBUTE).toBe(PRERENDERED_ATTRIBUTE);
  });
});
