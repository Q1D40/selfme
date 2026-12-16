import { createServer } from "vite";
import { spawn } from "node:child_process";
import electron from "electron";
import { buildDesktop } from "./build.mjs";
import { cp, mkdir } from "node:fs/promises";

await buildDesktop();
await mkdir("dist/renderer", { recursive: true });
await cp("resources/brand", "dist/renderer/brand", { recursive: true });
const server = await createServer({
  configFile: "apps/studio/vite.config.ts",
  server: { host: "127.0.0.1", port: 5173, strictPort: false },
});
await server.listen();
const address = server.httpServer.address();
if (!address || typeof address === "string")
  throw new Error("无法启动本机界面服务。");
const env = {
  ...process.env,
  SELFME_RENDERER_URL: `http://127.0.0.1:${address.port}`,
};
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(electron, ["."], { stdio: "inherit", env });
console.log(
  `SelfMe 开发界面：http://127.0.0.1:${address.port}（真实能力通过桌面应用使用）`,
);
let closing = false;
async function stop() {
  if (closing) return;
  closing = true;
  child.kill("SIGTERM");
  await server.close();
}
process.once("SIGINT", () => {
  void stop();
});
process.once("SIGTERM", () => {
  void stop();
});
child.once("exit", async (code) => {
  await server.close();
  process.exit(code ?? 0);
});
child.once("error", async (error) => {
  console.error(error);
  await server.close();
  process.exit(1);
});
