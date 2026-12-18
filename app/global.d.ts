import type { BootConfig } from "../shared/api";
declare global {
  interface Window {
    __CFG?: BootConfig;
  }
}
export {};
