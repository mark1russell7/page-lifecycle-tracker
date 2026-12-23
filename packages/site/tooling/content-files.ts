import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { sectionLabel } from "@mark1russell7/site-pages";
import { extractFrontmatter } from "@mark1russell7/site-pages/mdx";

/** One MDX page of the content folder, as the build reads it. */
export type ContentFile = {
  /** The full path of the file. */
  file: string;
  /** The route after the base URL, for example "docs/concepts/marks". "docs/index.mdx" is "docs". */
  route: string;
  source: string;
  /** The title in the frontmatter, or the route. */
  title: string;
  /** The description in the frontmatter, or undefined. */
  description: string | undefined;
};

/** The group of a page: "docs/concepts/marks" gives "Concepts", and "docs/api" gives "Docs". */
export function articleSection(routePath: string): string {
  const segments = routePath.split("/");
  return sectionLabel((segments.length > 2 ? segments[1] : segments[0]) ?? "");
}

/** This function gives the paths of the MDX files in `dir`, relative to `dir`, in sorted order. */
async function mdxFiles(dir: string, prefix = ""): Promise<string[]> {
  const files: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const relative = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...(await mdxFiles(path.join(dir, entry.name), relative)));
    else if (entry.name.endsWith(".mdx")) files.push(relative);
  }
  return files.sort();
}

/**
 * This function reads the MDX pages of the content folder. Draft pages are not
 * in the list. The routes of the site and the search index use this one list.
 */
export async function readContentFiles(contentDir: string): Promise<ContentFile[]> {
  const pages: ContentFile[] = [];
  for (const relative of await mdxFiles(contentDir)) {
    const file = path.join(contentDir, relative);
    const source = await readFile(file, "utf8");
    const meta = extractFrontmatter(source);
    if (meta["status"] === "draft") continue;
    const route = relative.replace(/\.mdx$/, "").replace(/(^|\/)index$/, "");
    pages.push({
      file,
      route,
      source,
      title: typeof meta["title"] === "string" ? meta["title"] : route,
      description: typeof meta["description"] === "string" ? meta["description"] : undefined,
    });
  }
  return pages;
}
