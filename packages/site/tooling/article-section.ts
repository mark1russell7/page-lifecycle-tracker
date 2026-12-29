import { sectionLabel } from "@mark1russell7/site-pages";

/** The group of a page: "docs/concepts/marks" gives "Concepts", and "docs/api" gives "Docs". */
export function articleSection(routePath: string): string {
  const segments = routePath.split("/");
  return sectionLabel((segments.length > 2 ? segments[1] : segments[0]) ?? "");
}
