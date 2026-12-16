import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, mkdtemp, writeFile, rename, rm } from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
const execute = promisify(execFile);
export type GitRunner = (
  args: string[],
  options: { timeout: number; maxBuffer: number; signal?: AbortSignal },
) => Promise<Buffer>;
const runGit: GitRunner = async (args, options) => {
  const result = await execute("git", args, {
    ...options,
    encoding: "buffer",
    windowsHide: true,
    env: {
      ...process.env,
      GIT_TERMINAL_PROMPT: "0",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: process.platform === "win32" ? "NUL" : "/dev/null",
    },
  });
  return result.stdout;
};
/** Read Git objects only: no checkout, hooks, filters, package scripts or submodules. */
export async function downloadPluginRepository(
  url: string,
  parent: string,
  validate: (directory: string) => void,
  run: GitRunner = runGit,
  signal?: AbortSignal,
) {
  const endpoint = new URL(url);
  if (
    !["http:", "https:"].includes(endpoint.protocol) ||
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash
  )
    throw Error("请输入不含账号密码或查询参数的 HTTP(S) 仓库地址。");
  await mkdir(parent, { recursive: true });
  const stage = await mkdtemp(path.join(parent, ".download-")),
    bare = path.join(stage, "objects"),
    content = path.join(stage, "content");
  const deadline = Date.now() + 45000;
  const git = (args: string[], maxBuffer = 1024 * 1024) => {
    signal?.throwIfAborted();
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw Error("仓库下载超时，请稍后重试。");
    return run(args, { timeout, maxBuffer, signal });
  };
  try {
    try {
      await git(
        [
          "-c",
          "core.hooksPath=",
          "clone",
          "--bare",
          "--depth=1",
          "--single-branch",
          "--template=",
          "--",
          endpoint.href,
          bare,
        ],
        256 * 1024,
      );
    } catch {
      if (signal?.aborted) throw Error("插件下载已取消。");
      throw Error(
        "无法获取仓库，请检查地址、Git 安装和访问权限；也可以选择已下载的本地文件夹。",
      );
    }
    const revision = (await git(["-C", bare, "rev-parse", "HEAD"]))
      .toString()
      .trim();
    if (!/^[a-f0-9]{40,64}$/.test(revision)) throw Error("仓库版本无效。");
    const tree = (
      await git([
        "-C",
        bare,
        "ls-tree",
        "-r",
        "-l",
        "-z",
        "--full-tree",
        revision,
      ])
    )
      .toString("utf8")
      .split("\0")
      .filter(Boolean);
    if (tree.length > 512)
      throw Error("插件仓库超过 512 个文件，请选择包含所需插件的本地文件夹。");
    let total = 0;
    const files = tree.map((row) => {
      const at = row.indexOf("\t"),
        header = row.slice(0, at).trim().split(/\s+/),
        name = row.slice(at + 1);
      if (
        at < 0 ||
        header.length !== 4 ||
        !/^100(?:644|755)$/.test(header[0]) ||
        header[1] !== "blob" ||
        !/^[a-f0-9]{40,64}$/.test(header[2])
      )
        throw Error("插件仓库包含链接或子模块，请使用完整的本地文件夹添加。");
      const size = Number(header[3]);
      if (
        !Number.isSafeInteger(size) ||
        size < 0 ||
        size > 128 * 1024 ||
        (total += size) > 8 * 1024 * 1024
      )
        throw Error("插件仓库超过读取大小限制，请选择所需插件的本地文件夹。");
      if (
        !name ||
        name.includes("\\") ||
        path.isAbsolute(name) ||
        name
          .split("/")
          .some((v) => v === ".." || v === "." || v === ".git" || !v)
      )
        throw Error("插件仓库包含无效路径。");
      return { name, size, oid: header[2], mode: header[0] };
    });
    await mkdir(content);
    for (const file of files) {
      const bytes = await git(
        ["-C", bare, "cat-file", "blob", file.oid],
        128 * 1024 + 1,
      );
      if (bytes.length !== file.size) throw Error("仓库文件内容与索引不符。");
      const target = path.resolve(content, file.name);
      if (!target.startsWith(content + path.sep))
        throw Error("仓库文件越过安装范围。");
      await mkdir(path.dirname(target), { recursive: true });
      await writeFile(target, bytes, {
        mode: file.mode === "100755" ? 0o700 : 0o600,
      });
    }
    signal?.throwIfAborted();
    validate(content);
    const directory = path.join(parent, randomUUID());
    await rename(content, directory);
    return { directory, revision };
  } finally {
    await rm(stage, { recursive: true, force: true });
  }
}
