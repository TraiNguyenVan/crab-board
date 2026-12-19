import type { BootConfig } from "../../shared/api";
import { esc } from "./shared";

export function boardPage({ cfg, version }: { cfg: BootConfig; version: string }): string {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Board - ${esc(cfg.board)}</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="/app.css?v=${esc(version)}">
<link rel="stylesheet" href="/crab-ui.css">
<style>
 html,body{margin:0;height:100%;width:100%;overflow:hidden;background:#fff}
  #root{position:fixed;inset:0}
  #hud{display:none}
</style>
<script>window.__CFG = ${JSON.stringify(cfg)};</script>
</head><body><div id="root"></div><div id="hud">connecting</div>
<script src="/app.js?v=${esc(version)}"></script>
<script src="/crab-ui.js"></script></body></html>`;
}
