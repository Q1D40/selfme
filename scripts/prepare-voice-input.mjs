import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const run = promisify(execFile);
const root = fileURLToPath(new URL("../", import.meta.url));
const cache = path.join(root, ".cache/voice-input");
const dist = path.join(root, "dist/voice-input");
const version = "2.0.3";
const nativeDigests = {
  "darwin-arm64":
    "PuPsSgMvzKYYBG+/CwEZbbtl4kmztravlpN8KmsQy2jWGJ3WjEJ1NkPzUNgEbrq/9s5xnyd20FFlWJXOIcAHoA==",
  "darwin-x64":
    "ZFSsikOf0xrnvEl8Xj5Z8IpG0hqWGFDy3HwLFagwV1apftVgh/SVXbwQ+pIf0xFRBrAr+SaR3asvoCEc6DxOSg==",
  "win-arm64":
    "oRBCmaF705o+LD9gMexG2yUcQRT619xD+HGKpuTTYyxM3BB/4GtNkt5rXrKT9Z9ZzFt8guKeAw29Xob3K6LMlg==",
  "win-x64":
    "UDPUCNmuhWWC0oNMphHjgdRE0M8bVbUFXk9AyyJUuOtubmxhQBLz2sd2v6RWIAXSDh/7GwPbImLqAWI51ITTNQ==",
};
const model =
  "sherpa-onnx-x-asr-480ms-streaming-zipformer-transducer-zh-en-punct-int8-2026-06-05";
const modelDigest =
  "fa5f63d618e5a01526e275a358bb7772e403f84808a4769fba52cffd8160bf74";

async function matches(filename, algorithm, format, digest) {
  try {
    const hash = createHash(algorithm);
    for await (const chunk of createReadStream(filename)) hash.update(chunk);
    return hash.digest(format) === digest;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

async function download(filename, url, algorithm, format, digest) {
  const target = path.join(cache, filename);
  if (await matches(target, algorithm, format, digest)) return target;
  const pending = target + "." + randomUUID() + ".download";
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const offset =
          (
            await stat(pending).catch((error) => {
              if (error.code !== "ENOENT") throw error;
              return null;
            })
          )?.size ?? 0;
        const response = await fetch(url, {
          signal: AbortSignal.timeout(480_000),
          headers: offset ? { Range: `bytes=${offset}-` } : undefined,
        });
        if (!response.ok || !response.body)
          throw new Error(`HTTP ${response.status}`);
        const partial = response.status === 206;
        if (
          partial &&
          !response.headers.get("content-range")?.startsWith(`bytes ${offset}-`)
        )
          throw new Error("Unexpected range for this voice resource.");
        await pipeline(
          response.body,
          createWriteStream(pending, { flags: partial ? "a" : "w" }),
        );
        break;
      } catch (error) {
        if (attempt === 2)
          throw new Error(`Failed to download voice resource ${filename}`, {
            cause: error,
          });
      }
    }
    if (!(await matches(pending, algorithm, format, digest)))
      throw new Error(`Unexpected content for the voice resource ${filename}`);
    await rename(pending, target);
    return target;
  } finally {
    await rm(pending, { force: true });
  }
}

async function install(archive, output, base, files) {
  const scratch = path.join(cache, "extract-" + randomUUID());
  const pending = output + "." + randomUUID();
  try {
    await Promise.all([
      mkdir(scratch, { recursive: true }),
      mkdir(pending, { recursive: true }),
    ]);
    await run("tar", [
      "-xf",
      archive,
      "-C",
      scratch,
      ...Object.keys(files).map((name) => base + "/" + name),
    ]);
    for (const [name, destination] of Object.entries(files))
      await rename(
        path.join(scratch, base, name),
        path.join(pending, destination),
      );
    await rm(output, { recursive: true, force: true });
    await rename(pending, output);
  } finally {
    await Promise.all([
      rm(scratch, { recursive: true, force: true }),
      rm(pending, { recursive: true, force: true }),
    ]);
  }
}

async function prepareWeights() {
  const filename = model + ".tar.bz2";
  const weights = await download(
    filename,
    `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${filename}`,
    "sha256",
    "hex",
    modelDigest,
  );
  await install(weights, path.join(dist, "weights"), model, {
    "encoder.int8.onnx": "encoder.onnx",
    "decoder.onnx": "decoder.onnx",
    "joiner.int8.onnx": "joiner.onnx",
    "tokens.txt": "tokens.txt",
  });
}

async function prepareEngine(platform, arch) {
  const target = `${platform === "win32" ? "win" : platform}-${arch}`;
  const name = `sherpa-onnx-${target}`;
  const filename = `${name}-${version}.tgz`;
  const archive = await download(
    filename,
    `https://registry.npmjs.org/${name}/-/${filename}`,
    "sha512",
    "base64",
    nativeDigests[target],
  );
  await install(archive, path.join(dist, "native", platform, arch), "package", {
    "sherpa-onnx.node": "sherpa-onnx.node",
    ...(platform === "darwin"
      ? {
          "libonnxruntime.dylib": "libonnxruntime.dylib",
          "libsherpa-onnx-c-api.dylib": "libsherpa-onnx-c-api.dylib",
        }
      : {
          "onnxruntime.dll": "onnxruntime.dll",
          "onnxruntime_providers_shared.dll":
            "onnxruntime_providers_shared.dll",
          "sherpa-onnx-c-api.dll": "sherpa-onnx-c-api.dll",
        }),
  });
}

export async function prepareVoiceInput(platform = process.platform, ...archs) {
  if (platform !== "darwin" && platform !== "win32") return;
  const targets = archs.length ? archs : [process.arch];
  if (targets.some((arch) => arch !== "arm64" && arch !== "x64"))
    throw new Error("Unsupported desktop voice architecture.");
  await mkdir(cache, { recursive: true });
  await Promise.all([
    prepareWeights(),
    ...targets.map((arch) => prepareEngine(platform, arch)),
  ]);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
)
  await prepareVoiceInput(process.argv[2], ...process.argv.slice(3));
