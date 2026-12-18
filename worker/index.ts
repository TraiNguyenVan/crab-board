/**
 * Worker entry. Stage 1 skeleton: re-exports the existing JavaScript Worker so
 * the build works from day one. Codex-A replaces this with the Hono app.
 */
export { default, BoardRoom, Registry } from "../src/index.js";
