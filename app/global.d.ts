import type { BootConfig, HomeConfig } from "../shared/api";
declare global {
  interface Window {
    __CFG?: BootConfig;
    __HOME?: HomeConfig;
  }
}
export {};
