import { lstat, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

export interface AntigravityWorkspaceScope {
  cwd: string;
  directories: string[];
  identities: Array<{ path: string; identity: string }>;
  key: string;
}

export async function antigravityWorkspaceScope(
  cwd: string,
  roots: string[] = [],
): Promise<AntigravityWorkspaceScope> {
  const inspect = async (directory: string) => {
    if (!path.isAbsolute(directory) || /[\u0000-\u001f]/.test(directory))
      throw new Error("工作范围必须使用本机目录的绝对路径。");
    const actual = await realpath(directory);
    const info = await stat(actual, { bigint: true });
    if (!info.isDirectory()) throw new Error("工作范围中有不可用的目录。");
    return { path: actual, identity: `${info.dev}:${info.ino}` };
  };
  const primary = await inspect(cwd);
  const extra = await Promise.all(roots.map(inspect));
  const unique = new Map([primary, ...extra].map((item) => [item.path, item]));
  const identities = [...unique.values()].sort((a, b) =>
    a.path.localeCompare(b.path),
  );
  return {
    cwd: primary.path,
    directories: [
      primary.path,
      ...identities.map((item) => item.path).filter((p) => p !== primary.path),
    ],
    identities,
    key: JSON.stringify([primary.path, identities]),
  };
}

export class AntigravityWorkspaceConsentRequired extends Error {
  constructor(readonly scope: AntigravityWorkspaceScope) {
    super("需要先在 SelfMe 确认 Antigravity CLI 的完整工作范围，才能继续。");
  }
}

/** Explicit, in-memory directory grants; never changes the CLI's authentication or trust files. */
export class AntigravityWorkspaceAuthority {
  readonly approved: Map<string, string>;
  private pending = new Map<string, AntigravityWorkspaceScope>();
  private generation = 0;
  epoch = 0;
  constructor(
    private managedRoot?: string,
    approved?: Map<string, string>,
    private workspaceOrigin?: (cwd: string) => string | undefined,
  ) {
    this.approved = approved ?? new Map();
  }
  async permits(scope: AntigravityWorkspaceScope) {
    const results = await Promise.all(
      scope.identities.map(
        async (item) =>
          this.approved.get(item.path) === item.identity ||
          (await isManagedAntigravityWorkspace(this.managedRoot, item.path)),
      ),
    );
    if (results.every(Boolean)) return true;
    // A private snapshot is usable only while its one original is already trusted.
    // Do not persist a grant, extend it to siblings or trust other project roots.
    if (scope.identities.length !== 1 || !this.workspaceOrigin) return false;
    const origin = this.workspaceOrigin(scope.cwd);
    if (!origin) return false;
    const source = await antigravityWorkspaceScope(origin);
    const allowed =
      this.approved.get(source.cwd) === source.identities[0].identity ||
      (await isManagedAntigravityWorkspace(this.managedRoot, source.cwd));
    return (
      allowed &&
      this.workspaceOrigin(scope.cwd) === origin &&
      (await antigravityWorkspaceScope(scope.cwd)).key === scope.key
    );
  }
  challenge(scope: AntigravityWorkspaceScope) {
    const id = randomUUID();
    if (this.pending.size >= 64)
      throw new Error("待确认的工作范围过多，请先处理已有确认。");
    this.pending.set(id, scope);
    return {
      id,
      key: scope.key,
      cwd: scope.cwd,
      directories: [...scope.directories],
    };
  }
  async respond(id: string, accept: boolean) {
    const scope = this.pending.get(id);
    const generation = this.generation;
    if (!scope) throw new Error("工作范围确认已失效，请重新发起操作。");
    if (accept) {
      const current = await antigravityWorkspaceScope(
        scope.cwd,
        scope.directories,
      );
      if (generation !== this.generation || !this.pending.has(id))
        throw new Error("工作范围确认已失效，请重新发起操作。");
      if (current.key !== scope.key)
        throw new Error("目录位置已变化，请重新确认工作范围。");
      for (const item of scope.identities)
        this.approved.set(item.path, item.identity);
      this.epoch++;
    }
    this.pending.delete(id);
  }
  discardPending() {
    this.generation++;
    this.pending.clear();
  }
}

const conversationId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Only the private root and direct UUID workspaces created by SelfMe are host-managed. */
export async function isManagedAntigravityWorkspace(
  root: string | undefined,
  cwd: string,
) {
  if (!root) return false;
  try {
    const [parent, current] = await Promise.all([lstat(root), lstat(cwd)]);
    for (const info of [parent, current]) {
      if (!info.isDirectory() || info.isSymbolicLink()) return false;
      if (
        process.platform !== "win32" &&
        ((info.mode & 0o022) !== 0 || info.uid !== process.getuid?.())
      )
        return false;
    }
    const [base, directory] = await Promise.all([
      realpath(root),
      realpath(cwd),
    ]);
    return (
      directory === base ||
      (path.dirname(directory) === base &&
        conversationId.test(path.basename(directory)))
    );
  } catch {
    return false;
  }
}
