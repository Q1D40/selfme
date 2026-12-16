import path from "node:path";

/** CLI processes need real files, rather than Electron's virtual ASAR filesystem. */
export function capabilityResourceRoot(
  desktopDirectory: string,
  paths: Pick<typeof path, "resolve"> = path,
) {
  const unpacked = desktopDirectory.replace(
    /([\\/][^\\/]+\.asar)(?=[\\/])/,
    "$1.unpacked",
  );
  return paths.resolve(unpacked, "../capabilities");
}
