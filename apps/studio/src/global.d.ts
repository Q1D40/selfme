import type { DesktopAPI } from "../../../packages/contracts/src/contracts.ts";
declare global {
  interface Window {
    selfme?: DesktopAPI;
  }
}
