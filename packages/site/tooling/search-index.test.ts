import path from "node:path";
import { fileURLToPath } from "node:url";
import { sectionLabel } from "@mark1russell7/site-pages";
import { readPageTrees, searchEntry, type SearchEntry } from "@mark1russell7/site-pages/mdx";
import { describe, expect, it } from "vitest";
import { pageProcessor } from "./mdx-plugin.ts";
import { buildSearchIndex } from "./search-index.ts";

const contentDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "content");

/** The search entry of one MDX source, as the site makes it. */
async function entryOf(source: string): Promise<SearchEntry> {
  const page = { path: "test", section: "Test", title: "T", description: "" };
  const [entry] = await readPageTrees(pageProcessor, [{ source, path: "test.mdx" }], (tree) => searchEntry(page, tree));
  if (entry === undefined) throw new Error("No entry");
  return entry;
}

describe("the search index", () => {
  it("gives the h2 and h3 headings with the IDs of rehype-slug, without code blocks", async () => {
    const source = "---\ntitle: T\n---\n\n## The `pagehide` event\n\n```ts\n## not a heading\n```\n\n### Use [marks](/x)\n\n## The `pagehide` event\n";
    expect((await entryOf(source)).headings).toEqual([
      { text: "The pagehide event", id: "the-pagehide-event" },
      { text: "Use marks", id: "use-marks" },
      { text: "The pagehide event", id: "the-pagehide-event-1" },
    ]);
  });

  it("gives the text without frontmatter, imports, JSX and Markdown marks, and the code after it", async () => {
    const { text } = await entryOf(
      '---\ntitle: T\n---\nimport X from "y";\n\n## Head\n\nSome **bold** [link](/a) and `code`.\n\n<Callout type="note">Inside</Callout>\n\n| a | b |\n| --- | --- |\n\n```js\nconst a = 1;\n```\n',
    );
    expect(text).toBe("Head Some bold link and code. Inside a b const a = 1;");
  });

  it("makes labels from folder names", () => {
    expect(sectionLabel("recipes")).toBe("Recipes");
    expect(sectionLabel("getting-started")).toBe("Getting started");
  });

  it("has an entry for each page of the site, with its section and its title", async () => {
    const entries = await buildSearchIndex(contentDir);
    expect(entries.length).toBeGreaterThanOrEqual(14);
    expect(entries.find((entry) => entry.path === "docs")).toMatchObject({ section: "Docs" });
    const bfcache = entries.find((entry) => entry.path === "docs/concepts/back-forward-cache");
    expect(bfcache).toMatchObject({ section: "Concepts" });
    expect(bfcache?.title).toMatch(/bfcache/);
    expect(entries.find((entry) => entry.path === "docs/recipes/flush-opentelemetry")).toMatchObject({ section: "Recipes" });
    for (const entry of entries) expect(entry.text.length, entry.path).toBeGreaterThan(100);
  });
});
