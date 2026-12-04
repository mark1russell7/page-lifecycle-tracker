import { REACT_TOKENS } from "@mark1russell7/site-pages/react";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { THEME_STORAGE_KEY } from "../app/site.ts";

const siteDir = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/** This function gives the names of the custom properties that each rule of `selector` sets. The token rules have no nested blocks. */
function tokensOf(css: string, selector: string): Set<string> {
  const names = new Set<string>();
  let start = css.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`tokens.css has no rule ${selector}`);
  while (start >= 0) {
    const block = css.slice(start, css.indexOf("}", start));
    for (const match of block.matchAll(/(--[\w-]+)\s*:/g)) names.add(match[1]!);
    start = css.indexOf(`${selector} {`, start + selector.length);
  }
  return names;
}

const KIT_TOKENS = Object.keys(REACT_TOKENS);

const readTokens = () => readFile(path.join(siteDir, "src", "styles", "tokens.css"), "utf8");

describe("the tokens of the React kit of site-pages", () => {
  // A token with no value makes a part of the kit use its light fallback, also in the dark theme.
  it("has a value for each token in the light theme", async () => {
    const css = await readTokens();
    expect(KIT_TOKENS.length).toBeGreaterThan(0);
    expect(KIT_TOKENS.filter((name) => !tokensOf(css, ":root").has(name))).toEqual([]);
  });

  // The two dark rules change the same kit tokens, so the button and the system give the same dark theme.
  it("changes the same tokens in the dark rule of the button and in the dark rule of the system", async () => {
    const css = await readTokens();
    const selected = tokensOf(css, ':root[data-theme="dark"]');
    const system = tokensOf(css, ':root:not([data-theme="light"])');
    expect(KIT_TOKENS.filter((name) => selected.has(name) !== system.has(name))).toEqual([]);
    expect(KIT_TOKENS.filter((name) => selected.has(name)).length).toBeGreaterThan(0);
  });

  it("reads each rule of a selector", () => {
    const css = ":root {\n  --a: 1;\n}\n:root[x] {\n  --b: 2;\n}\n:root {\n  --c: 3;\n}\n";
    expect([...tokensOf(css, ":root")]).toEqual(["--a", "--c"]);
  });
});

describe("the theme key", () => {
  // The script in the head sets the theme before the first paint. A different key shows the wrong theme first.
  it("is the key that the script in the head of index.html reads", async () => {
    const html = await readFile(path.join(siteDir, "index.html"), "utf8");
    expect(html).toContain(`localStorage.getItem("${THEME_STORAGE_KEY}")`);
  });
});
