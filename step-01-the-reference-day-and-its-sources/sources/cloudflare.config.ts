import { bindings, defineConfig } from "cf/config";

export default defineConfig({
  worker: {
    name: "ambient-step-01-sources",
    compatibilityDate: "2026-12-30",
    entrypoint: "src/index.ts",
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    env: {
      SOURCES_PUBLIC_URL: bindings.text("https://ambient-step-01-sources.moh-tayyab.workers.dev"),
    },
  },
});
