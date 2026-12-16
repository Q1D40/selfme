import { translateAppText } from "../../contracts/src/localization.ts";
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  constants,
  existsSync,
  fstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { parseDocument } from "yaml";
import {
  capabilityMethodContentSchema,
  type CapabilityEditorDocument,
  type CapabilityEditorMode,
  type CapabilityMethodContent,
  type CapabilityMethodKind,
} from "../../contracts/src/capability-editor.ts";
import {
  creationCopySlug,
  availableCreationCopyName,
  pluginManifest,
  portableCreationPath,
  type CreationSkillFile,
  type PluginManifestMember,
  type CreationFileInput,
} from "../../contracts/src/creation-drafts.ts";
import {
  capabilitySkillFile,
  splitSkillFile,
} from "../../contracts/src/skill-file.ts";
import type { CapabilityEntry } from "../../contracts/src/capabilities.ts";
import type { CapabilityService } from "./capabilities.ts";
import { rewriteSkillLinks } from "../../contracts/src/skill-package-links.ts";
import {
  linkedPlugin,
  type PluginLayout,
} from "../../contracts/src/plugin-skills.ts";

type Skill = Extract<CapabilityMethodContent, { kind: "skill" }>;
type PackageFile = { bytes: Buffer; executable?: boolean };
type FileSet = Map<string, PackageFile>;
type ReadSource = (path: string) => Promise<PackageFile>;
type Access = (file: string, kind: "file" | "folder") => Promise<string>;
type Source = { kind: "entry"; id: string } | { kind: "folder"; path: string };
type MethodSource = {
  root: string;
  method: string;
  declared: string[];
  scanDirectory?: boolean;
  resolve?: (resource: string) => string;
};
type Editor = {
  kind: CapabilityMethodKind;
  files: FileSet;
  headers: Map<string, string>;
  memberKeys: Map<string, string>;
  memberOrigins: Map<string, string>;
  authoredMembers: Set<string>;
  memberAssets: Map<string, string[]>;
  originalSkills: Map<string, { definition: Skill; bytes: Buffer }>;
  skillRefs: string[];
  editing?: { id: string; location: string };
  publisher?: string;
};

export type AuthoredPackageFile = {
  path: string;
  base64: string;
  executable?: true;
};
export type DraftPackage = {
  files: AuthoredPackageFile[];
  members: PluginManifestMember[];
  publisher?: string;
  skillExternalFiles?: CapabilityEditorDocument["skillExternalFiles"];
};

const newEditor = (kind: CapabilityMethodKind): Editor => ({
  kind,
  files: new Map(),
  headers: new Map(),
  memberKeys: new Map(),
  memberOrigins: new Map(),
  authoredMembers: new Set(),
  memberAssets: new Map(),
  originalSkills: new Map(),
  skillRefs: [],
});

function serializePackage(
  files: FileSet,
  members: PluginManifestMember[],
  publisher?: string,
): DraftPackage {
  return {
    files: Array.from(files, ([path, { bytes, executable }]) => ({
      path,
      base64: bytes.toString("base64"),
      ...(executable && { executable: true }),
    })),
    members,
    publisher,
  };
}

const skillFile = "SKILL.md";
const manifestFile = "selfme-plugin.json";
const retained = "package:";
const byteLimit = 32 * 1024 * 1024;
const fileLimit = 128;
const storageName = (name: string) =>
  name.trim().normalize("NFKC").toLowerCase();
const portable = (value: string) => {
  if (!value || value.length > 240 || !portableCreationPath(value))
    throw Error("包内文件路径无效，请使用可跨平台保存的相对路径。");
  return value;
};
const relative = (root: string, file: string) =>
  path.relative(root, file).split(path.sep).join("/");
const inside = (root: string, file: string) =>
  root === file || file.startsWith(root + path.sep);

function readPackageFile(file: string): PackageFile {
  const descriptor = openSync(file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const info = fstatSync(descriptor);
    if (!info.isFile() || info.size > 16 * 1024 * 1024)
      throw Error("这份文件不可读取或超过 16 MB。");
    return {
      bytes: readFileSync(descriptor),
      executable: Boolean(info.mode & 0o100),
    };
  } finally {
    closeSync(descriptor);
  }
}

function text(bytes: Buffer) {
  try {
    if (bytes.length > 128 * 1024) return undefined;
    const value = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return value.includes("\0") ? undefined : value;
  } catch {
    return undefined;
  }
}

export function previewReferencedSkill(
  capabilities: CapabilityService,
  id: string,
  request?: CreationSkillFile,
) {
  capabilities.pluginSkillReferences([id]);
  const { method, declared } = capabilities.methodPackage(id, true);
  const directory = path.dirname(method);
  const files = new Map([
    [skillFile, method],
    ...declared.map((file): [string, string] => [
      relative(directory, file),
      file,
    ]),
  ]);
  const sources = Array.from(files, ([name, file]) => {
    const { mtimeMs, ctimeMs, size } = statSync(file);
    return [name, file, mtimeMs, ctimeMs, size];
  });
  const digest = createHash("sha256")
    .update(JSON.stringify(sources))
    .digest("hex");
  if (!request) return { creationSkill: { digest, files: [...files.keys()] } };
  if (request.digest !== digest)
    throw Error("技能文件已更新，请重新展开技能查看。");
  const file = files.get(request.path);
  if (!file) throw Error("技能中没有这份资源。");
  const { bytes } = readPackageFile(file);
  return { creationFile: { text: text(bytes), bytes: bytes.length } };
}

function setFile(files: FileSet, name: string, file: PackageFile) {
  portable(name);
  const key = storageName(name);
  for (const existing of files.keys()) {
    const stored = storageName(existing);
    if (
      stored === key ||
      key.startsWith(stored + "/") ||
      stored.startsWith(key + "/")
    )
      throw Error(`包内文件路径重复或冲突（${name}）。`);
  }
  if (
    files.size >= fileLimit ||
    [...files.values()].reduce(
      (total, value) => total + value.bytes.length,
      file.bytes.length,
    ) > byteLimit
  )
    throw Error("包内文件过多或总大小超过 32 MB，请精简后重试。");
  files.set(name, file);
}

function skillHeading(bytes: Buffer) {
  const source = splitSkillFile(text(bytes) ?? "");
  if (!source.header) throw Error("SKILL.md 缺少名称与用途描述。");
  const header = parseDocument(source.header);
  const name: unknown = header.get("name");
  const description: unknown = header.get("description");
  if (
    header.errors.length ||
    typeof name !== "string" ||
    typeof description !== "string" ||
    !name.trim() ||
    !description.trim()
  )
    throw Error("SKILL.md 缺少有效的名称与用途描述。");
  const display: unknown = header.getIn(["metadata", "selfme-display-name"]);
  return {
    name,
    display: typeof display === "string" ? display : name,
    description,
    header: source.header,
    instructions: source.body.trim(),
  };
}

function identifier(value: string, fallback = "skill") {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value.length <= 64
    ? value
    : `${fallback}-${randomUUID().slice(0, 8)}`;
}

const blank = (kind: CapabilityMethodKind): CapabilityMethodContent => {
  const shared = {
    name: "",
    summary: "",
    slug: identifier("", kind),
    files: [],
  };
  return kind === "skill"
    ? { kind, ...shared, instructions: "" }
    : {
        kind,
        ...shared,
        version: "1.0.0",
        skillIds: [],
        toolIds: [],
        bundledSkills: [],
      };
};

function children(directory: string, visit: (file: string) => void) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    if (entry.name.startsWith(".") || entry.name === "node_modules") continue;
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) children(file, visit);
    else if (entry.isFile() || entry.isSymbolicLink()) visit(file);
  }
}

function captureMethod(source: MethodSource) {
  const root = realpathSync(source.root);
  const method = realpathSync(source.method);
  const home = realpathSync(path.dirname(source.method));
  const files: FileSet = new Map();
  const included = new Map<string, string>();
  let total = 0;
  function capture(input: string) {
    const file = realpathSync(input);
    if (!inside(root, file)) throw Error("配套文件不在已选技能目录内。");
    const present = included.get(file);
    if (present) return present;
    const destination =
      file === method
        ? skillFile
        : inside(home, file)
          ? relative(home, file)
          : "resources/" + relative(root, file);
    const sourceFile = readPackageFile(file);
    const { bytes } = sourceFile;
    total += bytes.length;
    if (included.size >= fileLimit || total > byteLimit)
      throw Error("包内文件过多或总大小超过 32 MB，请精简后重试。");
    included.set(file, destination);
    const body =
      file === method || /\.md$/i.test(file) ? text(bytes) : undefined;
    const next =
      body === undefined
        ? bytes
        : Buffer.from(
            rewriteSkillLinks(body, (link) => {
              let target = path.resolve(path.dirname(file), link);
              try {
                if (!inside(root, target)) throw Error();
                target = realpathSync(target);
                if (!inside(root, target) || !statSync(target).isFile())
                  return link;
              } catch {
                if (file !== method || !source.resolve) return link;
                try {
                  target = source.resolve(link);
                } catch {
                  return link;
                }
              }
              const copied = capture(target);
              return path.posix.relative(
                path.posix.dirname(destination),
                copied,
              );
            }),
          );
    setFile(files, destination, { ...sourceFile, bytes: next });
    return destination;
  }
  capture(method);
  if (source.scanDirectory !== false)
    children(home, (file) => {
      if (
        path.basename(file) !== manifestFile &&
        path.basename(file) !== ".DS_Store"
      )
        capture(file);
    });
  // Keep the declared list's order ahead of files discovered while following links.
  const declaredFiles: FileSet = new Map();
  for (const file of source.declared) {
    const name = capture(file);
    if (name !== skillFile) declaredFiles.set(name, files.get(name)!);
  }
  const main = files.get(skillFile)!;
  const fields = skillHeading(main.bytes);
  files.delete(skillFile);
  return { fields, main, files: new Map([...declaredFiles, ...files]) };
}

function writtenFiles(files: FileSet, prefix: string, values: FileSet) {
  return [...files].map(([file, value]) => {
    const key = prefix ? prefix + "/" + file : file;
    setFile(values, key, value);
    return { path: file, fromFile: retained + key };
  });
}

function skillDefinition(
  fields: ReturnType<typeof skillHeading>,
  files: CreationFileInput[],
): Skill {
  return {
    kind: "skill",
    name: fields.display,
    summary: fields.description.replace(/\s+/g, " ").slice(0, 1000),
    slug: identifier(fields.name),
    instructions: fields.instructions,
    files,
  };
}

function capturedSkill(
  source: MethodSource,
  directory: string,
  files: FileSet,
) {
  const { fields, main, files: expanded } = captureMethod(source);
  const content = skillDefinition(
    fields,
    writtenFiles(expanded, directory, files),
  );
  return { content, header: fields.header, main };
}

function skillFolder(root: string): MethodSource {
  const method = path.join(root, skillFile);
  if (!existsSync(method)) throw Error("文件夹中没有找到 SKILL.md。");
  return { root, declared: [], method };
}

export function previewCapabilitySkillFolder(root: string) {
  const files: FileSet = new Map();
  const { content, header } = capturedSkill(skillFolder(root), "", files);
  return {
    content,
    header,
    files: Array.from(files, ([path, { bytes }]) => ({
      path,
      text: text(bytes),
      bytes: bytes.length,
    })),
  };
}

function validateLinks(files: FileSet, base: string) {
  const read = files.get(base)?.bytes;
  if (!read) return;
  rewriteSkillLinks(text(read) ?? "", (name) => {
    const resolved = path.posix.normalize(
      path.posix.join(path.posix.dirname(base), name),
    );
    if (
      !files.has(resolved) &&
      ![...files.keys()].some((file) =>
        file.startsWith(resolved.replace(/\/$/, "") + "/"),
      )
    )
      throw Error(`技能缺少包内资源（${name}）。`);
    return name;
  });
}

// Only read files the editor has already collected. A Markdown link can never
// grant access to a file on the host. Give shared resources a local path so
// removing the plugin cannot break the independent method.
function independentFiles(source: FileSet, folder: string) {
  const files: FileSet = new Map();
  const copied = new Set<string>();
  const prefix = folder + "/";
  function copy(key: string): string {
    const destination = key.startsWith(prefix)
      ? key.slice(prefix.length)
      : "resources/" + key;
    const file = source.get(key);
    if (!file || key === manifestFile)
      throw Error(`技能缺少包内资源（${key}）。`);
    if (copied.has(key)) return destination;
    copied.add(key);
    const body = /\.md$/i.test(key) ? text(file.bytes) : undefined;
    const rewritten =
      body === undefined
        ? undefined
        : rewriteSkillLinks(body, (link) => {
            const target = path.posix.join(path.posix.dirname(key), link);
            if (target.startsWith("../") || !source.has(target)) return link;
            return path.posix.relative(
              path.posix.dirname(destination),
              copy(target),
            );
          });
    setFile(
      files,
      destination,
      rewritten !== undefined && rewritten !== body
        ? { ...file, bytes: Buffer.from(rewritten) }
        : file,
    );
    return destination;
  }
  copy(prefix + skillFile);
  for (const key of source.keys()) if (key.startsWith(prefix)) copy(key);
  validateLinks(files, skillFile);
  return files;
}

function preparePlugin(
  files: FileSet,
  seed: string,
  legacy?: ReadonlyMap<string, string>,
) {
  const raw = files.get(manifestFile);
  if (!raw) throw Error("请在插件中查看清单。");
  const plan = linkedPlugin(
    JSON.parse(raw.bytes.toString("utf8")) as PluginLayout,
    seed,
    legacy,
  );
  const skills = [...plan.created].map(([folder, id]) => {
    const bundle = independentFiles(files, folder);
    const fields = skillHeading(bundle.get(skillFile)!.bytes);
    return {
      id,
      bundle,
      name: fields.display,
      slug: identifier(fields.name),
      summary: fields.description.replace(/\s+/g, " "),
    };
  });
  const plugin = new Map(files);
  if (skills.length) {
    for (const folder of plan.created.keys()) {
      for (const file of plugin.keys())
        if (
          file.startsWith(folder + "/") &&
          !plan.manifest.resources?.includes(file)
        )
          plugin.delete(file);
    }
    plugin.set(manifestFile, {
      bytes: Buffer.from(JSON.stringify(plan.manifest, null, 2) + "\n"),
    });
  }
  return { plugin, skills };
}

function packageFileSet(files: AuthoredPackageFile[]) {
  const result: FileSet = new Map();
  for (const file of files)
    setFile(result, file.path, {
      bytes: Buffer.from(file.base64, "base64"),
      executable: file.executable,
    });
  return result;
}

export function previewPluginFiles(files: AuthoredPackageFile[], seed: string) {
  const { plugin } = preparePlugin(packageFileSet(files), seed);
  return {
    path: manifestFile,
    base64: plugin.get(manifestFile)!.bytes.toString("base64"),
  };
}

function writeDirectory(parent: string, slug: string, files: FileSet) {
  const directory = path.join(parent, portable(slug));
  for (const [name, { bytes, executable }] of files) {
    const destination = path.join(directory, portable(name));
    mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 });
    writeFileSync(destination, bytes, {
      mode: executable ? 0o700 : 0o600,
      flag: "wx",
    });
  }
  return directory;
}

function packageInputs(
  content: CapabilityMethodContent,
): CapabilityMethodContent {
  const references = (files: CreationFileInput[], directory = "") =>
    files.map(({ path }) => ({
      path,
      fromFile: retained + (directory ? directory + "/" : "") + path,
    }));
  if (content.kind === "skill")
    return { ...content, files: references(content.files) };
  return {
    ...content,
    files: references(content.files),
    bundledSkills: content.bundledSkills.map(({ directory, definition }) => ({
      directory,
      definition: {
        ...definition,
        files: references(definition.files, directory),
      },
    })),
  };
}

export class CapabilityEditor {
  private readonly openEditors = new Map<string, Editor>();
  private readonly capabilities: CapabilityService;
  private readonly dataDirectory: string | null;
  constructor(capabilities: CapabilityService, dataDirectory: string | null) {
    this.capabilities = capabilities;
    this.dataDirectory = dataDirectory;
    this.upgradeManagedSkills();
  }

  private upgradeManagedSkills() {
    if (!this.dataDirectory) return;
    const root = path.join(this.dataDirectory, "capability-packages");
    if (!existsSync(root)) return;
    for (const entry of this.capabilities.managedPlugins()) {
      try {
        const location = entry.source!.location;
        const folder = relative(realpathSync(root), realpathSync(location));
        if (!/^(?:authored|created)-[^/]+\/[^/]+$/.test(folder)) continue;
        const pack = this.capabilities.editorPlugin(entry.id);
        const ids = new Map(
          pack.skills.flatMap((skill) =>
            skill.authored
              ? [
                  [
                    relative(pack.directory, path.dirname(skill.path)),
                    skill.id,
                  ] as const,
                ]
              : [],
          ),
        );
        if (!ids.size) continue;
        const editor = newEditor("plugin");
        const { content } = this.loadPlugin(editor, entry, "edit");
        this.publish(
          content,
          editor.files,
          entry.id,
          { id: entry.id, location },
          undefined,
          undefined,
          { entry, ids },
        );
      } catch {
        // Do not discard an older registration when a package is missing, too
        // large, or has an invalid asset. The next launch can retry it safely.
        console.warn(
          "SelfMe could not separate a plugin's skills. Original package retained.",
          entry.id,
        );
      }
    }
  }

  async open(
    kind: CapabilityMethodKind,
    mode: CapabilityEditorMode,
    source: Source | undefined,
    access: Access,
  ): Promise<CapabilityEditorDocument> {
    const editor = newEditor(kind);
    let skillExternalFiles: CapabilityEditorDocument["skillExternalFiles"];
    const entry =
      source?.kind === "entry" ? this.capabilities.get(source.id) : undefined;
    if ((mode === "new" && entry) || (mode !== "new" && !entry))
      throw Error("请选择要编辑或复制的目录条目。");
    if (entry && entry.section !== (kind === "skill" ? "skills" : "plugins"))
      throw Error("请选择同类型的目录条目。");
    if (mode === "edit" && entry) {
      if (!this.capabilities.editablePackage(entry))
        throw Error("请创建副本后再编辑。");
      editor.editing = { id: entry.id, location: entry.source!.location };
    }
    let content = blank(kind);
    if (kind === "skill" && source) {
      const method =
        source.kind === "folder"
          ? skillFolder(await access(source.path, "folder"))
          : this.capabilities.methodPackage(source.id, true);
      content = this.captureSkill(editor, method, "");
      if (entry)
        content.name =
          !entry.source && !entry.id.includes(":")
            ? translateAppText(entry.name, this.capabilities.locale)
            : entry.name;
    } else if (kind === "plugin" && source?.kind === "entry" && entry) {
      ({ content, skillExternalFiles } = this.loadPlugin(editor, entry, mode));
    } else if (source) {
      throw Error("请选择包含 SKILL.md 的技能文件夹。");
    }
    const id = randomUUID();
    if (mode === "copy")
      content = { ...content, slug: creationCopySlug(content.slug, id) };
    if (this.openEditors.size >= 4)
      this.openEditors.delete(this.openEditors.keys().next().value!);
    this.openEditors.set(id, editor);
    return {
      id,
      content,
      skillHeaders: Object.fromEntries(editor.headers),
      skillOrigins: Object.fromEntries(editor.memberOrigins),
      skillAssets: Object.fromEntries(editor.memberAssets),
      skillExternalFiles,
      previewFiles: Array.from(editor.files, ([path, { bytes }]) => ({
        path,
        bytes: bytes.length,
      })),
    };
  }

  private loadPlugin(
    editor: Editor,
    entry: CapabilityEntry,
    mode: CapabilityEditorMode,
  ) {
    const skillExternalFiles: NonNullable<
      CapabilityEditorDocument["skillExternalFiles"]
    > = {};
    const pack = this.capabilities.editorPlugin(entry.id);
    editor.publisher = pack.manifest.publisher;
    // Built-in methods already exist in the catalogue. Copying the plugin
    // keeps those references, just like copying a custom plugin.
    const referenceBuiltin = !entry.source && mode === "copy";
    editor.skillRefs =
      (referenceBuiltin ? entry.components : pack.manifest.skillRefs) ?? [];
    const packageResources = new Map(
      pack.resources.map(({ path: file }) => [
        file,
        relative(
          inside(pack.directory, file) ? pack.directory : pack.base,
          file,
        ),
      ]),
    );
    const bundledSkills = (referenceBuiltin ? [] : pack.skills).map(
      ({ id, path: method, originId, assets, authored }) => {
        const subdirectory = path.dirname(method);
        const canKeep =
          inside(pack.directory, subdirectory) &&
          subdirectory !== pack.directory;
        const directory = canKeep
          ? relative(pack.directory, subdirectory)
          : "skills/" + identifier(path.basename(subdirectory));
        editor.memberKeys.set(directory, id.slice(id.indexOf(":") + 1));
        if (originId) editor.memberOrigins.set(directory, originId);
        if (mode === "edit" && authored) editor.authoredMembers.add(directory);
        if (!canKeep) {
          const source = entry.source
            ? this.capabilities.methodPackage(id, true)
            : { root: pack.base, method, declared: [] };
          const definition = this.captureSkill(editor, source, directory);
          return { directory, definition };
        }
        const { bytes } = readPackageFile(method);
        const fields = skillHeading(bytes);
        const declared = this.capabilities.methodPackage(id, true).declared;
        skillExternalFiles[directory] = declared.flatMap((file) => {
          const packagePath = packageResources.get(file);
          return packagePath
            ? [{ path: relative(subdirectory, file), packagePath }]
            : [];
        });
        const local = new Map(
          declared
            .filter(
              (file) =>
                inside(subdirectory, file) &&
                file !== method &&
                !packageResources.has(file),
            )
            .map((file) => [
              relative(subdirectory, file),
              readPackageFile(file),
            ]),
        );
        const definition = skillDefinition(
          { ...fields, display: this.capabilities.get(id).name },
          writtenFiles(local, directory, editor.files),
        );
        editor.headers.set(directory, fields.header);
        setFile(editor.files, directory + "/" + skillFile, { bytes });
        editor.originalSkills.set(directory, {
          definition: structuredClone(definition),
          bytes,
        });
        if (assets.length) editor.memberAssets.set(directory, assets);
        return { directory, definition };
      },
    );
    const resources: FileSet = new Map();
    for (const resource of pack.resources) {
      const location = packageResources.get(resource.path)!;
      const file = resource.readPath;
      if (editor.files.has(location)) continue;
      if (
        pack.skills.some((skill) => skill.assets.includes(resource.relative))
      ) {
        setFile(editor.files, location, readPackageFile(file));
      } else {
        setFile(resources, location, readPackageFile(file));
      }
    }
    const files = writtenFiles(resources, "", editor.files);
    setFile(editor.files, manifestFile, readPackageFile(pack.file));
    const content: CapabilityMethodContent = {
      kind: "plugin",
      name: referenceBuiltin
        ? translateAppText(entry.name, this.capabilities.locale)
        : entry.name,
      summary: referenceBuiltin
        ? translateAppText(
            entry.summary || entry.name,
            this.capabilities.locale,
          )
        : entry.summary || entry.name,
      slug: identifier(pack.manifest.id ?? "", "plugin"),
      version: pack.manifest.version ?? "1.0.0",
      bundledSkills,
      skillIds: editor.skillRefs,
      toolIds: pack.manifest.tools ?? [],
      files,
    };
    return { content, skillExternalFiles };
  }

  captureDraft(kind: CapabilityMethodKind, id: string) {
    const entry = this.capabilities.get(id);
    if (
      entry.section !== (kind === "skill" ? "skills" : "plugins") ||
      !this.capabilities.editablePackage(entry)
    )
      throw Error("这项内容已无法编辑，请重新打开目录。");
    const editor = newEditor(kind);
    let content: CapabilityMethodContent;
    let external: DraftPackage["skillExternalFiles"];
    if (kind === "plugin") {
      const captured = this.loadPlugin(editor, entry, "edit");
      content = captured.content;
      external = captured.skillExternalFiles;
    } else {
      content = this.captureSkill(
        editor,
        this.capabilities.methodPackage(id, true),
        "",
      );
      content.name = entry.name;
    }
    const members =
      content.kind === "plugin"
        ? content.bundledSkills.map(({ directory }) => ({
            directory,
            key: editor.memberKeys.get(directory),
            originId: editor.memberOrigins.get(directory),
            assets: editor.memberAssets.get(directory),
            authored: editor.authoredMembers.has(directory),
          }))
        : [];
    const method = serializePackage(editor.files, members, editor.publisher);
    method.skillExternalFiles = external;
    const sourceVersion = createHash("sha256")
      .update(JSON.stringify([entry.source, content, method]))
      .digest("hex");
    return { content, method, sourceVersion };
  }

  async reviseDraft(
    previous: CapabilityMethodContent,
    basis: DraftPackage,
    input: CapabilityMethodContent,
    readSource: ReadSource,
    target?: { id: string; mode: "update" | "copy" },
    copying = false,
  ) {
    const editor = newEditor(previous.kind);
    for (const file of basis.files)
      editor.files.set(file.path, {
        bytes: Buffer.from(file.base64, "base64"),
        executable: file.executable,
      });
    const rememberSkill = (directory: string, definition: Skill) => {
      const file = editor.files.get(
        directory ? `${directory}/${skillFile}` : skillFile,
      );
      if (!file) throw Error("草稿中没有可读取的技能原文。");
      editor.headers.set(directory, skillHeading(file.bytes).header);
      editor.originalSkills.set(directory, { definition, bytes: file.bytes });
    };
    editor.publisher = basis.publisher;
    if (previous.kind === "skill") rememberSkill("", previous);
    else {
      editor.skillRefs = previous.skillIds;
      if (target?.mode === "update")
        editor.editing = { id: target.id, location: "" };
      for (const {
        directory,
        key,
        originId,
        assets,
        authored,
      } of basis.members) {
        if (key) editor.memberKeys.set(directory, key);
        if (originId) editor.memberOrigins.set(directory, originId);
        if (assets?.length) editor.memberAssets.set(directory, assets);
        if (authored && !copying) editor.authoredMembers.add(directory);
      }
      for (const { directory, definition } of previous.bundledSkills)
        rememberSkill(directory, definition);
    }
    const {
      target: files,
      content,
      members,
    } = await this.build(editor, input, readSource);
    const method = serializePackage(
      files,
      members.map(({ name, ...member }) => member),
      editor.publisher,
    );
    if (basis.skillExternalFiles)
      method.skillExternalFiles = Object.fromEntries(
        members.map(({ directory }) => [
          directory,
          (basis.skillExternalFiles?.[directory] ?? []).filter(
            ({ packagePath }) => files.has(packagePath),
          ),
        ]),
      );
    return { content: packageInputs(content), method };
  }

  private captureSkill(
    editor: Editor,
    source: MethodSource,
    directory: string,
  ): Skill {
    const { content, header, main } = capturedSkill(
      source,
      directory,
      editor.files,
    );
    editor.headers.set(directory, header);
    setFile(
      editor.files,
      directory ? directory + "/" + skillFile : skillFile,
      main,
    );
    editor.originalSkills.set(directory, {
      definition: structuredClone(content),
      bytes: main.bytes,
    });
    return content;
  }

  close(id: string) {
    this.openEditors.delete(id);
  }

  private editor(id: string) {
    const editor = this.openEditors.get(id);
    if (!editor) throw Error("编辑已结束，请重新打开。");
    return editor;
  }

  async file(id: string, name: string, access: Access, selectedFile?: string) {
    const editor = this.editor(id);
    const file = selectedFile
      ? readPackageFile(await access(selectedFile, "file"))
      : editor.files.get(name);
    if (!file) throw Error("这份文件已无法打开。");
    return { text: text(file.bytes), bytes: file.bytes.length };
  }

  skill(id: string, skillId: string, file?: CreationSkillFile) {
    const editor = this.editor(id);
    if (editor.kind !== "plugin") throw Error("请在插件中查看引用的技能。");
    return previewReferencedSkill(this.capabilities, skillId, file);
  }

  async preview(id: string, content: CapabilityMethodContent, access: Access) {
    const { target } = await this.build(this.editor(id), content, (file) =>
      access(file, "file").then(readPackageFile),
    );
    const bytes = preparePlugin(target, id).plugin.get(manifestFile)!.bytes;
    return { text: bytes.toString("utf8"), bytes: bytes.length };
  }

  private async build(
    editor: Editor,
    value: CapabilityMethodContent,
    readSource: ReadSource,
  ) {
    const content = capabilityMethodContentSchema.parse(value);
    if (content.kind !== editor.kind)
      throw Error("创建类型已变化，请重新打开。");
    const target: FileSet = new Map();
    const read = async (file: CreationFileInput): Promise<PackageFile> => {
      const source = file.fromFile;
      if (!source) return { bytes: Buffer.from(file.text!) };
      if (source === retained + manifestFile)
        throw Error("这份文件已无法打开，请重新选择。");
      const original = source.startsWith(retained)
        ? editor.files.get(source.slice(retained.length))
        : await readSource(source).catch((cause) => {
            if (file.text === undefined) throw cause;
            return undefined;
          });
      if (file.text !== undefined)
        return {
          bytes: Buffer.from(file.text),
          executable: original?.executable,
        };
      if (!original) throw Error("这份文件已无法打开，请重新选择。");
      return original;
    };
    async function append(files: CreationFileInput[], directory = "") {
      for (const file of files)
        setFile(
          target,
          directory ? directory + "/" + file.path : file.path,
          await read(file),
        );
    }
    async function addSkill(skill: Skill, directory = "", header?: string) {
      const definition = directory ? directory + "/" + skillFile : skillFile;
      const original = editor.originalSkills.get(directory);
      const unchanged =
        original &&
        original.definition.name === skill.name &&
        original.definition.summary === skill.summary &&
        original.definition.slug === skill.slug &&
        original.definition.instructions === skill.instructions;
      setFile(target, definition, {
        bytes: unchanged
          ? original.bytes
          : Buffer.from(capabilitySkillFile(skill, header, directory)),
      });
      await append(skill.files, directory);
    }

    const members: (PluginManifestMember & { name: string })[] = [];
    if (content.kind === "skill") {
      await addSkill(content, "", editor.headers.get(""));
      validateLinks(target, skillFile);
    } else {
      const memberKey = (folder: string) =>
        editor.memberKeys.get(folder) ??
        createHash("sha256").update(folder).digest("hex").slice(0, 24);
      await append(content.files);
      for (const member of content.bundledSkills) {
        const folder = portable(member.directory);
        await addSkill(member.definition, folder, editor.headers.get(folder));
        const assets = editor.memberAssets.get(folder) ?? [];
        for (const file of assets) {
          const asset = editor.files.get(file);
          if (asset && !target.has(file)) setFile(target, file, asset);
        }
        members.push({
          directory: folder,
          name: member.definition.name,
          key: memberKey(folder),
          originId: editor.memberOrigins.get(folder),
          authored:
            !editor.memberKeys.has(folder) ||
            editor.authoredMembers.has(folder),
          assets,
        });
      }
      const references = this.capabilities.pluginSkillReferences(
        content.skillIds,
        editor.skillRefs,
        editor.editing?.id,
      );
      if (
        !editor.editing ||
        content.skillIds.some((id) => !editor.skillRefs.includes(id)) ||
        content.bundledSkills.some(
          ({ directory, definition }) =>
            editor.originalSkills.get(directory)?.definition.name !==
            definition.name,
        )
      )
        this.capabilities.assertDistinctPluginSkills([
          ...members,
          ...references,
        ]);
      if (
        !members.length &&
        !references.length &&
        !content.toolIds.length &&
        !content.files.length
      )
        throw Error("请为插件选择技能、工具或配套资源。");
      for (const tool of content.toolIds)
        if (
          !["browser-tools", "desktop-tools"].includes(tool) &&
          !["connectors", "mcp", "enhancements"].includes(
            this.capabilities.get(tool).section,
          )
        )
          throw Error("请从已接入的工具中选择。");
      const manifest = pluginManifest(
        content,
        members,
        content.files.map(({ path }) => path),
        editor.publisher,
      );
      setFile(target, manifestFile, {
        bytes: Buffer.from(JSON.stringify(manifest, null, 2) + "\n"),
      });
      for (const member of members)
        validateLinks(target, member.directory + "/" + skillFile);
    }
    return { target, content, members };
  }

  async save(id: string, value: CapabilityMethodContent, access: Access) {
    const editor = this.editor(id);
    const { target, content } = await this.build(editor, value, (file) =>
      access(file, "file").then(readPackageFile),
    );
    if (this.editor(id) !== editor) throw Error("编辑已结束，请重新打开。");
    const entryId = this.publish(content, target, id, editor.editing);
    this.close(id);
    return entryId;
  }

  publishDraft(
    content: CapabilityMethodContent,
    files: AuthoredPackageFile[],
    seed: string,
    editingId: string | undefined,
    record: (id: string) => void,
    created?: string[],
  ) {
    const editing = editingId
      ? {
          id: editingId,
          location: this.capabilities.get(editingId).source!.location,
        }
      : undefined;
    return this.publish(
      content,
      packageFileSet(files),
      seed,
      editing,
      record,
      created,
    );
  }

  private publish(
    content: CapabilityMethodContent,
    target: FileSet,
    seed: string,
    editing?: Editor["editing"],
    record?: (id: string) => void,
    created?: string[],
    migration?: { entry: CapabilityEntry; ids: Map<string, string> },
  ) {
    const section = content.kind === "skill" ? "skills" : "plugins";
    if (!migration)
      this.capabilities.assertNameAvailable(section, content.name, editing?.id);
    if (!this.dataDirectory) throw Error("本机能力目录暂不可用。");
    const root = path.join(this.dataDirectory, "capability-packages");
    const plan =
      content.kind === "plugin"
        ? preparePlugin(target, seed, migration?.ids)
        : undefined;
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const folders: string[] = [];
    const write = (slug: string, files: FileSet) => {
      const parent = mkdtempSync(
        path.join(root, record ? "created-" : "authored-"),
      );
      folders.push(parent);
      return writeDirectory(parent, slug, files);
    };
    try {
      const entryId = this.capabilities.createTogether(() => {
        if (migration)
          this.capabilities.rememberPluginBeforeMigration(migration.entry, [
            ...migration.ids.values(),
          ]);
        for (const skill of plan?.skills ?? []) {
          const taken = (name: string) =>
            this.capabilities.hasMethodName("skills", name);
          if (!migration && taken(skill.name))
            throw Error("已有同名技能，请改名或直接选择已有技能。");
          const name = taken(skill.name)
            ? availableCreationCopyName("skill", skill.name, taken)
            : skill.name;
          const location = write(skill.slug, skill.bundle);
          this.capabilities.add(
            {
              section: "skills",
              name,
              summary: skill.summary,
              source: { kind: "directory", location },
            },
            this.capabilities.revision,
            undefined,
            {
              skillId: skill.id,
              resources: [...skill.bundle.keys()].filter(
                (file) => file !== skillFile,
              ),
              disabled: editing && this.capabilities.pluginIsOff(editing.id),
            },
          );
        }
        const directory = write(content.slug, plan?.plugin ?? target);
        const resources =
          content.kind === "skill"
            ? content.files.map((file) => file.path)
            : [];
        return editing
          ? this.capabilities.replacePackage(
              editing.id,
              editing.location,
              { ...content, directory, resources },
              record,
            )
          : this.capabilities.add(
              {
                section,
                name: content.name,
                summary: content.summary,
                source: { kind: "directory", location: directory },
              },
              this.capabilities.revision,
              undefined,
              { resources, onSave: record },
            );
      });
      created?.push(...folders);
      return entryId;
    } catch (cause) {
      for (const folder of folders)
        rmSync(folder, { recursive: true, force: true });
      throw cause;
    }
  }
}
