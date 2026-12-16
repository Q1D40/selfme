import { join } from "node:path";
import { appRoot, uiSourceVersion } from "./ui-source.mjs";
import {
  verifyPackagedRenderer,
  verifySharedArtifact,
} from "./shared-ui-check.mjs";

const args = process.argv.slice(2);
if (
  args.length &&
  (args.shift() !== "--packaged" ||
    !args.length ||
    args.some((path) => !path.endsWith(".asar")))
)
  throw Error("Usage: verify:ui [--packaged <app.asar> ...]");

const uiSource = uiSourceVersion();
const directory = join(appRoot, "dist/renderer");
await verifySharedArtifact({ directory, entry: "index.html", uiSource });
for (const archive of args) {
  const count = await verifyPackagedRenderer(directory, archive);
  console.log(`Verified ${count} packaged renderer files in ${archive}`);
}
console.log(`Application UI verified: ${uiSource}`);
