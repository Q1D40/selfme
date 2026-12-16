import { test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { get } from "node:http";
import { Resources } from "../packages/engine/src/resources.ts";

async function sample() {
  const directory = await realpath(
    await mkdtemp(path.join(os.tmpdir(), "selfme-resources-")),
  );
  const root = path.join(directory, "project");
  await mkdir(path.join(root, "web"), { recursive: true });
  await writeFile(
    path.join(root, "README.md"),
    "# 项目说明\n\n[实现](source.ts)\n",
  );
  await writeFile(path.join(root, "source.ts"), "export const ready=true;\n");
  await writeFile(
    path.join(root, "web", "index.html"),
    '<!doctype html><title>本机试玩</title><link rel="stylesheet" href="/style.css"><h1>真实本地产物</h1>',
  );
  await writeFile(
    path.join(root, "web", "style.css"),
    "body { color: green; }",
  );
  await writeFile(path.join(root, "web", ".env"), "do-not-serve");
  await writeFile(path.join(directory, "outside.txt"), "outside");
  const resources = new Resources();
  return {
    root,
    directory,
    resources,
    close: async () => {
      await resources.close();
      await rm(directory, { recursive: true, force: true });
    },
  };
}
test("本地文件与相对链接按所属项目解析，路径与符号链接不能越界", async () => {
  const env = await sample();
  try {
    const readme = await env.resources.resolve(
      env.root,
      path.join(env.root, "README.md"),
    );
    assert.equal(readme.kind, "markdown");
    const code = await env.resources.resolve(
      env.root,
      "source.ts",
      path.join(env.root, "README.md"),
    );
    assert.equal(code.kind, "text");
    await assert.rejects(
      env.resources.resolve(env.root, "../outside.txt"),
      /超出了当前项目/,
    );
    await symlink(
      path.join(env.directory, "outside.txt"),
      path.join(env.root, "linked.txt"),
    );
    await assert.rejects(
      env.resources.resolve(env.root, "linked.txt"),
      /超出了当前项目/,
    );
    await assert.rejects(
      env.resources.resolve(env.root, "javascript:alert(1)"),
      /不支持/,
    );
  } finally {
    await env.close();
  }
});
test("本机静态预览支持资源路径，拒绝隐藏文件、越界路径和写请求，退出后关闭", async () => {
  const env = await sample();
  let url = "";
  try {
    const preview = await env.resources.preview(
      env.root,
      path.join(env.root, "web"),
      "本机试玩",
    );
    url = preview.url;
    assert.equal(new URL(url).hostname, "127.0.0.1");
    const response = await fetch(url);
    assert.equal(response.status, 200);
    assert.match(await response.text(), /真实本地产物/);
    const cookie = response.headers.get("set-cookie")!.split(";", 1)[0];
    const origin = new URL(url).origin;
    assert.equal((await fetch(origin + "/style.css")).status, 404);
    assert.equal(
      (await fetch(origin + "/style.css", { headers: { cookie } })).status,
      200,
    );
    assert.equal((await fetch(new URL(".env", url))).status, 404);
    assert.equal(
      (await fetch(new URL("%2e%2e%2foutside.txt", url))).status,
      404,
    );
    assert.equal((await fetch(url, { method: "POST" })).status, 405);
    const hostStatus = await new Promise<number | undefined>(
      (resolve, reject) => {
        get(url, { headers: { host: "unrelated.example" } }, (response) => {
          response.resume();
          resolve(response.statusCode);
        }).on("error", reject);
      },
    );
    assert.equal(hostStatus, 403);
    const again = await env.resources.preview(
      env.root,
      path.join(env.root, "web"),
      "再次打开",
    );
    assert.equal(again.url, url);
  } finally {
    await env.close();
  }
  await assert.rejects(fetch(url));
});
test("较大的文档明确标记截取，完整原文保留在项目中", async () => {
  const env = await sample();
  try {
    const content = "说明".repeat(200000);
    await writeFile(path.join(env.root, "large.md"), content);
    const resource = await env.resources.resolve(env.root, "large.md");
    assert.equal(resource.kind, "markdown");
    assert.ok("truncated" in resource && resource.truncated);
    assert.equal(
      await readFile(path.join(env.root, "large.md"), "utf8"),
      content,
    );
  } finally {
    await env.close();
  }
});

test("停止与恢复只管理本机拥有的静态服务，不改变项目文件", async () => {
  const env = await sample();
  try {
    const target = path.join(env.root, "web");
    assert.equal(env.resources.previewState(target).state, "stopped");
    const first = await env.resources.preview(env.root, target, "预览");
    assert.equal(env.resources.previewState(target).state, "running");
    await env.resources.stopPreview(target);
    assert.equal(env.resources.previewState(target).state, "stopped");
    await assert.rejects(fetch(first.url));
    await env.resources.stopPreview(target);
    const restored = await env.resources.preview(env.root, target, "预览");
    assert.equal(env.resources.previewState(target).state, "running");
    assert.equal((await fetch(restored.url)).status, 200);
    assert.match(
      await readFile(path.join(target, "index.html"), "utf8"),
      /真实本地产物/,
    );
  } finally {
    await env.close();
  }
});

test("目录、真实入口和符号链接共享成果身份，其他HTML与文件用途保持独立", async () => {
  const env = await sample();
  try {
    const directory = path.join(env.root, "web");
    const entry = path.join(directory, "index.html");
    const other = path.join(directory, "about.html");
    const linked = path.join(env.root, "linked-entry.html");
    const linkedDirectory = path.join(env.root, "linked-web");
    await writeFile(other, "<!doctype html><h1>其他页面</h1>");
    await symlink(entry, linked);
    await symlink(directory, linkedDirectory);
    const inputs = [directory, entry, linked, linkedDirectory];
    const identities = await Promise.all(
      inputs.map((target) => env.resources.previewIdentity(env.root, target)),
    );
    for (const identity of identities) {
      assert.deepEqual(identity, identities[0]);
      assert.equal(identity.path, entry);
      assert.equal(identity.root, directory);
      assert.deepEqual(
        env.resources.previewIdentityFor(env.root, identity.path),
        identity,
      );
    }
    const another = await env.resources.previewIdentity(env.root, other);
    assert.notEqual(another.resourceKey, identities[0].resourceKey);
    assert.equal(another.serviceKey, identities[0].serviceKey);
    for (const target of inputs) {
      const checked = await env.resources.inspect(env.root, {
        kind: "preview",
        title: "预览",
        path: target,
        url: null,
      });
      assert.equal(checked.path, entry);
      assert.equal(checked.title, "预览");
    }
    assert.equal(
      (
        await env.resources.inspect(env.root, {
          kind: "folder",
          title: "源码",
          path: directory,
          url: null,
        })
      ).path,
      directory,
    );
    assert.equal(
      (
        await env.resources.inspect(env.root, {
          kind: "file",
          title: "HTML源码",
          path: entry,
          url: null,
        })
      ).kind,
      "file",
    );
    identities[0].path = "/caller-mutation";
    assert.equal(
      env.resources.previewIdentityFor(env.root, directory)?.path,
      entry,
    );
    assert.equal(env.resources.previewState(directory).state, "stopped");
    assert.equal(env.resources.previewState(directory).url, "");
  } finally {
    await env.close();
  }
});

test("旧目录和入口别名投影不启动服务，启动任一别名后共享状态和生命周期", async () => {
  const env = await sample();
  try {
    const directory = path.join(env.root, "web");
    const entry = path.join(directory, "index.html");
    const fromDirectory = env.resources.previewIdentityFor(
      env.root,
      directory,
    )!;
    const fromFile = env.resources.previewIdentityFor(env.root, entry)!;
    assert.deepEqual(fromDirectory, fromFile);
    assert.deepEqual(env.resources.previewState(directory), {
      id: fromDirectory.serviceKey,
      state: "stopped",
      url: "",
    });
    const [byDirectory, byFile] = await Promise.all([
      env.resources.preview(env.root, directory, "目录预览"),
      env.resources.preview(env.root, entry, "文件预览"),
    ]);
    assert.equal(byDirectory.url, byFile.url);
    assert.equal(env.resources.previewState(directory).id, fromFile.serviceKey);
    assert.deepEqual(
      env.resources.previewState(directory),
      env.resources.previewState(entry),
    );
    await env.resources.stopPreview(entry);
    assert.equal(env.resources.previewState(directory).state, "stopped");
    await assert.rejects(fetch(byDirectory.url));
    const restarted = await env.resources.preview(env.root, entry, "重新打开");
    assert.equal(
      env.resources.previewState(directory).id,
      fromDirectory.serviceKey,
    );
    assert.equal(env.resources.previewState(directory).url, restarted.url);
    await env.resources.stopPreview(directory);
    assert.deepEqual(
      env.resources.previewState(directory),
      env.resources.previewState(entry),
    );
    assert.equal(env.resources.previewState(directory).url, restarted.url);
  } finally {
    await env.close();
  }
});

test("重开后未预先登记的旧别名也能识别已运行的共享服务", async () => {
  const env = await sample();
  try {
    const directory = path.join(env.root, "web");
    const entry = path.join(directory, "index.html");
    const resource = await env.resources.preview(env.root, entry, "恢复预览");
    assert.equal(env.resources.previewState(directory).state, "running");
    assert.equal(env.resources.previewState(directory).url, resource.url);
    await env.resources.stopPreview(directory);
    assert.equal(env.resources.previewState(entry).state, "stopped");
  } finally {
    await env.close();
  }
});

test("同根不同页面共享一个服务但保持独立入口，其他根目录不合并", async () => {
  const env = await sample();
  try {
    const directory = path.join(env.root, "web");
    const first = path.join(directory, "index.html");
    const second = path.join(directory, "about.html");
    const otherRoot = path.join(env.root, "other");
    const third = path.join(otherRoot, "index.html");
    await writeFile(second, "<!doctype html><h1>About page</h1>");
    await mkdir(otherRoot);
    await writeFile(third, "<!doctype html><h1>Other app</h1>");
    const [one, two, three] = await Promise.all([
      env.resources.preview(env.root, first, "页面"),
      env.resources.preview(env.root, second, "页面"),
      env.resources.preview(env.root, third, "页面"),
    ]);
    assert.notEqual(one.url, two.url);
    assert.equal(new URL(one.url).origin, new URL(two.url).origin);
    assert.notEqual(new URL(one.url).origin, new URL(three.url).origin);
    assert.equal(
      env.resources.previewState(first).id,
      env.resources.previewState(second).id,
    );
    assert.notEqual(
      env.resources.previewState(first).id,
      env.resources.previewState(third).id,
    );
    assert.match(await (await fetch(one.url)).text(), /真实本地产物/);
    assert.match(await (await fetch(two.url)).text(), /About page/);
    await env.resources.stopPreview(second);
    assert.equal(env.resources.previewState(first).state, "stopped");
    assert.equal(env.resources.previewState(third).state, "running");
    const restarted = await env.resources.preview(env.root, first, "恢复");
    const projected = env.resources.previewState(second);
    assert.equal(new URL(projected.url).origin, new URL(restarted.url).origin);
    assert.match(await (await fetch(projected.url)).text(), /About page/);
  } finally {
    await env.close();
  }
});

test("同步持久记录投影严格核验真实项目边界及HTML入口，不猜失效路径", async () => {
  const env = await sample();
  try {
    const outside = path.join(env.directory, "outside.html");
    await writeFile(outside, "<!doctype html>outside");
    const outsideLink = path.join(env.root, "outside.html");
    await symlink(outside, outsideLink);
    const empty = path.join(env.root, "empty");
    await mkdir(empty);
    for (const target of [
      outside,
      outsideLink,
      empty,
      "missing.html",
      "source.ts",
    ])
      assert.equal(env.resources.previewIdentityFor(env.root, target), null);
    assert.equal(
      env.resources.previewIdentityFor(env.root, "https://example.com"),
      null,
    );
    const identity = env.resources.previewIdentityFor(env.root, "web")!;
    assert.equal(identity.path, path.join(env.root, "web/index.html"));
    assert.equal(env.resources.previewState("web").state, "stopped");
    const rootAlias = path.join(env.directory, "project-alias");
    await symlink(env.root, rootAlias);
    assert.equal(env.resources.previewIdentityFor(rootAlias, "web"), null);
    await assert.rejects(
      env.resources.preview(env.root, outsideLink, "越界"),
      /超出了当前项目/,
    );
    // A cached display identity cannot authorize a later start after deletion.
    await rm(path.join(env.root, "web/index.html"));
    await assert.rejects(
      env.resources.preview(env.root, "web", "失效预览"),
      /找不到这个项目文件/,
    );
  } finally {
    await env.close();
  }
});
