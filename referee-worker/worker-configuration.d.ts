// Generated shape matching `wrangler types` from wrangler.jsonc (re-run `npm run types` after changing bindings)
interface Env {
  ALLOWED_ORIGIN: string;
  MAX_CLOCK_DRIFT_MS: string;
  /** 32-byte hex Ed25519 seed provisioned via `wrangler secret put REFEREE_SIGNING_SEED` */
  REFEREE_SIGNING_SEED?: string;
}
