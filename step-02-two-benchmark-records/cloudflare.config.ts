import { bindings, defineConfig, exports, triggers } from "cf/config";

export default defineConfig({
  worker: {
    name: "ambient-step-02-worker",
    compatibilityDate: "2026-12-30",
    entrypoint: "src/worker.ts",
    observability: {
      enabled: true,
      traces: {
        enabled: true,
      },
    },
    triggers: [
      triggers.scheduled({
        schedule: "*/15 * * * *",
      }),
      triggers.queue({
        deadLetterQueue: "ambient-step-02-inbox-dlq",
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 4,
        name: "ambient-step-02-inbox",
      }),
      triggers.queue({
        maxBatchSize: 10,
        maxBatchTimeout: 5,
        maxRetries: 3,
        name: "ambient-step-02-inbox-dlq",
      }),
    ],
    env: {
      CLOUDFLARE_ACCOUNT_ID: bindings.text("0a4c8c1c4b9f4939aa85001eafce146d"),
      AI_GATEWAY_NAME: bindings.text("ledger-desk"),
      AI_GATEWAY_PROVIDER: bindings.text("google-ai-studio"),
      INBOX_DLQ_NAME: bindings.text("ambient-step-02-inbox-dlq"),
      INBOX_QUEUE: bindings.queue({
        name: "ambient-step-02-inbox",
      }),
      TENANT_COORDINATOR: bindings.durableObject({
        worker: "ambient-step-02-worker",
        exportName: "TenantCoordinator",
      }),
      WATCH_BILLS_WORKFLOW: bindings.workflow({
        name: "ambient-step-02-watch-bills",
        worker: "ambient-step-02-worker",
        exportName: "WatchBillsWorkflow",
      }),
      AI: bindings.ai({}),
      SOURCES_URL: bindings.text("https://ambient-step-02-sources.moh-tayyab.workers.dev"),
    },
    exports: {
      TenantCoordinator: exports.durableObject({
        storage: "sqlite",
      }),
      WatchBillsWorkflow: exports.workflow({
        name: "ambient-step-02-watch-bills",
      }),
    },
  },
});
