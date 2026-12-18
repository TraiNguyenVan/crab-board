// Secrets configured outside wrangler.jsonc (preview/prod) and in tests.
// Wrangler's generated Env type only includes the public vars and bindings.
declare global {
  interface Env {
    BOARD_KEY?: string;
    VIEW_KEY?: string;
    SESSION_SECRET?: string;
  }
}

export {};
