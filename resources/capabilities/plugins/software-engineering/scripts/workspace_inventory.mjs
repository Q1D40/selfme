import { lstat, readFile, readdir, realpath } from "node:fs/promises";
import path from "node:path";

// Inventory only: never run scripts, install dependencies or read environment files.
const ignored = new Set([
  "node_modules",
  "vendor",
  "target",
  "dist",
  "build",
  "coverage",
  "__pycache__",
]);
const manifests = new Set([
  "package.json",
  "pyproject.toml",
  "Cargo.toml",
  "go.mod",
  "pubspec.yaml",
  "Package.swift",
]);
async function inventory(root) {
  root = await realpath(root);
  if (!(await lstat(root)).isDirectory())
    throw Error("Root must be a directory.");
  const found = [],
    skipped = [];
  let visited = 0,
    truncated = false;
  async function scan(dir, depth) {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (++visited > 12000) {
        truncated = true;
        return;
      }
      const relative = path
        .relative(root, path.join(dir, entry.name))
        .split(path.sep)
        .join("/");
      if (entry.name.startsWith(".") || ignored.has(entry.name)) continue;
      if (entry.isSymbolicLink()) {
        skipped.push({ path: relative, reason: "symlink" });
        continue;
      }
      if (entry.isDirectory()) {
        if (depth < 6) await scan(path.join(dir, entry.name), depth + 1);
        else {
          truncated = true;
          skipped.push({ path: relative, reason: "depth-limit" });
        }
        if (truncated && visited > 12000) return;
      } else if (entry.isFile() && manifests.has(entry.name)) {
        if (found.length >= 80) {
          truncated = true;
          return;
        }
        const item = { path: relative, kind: entry.name };
        if (entry.name === "package.json") {
          try {
            const file = path.join(dir, entry.name);
            if ((await lstat(file)).size > 128 * 1024)
              throw Error("manifest-size-limit");
            const json = JSON.parse(await readFile(file, "utf8"));
            for (const key of ["name", "packageManager"])
              if (typeof json[key] === "string")
                item[key] = json[key].slice(0, 500);
            if (
              json.scripts &&
              typeof json.scripts === "object" &&
              !Array.isArray(json.scripts)
            )
              item.scripts = Object.fromEntries(
                Object.entries(json.scripts)
                  .slice(0, 100)
                  .filter(([, value]) => typeof value === "string")
                  .map(([key, value]) => [key, value.slice(0, 2000)]),
              );
            const patterns = Array.isArray(json.workspaces)
              ? json.workspaces
              : json.workspaces?.packages;
            if (Array.isArray(patterns))
              item.workspaces = patterns
                .filter((v) => typeof v === "string")
                .slice(0, 80);
          } catch (e) {
            item.error = e.message;
          }
        }
        found.push(item);
      }
    }
  }
  await scan(root, 0);
  return {
    root,
    manifests: found.sort((a, b) => a.path.localeCompare(b.path)),
    skipped: skipped.slice(0, 100),
    truncated,
    limits: { entries: 12000, manifests: 80, depth: 6 },
    notes: [
      "Scripts are declarations, not successful commands. No dependency or service was started.",
      "Non-Node manifests are located but not interpreted; read their actual workspace declarations.",
      "Hidden directories, symlinks, generated output and dependency directories are excluded.",
    ],
  };
}
const args = process.argv.slice(2);
if (args.length !== 1 || args[0] === "--help") {
  console.log(
    "node workspace_inventory.mjs ROOT\nRead-only bounded manifest inventory; no command execution.",
  );
  if (args[0] !== "--help") process.exitCode = 1;
} else
  inventory(args[0])
    .then((result) => console.log(JSON.stringify(result, null, 2)))
    .catch((e) => {
      console.error(e.message);
      process.exitCode = 1;
    });
