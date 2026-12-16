export const appRoot: string;
export function sourceDigest(
  root: string,
  directories: string[],
  files?: string[],
): string;
export function uiSourceVersion(root?: string): string;
export function uiSourcePlugin(): import("vite").Plugin;
