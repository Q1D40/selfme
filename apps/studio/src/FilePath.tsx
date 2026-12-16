import { useLayoutEffect, useRef } from "react";
import "./design-path-display.js";

export interface FilePathOptions {
  path: string;
  fullPath?: string;
  displayPath?: string;
  roots?: readonly string[];
  peers?: readonly string[];
  tag?: string;
  className?: string;
  directoryClass?: string;
  filenameClass?: string;
}
export interface FilePathPlan {
  fullPath: string;
  displayPath: string;
  uniqueTail: string;
  variants: string[];
}
declare global {
  interface Window {
    SelfMePathDisplay: {
      create(options: FilePathOptions): HTMLElement;
      refresh(root: HTMLElement): void;
      relative(path: string, roots?: readonly string[]): string;
      context(options: Pick<FilePathOptions, "roots" | "peers">): {
        describe(options: FilePathOptions): FilePathPlan;
        create(options: FilePathOptions): HTMLElement;
      };
      format(
        plan: FilePathPlan,
        width: number,
        measure: (text: string) => number,
      ): { directory: string; filename: string; text: string };
    };
  }
}

/** The canonical formatter owns measured shortening; the full file identity remains untouched. */
export function FilePath({
  path,
  fullPath,
  displayPath,
  roots,
  peers,
}: FilePathOptions) {
  const host = useRef<HTMLSpanElement>(null);
  const rootsKey = JSON.stringify(roots ?? []),
    peersKey = JSON.stringify(peers ?? []);
  useLayoutEffect(() => {
    const node = host.current;
    if (!node) return;
    node.replaceChildren(
      window.SelfMePathDisplay.create({
        path,
        fullPath,
        displayPath,
        roots,
        peers,
        tag: "span",
      }),
    );
    window.SelfMePathDisplay.refresh(node);
    return () => node.replaceChildren();
  }, [path, fullPath, displayPath, rootsKey, peersKey]);
  return <span className="preview-file-path" ref={host} />;
}
