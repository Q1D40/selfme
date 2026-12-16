/* Shared product icon geometry, used by both entries. */
import type { SVGProps } from "react";

import { iconSprite as sprite } from "./icon-sprite.ts";
const glyphs = {
  selfme: { id: "i-selfme", viewBox: "0 0 1000 1000" },
  home: { id: "i-home", viewBox: "0 0 24 24" },
  grid: { id: "i-grid", viewBox: "0 0 24 24" },
  layers: { id: "i-layers", viewBox: "0 0 24 24" },
  bell: { id: "i-bell", viewBox: "0 0 24 24" },
  sliders: { id: "i-sliders", viewBox: "0 0 24 24" },
  sun: { id: "i-sun", viewBox: "0 0 24 24" },
  moon: { id: "i-moon", viewBox: "0 0 24 24" },
  panel: { id: "i-panel", viewBox: "0 0 24 24" },
  preview: { id: "i-preview", viewBox: "0 0 24 24" },
  "chevron-down": { id: "i-chevron-down", viewBox: "0 0 24 24" },
  "chevron-right": { id: "i-chevron-right", viewBox: "0 0 24 24" },
  plus: { id: "i-plus", viewBox: "0 0 24 24" },
  ellipsis: { id: "i-ellipsis", viewBox: "0 0 24 24" },
  x: { id: "i-x", viewBox: "0 0 24 24" },
  search: { id: "i-search", viewBox: "0 0 24 24" },
  copy: { id: "i-copy", viewBox: "0 0 24 24" },
  message: { id: "i-message", viewBox: "0 0 24 24" },
  messages: { id: "i-messages", viewBox: "0 0 24 24" },
  "chevron-up": { id: "i-chevron-up", viewBox: "0 0 24 24" },
  check: { id: "i-check", viewBox: "0 0 24 24" },
  "check-circle": { id: "i-check-circle", viewBox: "0 0 24 24" },
  "circle-slash": { id: "i-circle-slash", viewBox: "0 0 24 24" },
  clock: { id: "i-clock", viewBox: "0 0 24 24" },
  play: { id: "i-play", viewBox: "0 0 24 24" },
  pause: { id: "i-pause", viewBox: "0 0 24 24" },
  microphone: { id: "i-microphone", viewBox: "0 0 24 24" },
  "alert-circle": { id: "i-alert-circle", viewBox: "0 0 24 24" },
  info: { id: "i-info", viewBox: "0 0 24 24" },
  compass: { id: "i-compass", viewBox: "0 0 24 24" },
  folder: { id: "i-folder", viewBox: "0 0 24 24" },
  "folder-x": { id: "i-folder-x", viewBox: "0 0 24 24" },
  history: { id: "i-history", viewBox: "0 0 24 24" },
  list: { id: "i-list", viewBox: "0 0 24 24" },
  settings: { id: "i-settings", viewBox: "0 0 24 24" },
  "settings-solid": { id: "i-settings-solid", viewBox: "0 0 24 24" },
  file: { id: "i-file", viewBox: "0 0 24 24" },
  image: { id: "i-image", viewBox: "0 0 24 24" },
  link: { id: "i-link", viewBox: "0 0 24 24" },
  "app-window": { id: "i-app-window", viewBox: "0 0 24 24" },
  pin: { id: "i-pin", viewBox: "0 0 24 24" },
  "pin-solid": { id: "i-pin-solid", viewBox: "0 0 24 24" },
  trash: { id: "i-trash", viewBox: "0 0 24 24" },
  external: { id: "i-external", viewBox: "0 0 24 24" },
  "ai-pointer": { id: "i-ai-pointer", viewBox: "0 0 24 24" },
  monitor: { id: "i-monitor", viewBox: "0 0 24 24" },
  refresh: { id: "i-refresh", viewBox: "0 0 24 24" },
  lock: { id: "i-lock", viewBox: "0 0 24 24" },
  terminal: { id: "i-terminal", viewBox: "0 0 24 24" },
  wrench: { id: "i-wrench", viewBox: "0 0 24 24" },
  extension: { id: "i-extension", viewBox: "0 0 24 24" },
  "extension-solid": { id: "i-extension-solid", viewBox: "0 0 24 24" },
  skills: { id: "i-skills", viewBox: "0 0 24 24" },
  "skills-solid": { id: "i-skills-solid", viewBox: "0 0 24 24" },
  "tool-enhance": { id: "i-tool-enhance", viewBox: "0 0 24 24" },
  "tool-enhance-solid": { id: "i-tool-enhance-solid", viewBox: "0 0 24 24" },
  plug: { id: "i-plug", viewBox: "0 0 24 24" },
  "plug-solid": { id: "i-plug-solid", viewBox: "0 0 24 24" },
  connector: { id: "i-connector", viewBox: "0 0 24 24" },
  "connector-solid": { id: "i-connector-solid", viewBox: "0 0 24 24" },
  minus: { id: "i-minus", viewBox: "0 0 24 24" },
  square: { id: "i-square", viewBox: "0 0 24 24" },
  book: { id: "i-book", viewBox: "0 0 24 24" },
  "arrow-left": { id: "i-arrow-left", viewBox: "0 0 24 24" },
  "arrow-up": { id: "i-arrow-up", viewBox: "0 0 24 24" },
  expand: { id: "i-expand", viewBox: "0 0 24 24" },
  "map-fit": { id: "i-map-fit", viewBox: "0 0 24 24" },
  "map-focus": { id: "i-map-focus", viewBox: "0 0 24 24" },
  "map-layout": { id: "i-map-layout", viewBox: "0 0 24 24" },
  "map-group": { id: "i-map-group", viewBox: "0 0 24 24" },
  contract: { id: "i-contract", viewBox: "0 0 24 24" },
  model: { id: "i-model", viewBox: "0 0 24 24" },
  eye: { id: "i-eye", viewBox: "0 0 24 24" },
  "eye-off": { id: "i-eye-off", viewBox: "0 0 24 24" },
  download: { id: "i-download", viewBox: "0 0 24 24" },
  sparkles: { id: "i-sparkles", viewBox: "0 0 24 24" },
  globe: { id: "i-globe", viewBox: "0 0 24 24" },
  branch: { id: "i-branch", viewBox: "0 0 24 24" },
  experts: { id: "i-experts", viewBox: "0 0 24 24" },
  "experts-solid": { id: "i-experts-solid", viewBox: "0 0 24 24" },
  workbench: { id: "i-workbench", viewBox: "0 0 24 24" },
  "workbench-solid": { id: "i-workbench-solid", viewBox: "0 0 24 24" },
  mention: { id: "i-mention", viewBox: "0 0 24 24" },
  archive: { id: "i-archive", viewBox: "0 0 24 24" },
  "chevron-left": { id: "i-chevron-left", viewBox: "0 0 24 24" },
  "arrow-down": { id: "i-arrow-down", viewBox: "0 0 24 24" },
  edit: { id: "i-edit", viewBox: "0 0 24 24" },
  compose: { id: "i-compose", viewBox: "0 0 24 24" },
  "rotate-ccw": { id: "i-rotate-ccw", viewBox: "0 0 24 24" },
  "folder-open": { id: "i-folder-open", viewBox: "0 0 24 24" },
} as const;
const presentation = {
  width: 18,
  height: 18,
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.65,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;
const brand = { fill: "currentColor", stroke: "none" } as const;
export type DesignIconName = keyof typeof glyphs;
export type DesignIconProps = Omit<
  SVGProps<SVGSVGElement>,
  "name" | "children" | "dangerouslySetInnerHTML"
> & { name: DesignIconName };

/** Mount once inside the application. The complete canonical sprite is included in the app bundle. */
export function DesignIconSprite() {
  return (
    <span
      aria-hidden="true"
      style={{
        position: "absolute",
        width: 0,
        height: 0,
        overflow: "hidden",
        pointerEvents: "none",
      }}
      dangerouslySetInnerHTML={{ __html: sprite }}
    />
  );
}

/** The same symbol names, viewBox, geometry and presentation as the workbench. */
export function DesignIcon({ name, className, ...props }: DesignIconProps) {
  const glyph = glyphs[name];
  return (
    <svg
      {...presentation}
      {...(name === "selfme" ? brand : {})}
      className={className ? "ui-icon " + className : "ui-icon"}
      viewBox={glyph.viewBox}
      aria-hidden="true"
      focusable="false"
      {...props}
    >
      <use href={"#" + glyph.id} />
    </svg>
  );
}
