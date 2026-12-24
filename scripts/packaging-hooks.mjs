import { access, readFile, readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { listPackage } from "@electron/asar";
import { writeDistributionDocuments } from "./distribution-documents.mjs";
import { writeThirdPartyNotices } from "./third-party-notices.mjs";

/** @typedef {import("app-builder-lib").AfterPackContext} PackContext */

async function removeFinderMetadata(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filename = path.join(directory, entry.name);
    if (entry.name === ".DS_Store") await rm(filename, { force: true });
    // Framework symlinks can point outside this build. Only visit real directories.
    else if (entry.isDirectory()) await removeFinderMetadata(filename);
  }
}

/** @param {PackContext} context */
async function cleanOutputMetadata(context) {
  await removeFinderMetadata(context.appOutDir);
  await rm(path.join(context.outDir, ".DS_Store"), { force: true });
}

/**
 * Custom electronDist skips the builder's default-app removal. Do it before ASAR
 * integrity is computed, so Info.plist never records the discarded example.
 * @param {PackContext} context
 */
export async function afterExtract(context) {
  const resources = ["darwin", "mas"].includes(context.electronPlatformName)
    ? path.join(
        context.appOutDir,
        context.packager.info.framework.distMacOsAppName,
        "Contents",
        "Resources",
      )
    : context.packager.getResourcesDir(context.appOutDir);
  await rm(path.join(resources, "default_app.asar"), { force: true });
  await cleanOutputMetadata(context);
}

/** Verify the final app before signing; never rewrite a completed signed bundle. */
export async function afterPack(context) {
  const resources = context.packager.getResourcesDir(context.appOutDir);
  const archive = path.join(resources, "app.asar");
  if (!(await stat(archive)).isFile())
    throw new Error("打包缺少真实 app.asar，已停止签名与分发。");
  if ((await readdir(resources)).includes("default_app.asar"))
    throw new Error(
      "Electron 默认示例仍在包内，请检查 afterExtract 清理步骤。",
    );
  await cleanOutputMetadata(context);
  const files = listPackage(archive).map((filename) =>
    filename.replaceAll("\\", "/"),
  );
  // Native runtime notices live outside the ASAR and can be lost in extraResources.
  for (const helper of ["computer-use", "awaken"])
    if (
      context.electronPlatformName === "win32" &&
      (await readdir(resources)).includes(helper)
    ) {
      const filename = path.join(resources, helper, "THIRD_PARTY_NOTICES.txt");
      if (!(await readFile(filename, "utf8")).trim())
        throw new Error("Windows " + helper + " 组件的运行库声明为空。");
    }
  if (files.includes("/dist/desktop/voice-worker.cjs")) {
    if (
      !(
        await readFile(
          path.join(resources, "voice-input", "NOTICE.txt"),
          "utf8",
        )
      ).trim()
    )
      throw new Error("语音输入资源声明为空。");
    try {
      const libraries =
        context.electronPlatformName === "win32"
          ? [
              "onnxruntime.dll",
              "onnxruntime_providers_shared.dll",
              "sherpa-onnx-c-api.dll",
            ]
          : ["libonnxruntime.dylib", "libsherpa-onnx-c-api.dylib"];
      await Promise.all(
        [
          "native/sherpa-onnx.node",
          "weights/encoder.onnx",
          "weights/decoder.onnx",
          "weights/joiner.onnx",
          "weights/tokens.txt",
          ...libraries.map((name) => "native/" + name),
        ].map((filename) =>
          access(path.join(resources, "voice-input", filename)),
        ),
      );
    } catch {
      throw new Error("安装包缺少本机语音输入资源。");
    }
  }
  if (
    files.includes("/node_modules/@anthropic-ai/claude-agent-sdk/core.mjs") &&
    !files.includes(
      "/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js",
    )
  )
    throw new Error("安装包缺少 Claude Agent SDK 需要的 MCP SDK。");
  if (
    files.some((filename) =>
      /^\/node_modules\/@anthropic-ai\/claude-agent-sdk-(?:darwin|linux|win32)[^/]*\//.test(
        filename,
      ),
    )
  )
    throw new Error(
      "安装包包含 SDK 附带的 Claude Code 程序；SelfMe 必须使用用户安装的本机工具。",
    );
  const metadata = files.filter(
    (filename) => path.posix.basename(filename) === ".DS_Store",
  );
  if (metadata.length)
    throw new Error("app.asar 包含 Finder 元数据，已停止签名与分发。");
  await writeThirdPartyNotices(
    resources,
    archive,
    files,
    context.electronPlatformName,
  );
  await writeDistributionDocuments(resources);
}
