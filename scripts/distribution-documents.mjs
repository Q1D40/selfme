import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const shared = ["LICENSE", "TRADEMARK.md"];
const documents = [...shared, "THIRD_PARTY.md", "PRIVACY.md"];

async function readDocument(directory, name) {
  const text = await readFile(path.join(directory, name), "utf8");
  if (!text.trim()) throw new Error(`空文件 ${name}`);
  return text;
}

// Pin the standard MIT grant and disclaimer independently of attribution and line wrapping.
function checkLicense(license, metadata) {
  const [title, owner, ...terms] = license.trim().split(/\r?\n\s*\r?\n/);
  const hash = createHash("sha256")
    .update(terms.join(" ").replace(/\s+/g, " "))
    .digest("hex");
  if (
    title !== "MIT License" ||
    metadata.license !== "MIT" ||
    !owner ||
    owner !== metadata.build.copyright ||
    hash !== "fe2a9817987f862eaced948f0468c7f51d2fedfc48c5c505b246a49a3870e9a5"
  )
    throw new Error(
      "请核对 LICENSE 的 MIT 原文、署名和 package.json 的发行信息。",
    );
}

export async function sourceDocuments(directory = root) {
  const result = {};
  for (const name of documents)
    result[name] = await readDocument(directory, name);
  const metadata = JSON.parse(await readDocument(directory, "package.json"));
  checkLicense(result.LICENSE, metadata);
  return result;
}

export async function writeDistributionDocuments(resources) {
  const sources = await sourceDocuments();
  for (const [name, text] of Object.entries(sources)) {
    await writeFile(path.join(resources, name), text, { flag: "wx" });
  }
}

export async function verifyDistribution({ site, resources = [] } = {}) {
  const sources = await sourceDocuments();
  if (site) {
    for (const name of shared) {
      const website = await readDocument(site, name);
      if (
        website.replaceAll("\r\n", "\n") !==
        sources[name].replaceAll("\r\n", "\n")
      )
        throw new Error(`官网与应用的 ${name} 不一致。`);
    }
  }
  for (const directory of resources) {
    for (const name of documents) {
      if ((await readDocument(directory, name)) !== sources[name])
        throw new Error(`随包文件与源码不一致 ${path.join(directory, name)}`);
    }
    await readDocument(directory, "THIRD_PARTY_NOTICES.txt");
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const { values } = parseArgs({
    options: {
      site: { type: "string" },
      resources: { type: "string", multiple: true },
    },
  });
  await verifyDistribution(values);
  console.log(
    `发行声明校验通过（应用源码${values.site ? "、官网" : ""}、${values.resources?.length ?? 0} 个应用包）。`,
  );
}
