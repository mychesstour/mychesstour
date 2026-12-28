import { bindings, defineConfig, defineWorker } from "cf/config";
import { createWorkersResponseStoreSelfContainedConfig } from "@vinext/cloudflare/cache/config";

const ACCOUNT_ID = "155588e6fa575d7eb41f807a7396fec5";
const EMAIL_FROM_ADDRESS = "noreply@mychesstour.com";
const CHIP_SEND_PROXY_URL = "https://mychesstour.fly.dev";

const targets = {
  staging: {
    worker: "staging",
    bucket: "staging-response-store-cache-bodies",
    previewBucket: "preview-response-store-cache-bodies",
    vars: {
      CHIP_SEND_API_URL: "https://staging-api.chip-in.asia/api",
      AUDIT_LOG_PRUNE: "",
      PRE_LAUNCH: "",
    },
  },
  production: {
    worker: "production",
    bucket: "production-response-store-cache-bodies",
    previewBucket: null,
    vars: {
      CHIP_SEND_API_URL: "https://api.chip-in.asia/api",
      AUDIT_LOG_PRUNE: "",
      PRE_LAUNCH: "true",
    },
  },
} as const;

function resolveTarget(mode: string | undefined, isPreview: boolean) {
  const target = mode === "production" ? targets.production : targets.staging;
  if (!isPreview)
    return { worker: target.worker, bucket: target.bucket, vars: target.vars };
  if (!target.previewBucket) {
    throw new Error(
      "Worker Previews run on the staging Worker with staging secrets. Build and deploy them with --mode staging.",
    );
  }
  return {
    worker: target.worker,
    bucket: target.previewBucket,
    vars: target.vars,
  };
}

export default defineConfig(async ({ mode, isPreview }) => {
  const { worker, bucket, vars } = resolveTarget(mode, isPreview);
  const cache = await createWorkersResponseStoreSelfContainedConfig({
    worker,
    bucket,
  });

  return {
    accountId: ACCOUNT_ID,
    worker: defineWorker({
      ...cache,
      name: worker,
      entrypoint: "vinext/server/fetch-handler",
      compatibilityDate: "2026-11-26",
      compatibilityFlags: ["nodejs_compat"],
      placement: { mode: "smart" },
      observability: {
        enabled: true,
        redactQueryString: true,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 1 },
        traces: { enabled: true, headSamplingRate: 1 },
        issues: { enabled: true },
      },
      assets: {
        htmlHandling: "none",
        notFoundHandling: "none",
        runWorkerFirst: ["/*", "!/_next/static/*", "!/*/_next/static/*"],
      },
      env: {
        ...cache.env,
        ASSETS: bindings.assets(),
        SUPABASE_SECRET_KEY: bindings.secret(),
        CHIP_API_KEY: bindings.secret(),
        CHIP_BRAND_ID: bindings.secret(),
        CHIP_WEBHOOK_PUBLIC_KEY: bindings.secret(),
        CHIP_SEND_API_KEY: bindings.secret(),
        CHIP_SEND_API_SECRET: bindings.secret(),
        CHIP_SEND_PROXY_TOKEN: bindings.secret(),
        CHIP_SEND_WEBHOOK_PUBLIC_KEY: bindings.secret(),
        CLOUDFLARE_EMAIL_API_TOKEN: bindings.secret(),
        UPSTASH_REDIS_REST_URL: bindings.secret(),
        UPSTASH_REDIS_REST_TOKEN: bindings.secret(),
        CRON_SECRET: bindings.secret(),
        IDENTITY_HASH_KEY: bindings.secret(),
        GITHUB_TOKEN: bindings.secret(),
        GITHUB_WEBHOOK_SECRET: bindings.secret(),
        CHIP_SEND_API_URL: bindings.text(vars.CHIP_SEND_API_URL),
        CHIP_SEND_PROXY_URL: bindings.text(CHIP_SEND_PROXY_URL),
        AUDIT_LOG_PRUNE: bindings.text(vars.AUDIT_LOG_PRUNE),
        PRE_LAUNCH: bindings.text(vars.PRE_LAUNCH),
        CLOUDFLARE_EMAIL_ACCOUNT_ID: bindings.text(ACCOUNT_ID),
        EMAIL_FROM_ADDRESS: bindings.text(EMAIL_FROM_ADDRESS),
      },
    }),
  };
});
