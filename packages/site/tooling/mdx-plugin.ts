import { CODE_LANGUAGES, CODE_THEMES, mdxPagePlugin, rehypeExportToc, type MdxProcessor, type TreeNode } from "@mark1russell7/site-pages/mdx";
import { createProcessor, type ProcessorOptions } from "@mdx-js/mdx";
import mdx from "@mdx-js/rollup";
import rehypeShiki from "@shikijs/rehype";
import rehypeAutolinkHeadings from "rehype-autolink-headings";
import rehypeSlug from "rehype-slug";
import remarkFrontmatter from "remark-frontmatter";
import remarkGfm from "remark-gfm";
import remarkMdxFrontmatter from "remark-mdx-frontmatter";

/** The remark plugins of the pages. The search index uses them too, so it sees the same tree as the page. */
const REMARK_PLUGINS: NonNullable<ProcessorOptions["remarkPlugins"]> = [remarkFrontmatter, [remarkMdxFrontmatter, { name: "frontmatter" }], remarkGfm];

/** This function makes the MDX compiler of the search index. `readPageTrees` gives the last plugin, which reads the HTML tree. */
export function pageProcessor(lastRehypePlugin: () => (tree: TreeNode) => void): MdxProcessor {
  return createProcessor({ remarkPlugins: REMARK_PLUGINS, rehypePlugins: [rehypeSlug, lastRehypePlugin] });
}

/**
 * This plugin compiles `.mdx` files. Each module exports:
 * - `default`: the page component
 * - `frontmatter`: the YAML frontmatter
 * - `toc`: the `h2` and `h3` headings
 *
 * This file gives only the compiler of this site. The plugin around it is
 * `mdxPagePlugin` of `@mark1russell7/site-pages`. Shiki highlights the code at
 * build time, so the browser gets no highlighter.
 */
export function mdxPlugin(): ReturnType<typeof mdxPagePlugin> {
  return mdxPagePlugin(
    mdx({
      remarkPlugins: REMARK_PLUGINS,
      rehypePlugins: [
        // Each code block gets the colors of the light and the dark theme as CSS variables.
        [rehypeShiki, { themes: CODE_THEMES, defaultColor: false, langs: [...CODE_LANGUAGES], fallbackLanguage: "text" }],
        rehypeSlug,
        rehypeExportToc,
        [rehypeAutolinkHeadings, { behavior: "wrap", properties: { className: ["heading-anchor"] } }],
      ],
    }),
  );
}
