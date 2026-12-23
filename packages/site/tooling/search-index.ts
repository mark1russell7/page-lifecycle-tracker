import path from "node:path";
import { readPageTrees, searchEntry, type SearchEntry, type SearchIndex } from "@mark1russell7/site-pages/mdx";
import { articleSection, readContentFiles, type ContentFile } from "./content-files.ts";
import { pageProcessor } from "./mdx-plugin.ts";

/** This function makes the search entry of each page. It compiles the page as the site does, so the headings have the IDs and the text of the page. */
async function entriesOf(pages: readonly ContentFile[]): Promise<SearchEntry[]> {
  const facts = pages.map(({ route, title, description = "" }) => ({ path: route, section: articleSection(route), title, description }));
  const sources = pages.map(({ source, file }) => ({ source, path: file }));
  return readPageTrees(pageProcessor, sources, (tree, index) => searchEntry(facts[index]!, tree));
}

/** This function makes the search index of all the MDX pages in `contentDir`. Draft pages are not in it. */
export async function buildSearchIndex(contentDir: string): Promise<SearchEntry[]> {
  return entriesOf(await readContentFiles(contentDir));
}

/** The search index for `searchIndexPlugin`: the entries of the site in `root`, and the files that they come from. */
export async function siteSearchIndex(root: string): Promise<SearchIndex> {
  const pages = await readContentFiles(path.join(root, "content"));
  return { entries: await entriesOf(pages), files: pages.map(({ file }) => file) };
}
