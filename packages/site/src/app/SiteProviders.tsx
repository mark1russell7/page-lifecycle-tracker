import { ContentRegistryProvider, PreferenceStoreProvider, ThemeProvider, type PreferenceStore } from "@mark1russell7/site-pages/react";
import type { ReactNode } from "react";
import type { ContentRegistry } from "../content/types.ts";
import { THEME_STORAGE_KEY } from "./site.ts";

/** The services that the components get from outside. The tests give their own values. */
export type SiteServices = {
  content: ContentRegistry;
  preferences: PreferenceStore;
};

/** The providers of the site, around the router. */
export function SiteProviders({ services, children }: { services: SiteServices; children: ReactNode }) {
  return (
    <PreferenceStoreProvider store={services.preferences}>
      <ThemeProvider store={services.preferences} storageKey={THEME_STORAGE_KEY}>
        <ContentRegistryProvider registry={services.content}>{children}</ContentRegistryProvider>
      </ThemeProvider>
    </PreferenceStoreProvider>
  );
}
