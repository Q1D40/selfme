import { useT } from "./localization.tsx";
import { useEffect, useLayoutEffect, useRef } from "react";
import "./design-highlight.js";
import "./design-path-display.js";
import "./design-code-preview.js";

export interface CodePreviewProps {
  path: string;
  content: string;
  mode?: "file" | "diff";
  operation?: "create" | "update" | "delete" | "rename";
  fullPath?: string;
  displayPath?: string;
  projectRoots?: readonly string[];
  pathPeers?: readonly string[];
  sourceVersion?: string;
  description?: string;
  excerpt?: boolean;
  range?: { startLine: number; endLine: number };
  onReady?: (root: HTMLElement) => void;
  onNotice?: (message: string) => void;
}

declare global {
  interface Window {
    SelfMeCodePreview: {
      file(
        options: Omit<CodePreviewProps, "mode" | "onReady" | "onNotice"> & {
          header?: boolean;
          translate?: (source: string) => string;
          lineNumberStart?: number;
        },
      ): HTMLElement;
      diff(options: {
        path: string;
        diff: string;
        translate?: (source: string) => string;
        fullPath?: string;
        displayPath?: string;
        projectRoots?: readonly string[];
        pathPeers?: readonly string[];
      }): HTMLElement;
      locate(root: HTMLElement): boolean;
    };
  }
}

/** The canonical workbench renderer owns source tokens, line numbers and copying. */
export function CodePreview({
  path,
  content,
  mode = "file",
  operation,
  fullPath,
  displayPath,
  projectRoots,
  pathPeers,
  sourceVersion,
  description,
  excerpt,
  range,
  onReady,
  onNotice,
}: CodePreviewProps) {
  const tr = useT();
  const host = useRef<HTMLDivElement>(null);
  const ready = useRef(onReady);
  ready.current = onReady;
  const rootsKey = JSON.stringify(projectRoots ?? []),
    peersKey = JSON.stringify(pathPeers ?? []);
  useLayoutEffect(() => {
    const root = host.current;
    if (!root) return;
    const reader = window.SelfMeCodePreview;
    root.replaceChildren(
      mode === "diff"
        ? reader.diff({
            translate: tr,
            path,
            diff: content,
            fullPath,
            displayPath,
            projectRoots,
            pathPeers,
          })
        : reader.file({
            translate: tr,
            path,
            content,
            operation,
            fullPath,
            displayPath,
            projectRoots,
            pathPeers,
            sourceVersion,
            description,
            excerpt,
            range,
          }),
    );
    ready.current?.(root);
    return () => root.replaceChildren();
  }, [
    tr,
    path,
    content,
    mode,
    operation,
    fullPath,
    displayPath,
    rootsKey,
    peersKey,
    sourceVersion,
    description,
    excerpt,
    range?.startLine,
    range?.endLine,
  ]);
  useEffect(() => {
    if (!onNotice) return;
    const notice = (event: Event) => {
      const message = (event as CustomEvent<{ message?: unknown }>).detail
        ?.message;
      if (typeof message === "string") onNotice(message);
    };
    window.addEventListener("selfme:code-preview-notice", notice);
    return () =>
      window.removeEventListener("selfme:code-preview-notice", notice);
  }, [onNotice]);
  return <div className="selfme-code-preview" ref={host} />;
}
