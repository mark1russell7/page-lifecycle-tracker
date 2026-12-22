import { glob, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { preprocessCSS, resolveConfig } from "vite";
import { describe, expect, it } from "vitest";

/**
 * Each CSS module has a declaration next to it, with its class names. Thus a wrong class name is a type
 * error. `vite/client` alone types each module with an index signature, which accepts each name.
 *
 * To write the declarations again after a change of a CSS module, start this command in `packages/site`:
 * `pnpm exec vitest run --project "site (node)" css-modules -u`
 */
const SRC = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");

const filesOf = async (pattern: string): Promise<string[]> => (await Array.fromAsync(glob(pattern, { cwd: SRC }))).map((file) => file.replaceAll("\\", "/")).sort();

const config = await resolveConfig({ configFile: false, logLevel: "silent" }, "build");

/** This function gives the names of a CSS module, as Vite gives them to the page. */
async function keysOf(css: string, file: string): Promise<string[]> {
  const { modules } = await preprocessCSS(css, file, config);
  return Object.keys(modules ?? {}).sort();
}

const declarationOf = (keys: readonly string[]): string =>
  [
    "// The test src/styles/css-modules.test.ts writes this file from the CSS module. Do not change it by hand.",
    "declare const styles: {",
    ...keys.map((key) => `  readonly ${/^[A-Za-z_$][\w$]*$/.test(key) ? key : JSON.stringify(key)}: string;`),
    "};",
    "export default styles;",
    "",
  ].join("\n");

const modules = await filesOf("**/*.module.css");

describe("the declarations of the CSS modules", () => {
  it.each(modules)("%s has a declaration with its class names", async (module) => {
    const file = path.join(SRC, module);
    const keys = await keysOf(await readFile(file, "utf8"), file);
    expect(keys.length).toBeGreaterThan(0);
    await expect(declarationOf(keys)).toMatchFileSnapshot(`${file}.d.ts`);
  });

  it("has no declaration of a CSS module that is gone", async () => {
    expect(modules.length).toBeGreaterThan(0);
    expect((await filesOf("**/*.module.css.d.ts")).filter((file) => !modules.includes(file.slice(0, -".d.ts".length)))).toEqual([]);
  });

  it("reads each class name one time, also in a list, a nested rule and a media query", async () => {
    const css = ".b, .a:hover { color: red }\n.a { & .c { top: 0 } }\n@media print { .d-e { top: 0 } }\n:global(.f) { top: 0 }\n";
    const keys = await keysOf(css, path.join(SRC, "sample.module.css"));
    expect(keys).toEqual(["a", "b", "c", "d-e"]);
    expect(declarationOf(keys)).toContain('  readonly "d-e": string;');
  });
});
