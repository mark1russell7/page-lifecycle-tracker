/**
 * The routes of the site and the options of the static site plugin of
 * `@mark1russell7/site-pages`. The package writes the files. This file gives
 * the pages, the facts and the design of this site.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  colorTokens,
  headTags,
  homeRoute as templateHomeRoute,
  notFoundHtml,
  ogImageFile,
  resolveSiteUrl,
  sectionLabel,
  siteFonts,
  type HeadOptions,
  type PrerenderBrowser,
  type SiteFacts,
  type StaticRoute,
  type StaticSiteBuild,
  type StaticSiteOptions,
  type StaticSitePages,
} from "@mark1russell7/site-pages";
import { REPOSITORY_URL, SITE_NAME, SITE_TAGLINE } from "../src/app/site.ts";
import { LOADING_SELECTOR } from "../src/lib/readiness.ts";
import { extractFrontmatter } from "./frontmatter.ts";
import { ogCard, ogImageAlt, ogImageHtml } from "./og-image.ts";
import { mdxFiles } from "./search-index.ts";

/** The document title of a content page. The app uses the same form (refer to `ContentPageView`). */
export function pageTitle(heading: string): string {
  return `${heading} – ${SITE_NAME}`;
}

/** The group of a page: "docs/concepts/marks" gives "Concepts", and "docs/api" gives "Docs". */
export function articleSection(routePath: string): string {
  const segments = routePath.split("/");
  return sectionLabel((segments.length > 2 ? segments[1] : segments[0]) ?? "");
}

/**
 * This function gives the routes of the content pages, as the content
 * registry gives them: "docs/index.mdx" is "docs", and
 * "docs/concepts/marks.mdx" is "docs/concepts/marks". The title is the title
 * in the frontmatter, as the page shows it. Draft pages are not routes.
 */
export async function contentRoutes(contentDir: string): Promise<StaticRoute[]> {
  const routes: StaticRoute[] = [];
  for (const file of await mdxFiles(contentDir)) {
    const meta = extractFrontmatter(await readFile(path.join(contentDir, file), "utf8"));
    if (meta["status"] === "draft") continue;
    const route = file.replace(/\.mdx$/, "").replace(/(^|\/)index$/, "");
    const heading = typeof meta["title"] === "string" ? meta["title"] : route;
    routes.push({
      path: route,
      title: pageTitle(heading),
      heading,
      ...(typeof meta["description"] === "string" ? { description: meta["description"] } : {}),
      section: articleSection(route),
    });
  }
  return routes.sort((a, b) => a.path.localeCompare(b.path));
}

/**
 * The route of the home page. The title and the description come from
 * `index.html`, because the home page uses them too. The heading is the text
 * after the first colon of the title, or the full title.
 */
export function homeRoute(template: string): StaticRoute {
  return templateHomeRoute(template, { fallbackTitle: SITE_NAME });
}

/** Every page of the site: the home page, then each content page in path order. A new MDX file adds a route. */
export async function siteRoutes(template: string, contentDir: string): Promise<StaticRoute[]> {
  return [homeRoute(template), ...(await contentRoutes(contentDir))];
}

/** The title of the page that GitHub Pages serves for an unknown path. */
export const NOT_FOUND_TITLE = `Page not found – ${SITE_NAME}`;

/** The fields of the `package.json` of the library that the head tags use. */
type LibraryPackage = {
  description?: string;
  homepage?: string;
  license?: string;
  version?: string;
  author?: string;
  keywords?: string[];
};

/**
 * This function gives the facts about the site and the library for the head
 * tags. The facts come from the `package.json` of the library. `SITE_URL`
 * sets the absolute URL of the site, and the default is the home page of the library.
 */
export function siteFacts(library: LibraryPackage, siteUrl: string | undefined): SiteFacts {
  return {
    url: resolveSiteUrl(siteUrl, library.homepage ?? "http://localhost/"),
    name: SITE_NAME,
    softwareDescription: library.description ?? SITE_TAGLINE,
    repository: REPOSITORY_URL,
    license: library.license ?? "MIT",
    ...(library.keywords === undefined ? {} : { keywords: library.keywords }),
    ...(library.version === undefined ? {} : { version: library.version }),
    ...(library.author === undefined ? {} : { author: library.author }),
  };
}

/** The options of the head tags of this site. The text alternative of each image tells the diagram of the image. */
export function siteHeadOptions(fallbackDescription: string, images: boolean): HeadOptions {
  return { fallbackDescription, images, imageAlt: ogImageAlt };
}

/** This function starts Chromium for the prerender. The error tells how to install Chromium, or how to build without it. */
export async function launchChromium(): Promise<PrerenderBrowser & { close(): Promise<unknown> }> {
  const { chromium } = await import("playwright");
  try {
    return await chromium.launch();
  } catch (error) {
    throw new Error(
      [
        "The site build renders each page in Chromium, but Chromium did not start.",
        'Install it with "pnpm exec playwright install chromium", or set SITE_PRERENDER=0 to build without prerendered pages.',
        error instanceof Error ? error.message : String(error),
      ].join("\n"),
    );
  }
}

/**
 * This function gives the pages of one build: the facts of the site, each
 * route and the color tokens of `src/styles/tokens.css`. It also gives the
 * head tags and the Open Graph images.
 */
export async function sitePages(build: StaticSiteBuild): Promise<StaticSitePages> {
  const library = JSON.parse(await readFile(path.resolve(build.root, "..", "page-lifecycle-tracker", "package.json"), "utf8")) as LibraryPackage;
  const site = siteFacts(library, build.env["SITE_URL"]);
  const routes = await siteRoutes(build.template, path.join(build.root, "content"));
  const fallbackDescription = homeRoute(build.template).description ?? SITE_TAGLINE;
  const tokens = colorTokens(await readFile(path.join(build.root, "src", "styles", "tokens.css"), "utf8"));
  return {
    site,
    routes,
    tokens,
    head: (route, { images }) => headTags(route, routes, site, siteHeadOptions(fallbackDescription, images)),
    images: async () => {
      const fonts = await siteFonts(build.root);
      return { jobs: routes.map((route) => ({ file: ogImageFile(route), html: ogImageHtml(ogCard(route, site, fallbackDescription), fonts) })) };
    },
  };
}

/**
 * The options of the static site plugin of `@mark1russell7/site-pages`. The
 * plugin writes an HTML file for each page, `404.html`, the Open Graph
 * images, `sitemap.xml` and `robots.txt`. The app replaces the HTML of a page
 * with no flash (refer to `src/app/prerender-handoff.ts`).
 */
export const STATIC_SITE: StaticSiteOptions = {
  name: "plt-site:static-site",
  pages: sitePages,
  launch: launchChromium,
  notFound: (template) => notFoundHtml(template, NOT_FOUND_TITLE),
  // Each worker loads its routes in one page. Each route loads with `page.goto`, thus a new page adds only time.
  prerender: { loadingSelector: LOADING_SELECTOR, pagePerRoute: false },
  robots: true,
};
