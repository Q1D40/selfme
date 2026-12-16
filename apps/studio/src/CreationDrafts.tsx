import { useEffect, useId, useRef, useState } from "react";
import {
  CatalogUsageNotice,
  pluginRemovalImpact,
  useCatalogUsage,
} from "./CatalogUsage.tsx";
import {
  creationLabels,
  creationMethodFile,
  creationSaveLabel,
  creationTextLimit,
  type CreationContent,
  type CreationDraftDetail,
  type CreationDraftSummary,
  type CreationFileInput,
  type CreationSkillFile,
  type ReviewedCreationSkill,
} from "../../../packages/contracts/src/creation-drafts.ts";
import type { CommandResult } from "../../../packages/contracts/src/contracts.ts";
import type {
  CapabilityEditorDocument,
  PackagedSkill,
} from "../../../packages/contracts/src/capability-editor.ts";
import {
  capabilityNameKey,
  isPluginSkill,
  type CapabilitySnapshot,
} from "../../../packages/contracts/src/capabilities.ts";
import { capabilitySkillFile } from "../../../packages/contracts/src/skill-file.ts";
import { resolveSkillLink } from "../../../packages/contracts/src/skill-package-links.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import {
  OrganizationModal,
  type Confirmation,
} from "./OrganizationDialogs.tsx";
import { SettingSelect } from "./SettingSelect.tsx";
import { SkillDocument } from "./SkillDocument.tsx";
import { capabilityFileLabels } from "./capability-resource-groups.ts";
import { skillChoiceSources } from "./skill-choice-sources.ts";
import { useAppClient } from "./runtime.tsx";
import "./creation-drafts.css";

const symbols = {
  skill: "skills",
  plugin: "extension",
  expert: "experts",
  workbench: "workbench",
} as const;

export function CreationDraftCard({
  item,
  onOpen,
  error,
  pending,
}: {
  item: CreationDraftSummary;
  onOpen(): void;
  error?: string;
  pending?: boolean;
}) {
  const tr = useT();
  const updating = item.target?.mode === "update";
  return (
    <aside
      className="creation-card"
      data-creation-card={item.kind}
      data-creation-saved={item.savedId ? "true" : undefined}
      data-creation-mode={item.target?.mode}
    >
      <div className="creation-card-icon">
        <DesignIcon name={symbols[item.kind]} />
      </div>
      <div className="creation-card-copy">
        <div className="creation-card-heading">
          <span>
            {tr(
              item.savedId
                ? updating
                  ? "已更新"
                  : "已创建"
                : item.entryRemoved
                  ? "目录条目已移除"
                  : updating
                    ? "待更新"
                    : item.target?.mode === "copy"
                      ? "副本草稿"
                      : creationLabels[item.kind].draft,
            )}
          </span>
          <strong>{item.name}</strong>
        </div>
        {updating && !item.savedId && item.target?.name !== item.name && (
          <p>{tr("更新对象 · {0}", item.target?.name ?? "")}</p>
        )}
        <p>{item.purpose}</p>
        {error && <ErrorNotice error={error} role="alert" />}
      </div>
      <button
        type="button"
        className="ui-button ui-button--ghost ui-button--small"
        data-creation-open
        disabled={pending}
        onClick={onOpen}
      >
        {tr(
          pending
            ? "正在打开…"
            : item.savedId
              ? creationLabels[item.kind].view
              : updating
                ? "查看修订稿"
                : "查看草稿",
        )}
        <DesignIcon name="chevron-right" />
      </button>
    </aside>
  );
}

type MethodContent =
  | Extract<CreationContent, { kind: "skill" }>
  | (Extract<CreationContent, { kind: "plugin" }> & {
      bundledSkills?: PackagedSkill[];
    });
type DirectoryEditor = {
  title: string;
  saveLabel?: string;
  skillHeaders?: Record<string, string>;
  skillOrigins?: Record<string, string>;
  skillAssets?: Record<string, string[]>;
  skillExternalFiles?: CapabilityEditorDocument["skillExternalFiles"];
  entryId?: string;
  skillDirectory?: string;
  chooseSource?(): Promise<void>;
};
type MethodPlugin = Extract<MethodContent, { kind: "plugin" }>;
type ResourceKey = number;
type FileEdit = { path: string; originalText: string; text: string };
type DraftSkillResponse = Pick<CommandResult, "creationSkill" | "creationFile">;
type DraftSkillReader = (
  skillId: string,
  file?: CreationSkillFile,
) => Promise<DraftSkillResponse>;

function DraftSkillRow({
  name,
  referenced,
  missing,
  load,
  reviewed,
  remove,
  edit,
  revision,
  locked,
}: {
  name: string;
  referenced?: boolean;
  missing?: boolean;
  load: (file?: CreationSkillFile) => Promise<DraftSkillResponse>;
  reviewed?(digest: string): void;
  remove(): void;
  edit?(): void;
  revision?: PackagedSkill["definition"];
  locked: boolean;
}) {
  const tr = useT(),
    id = useId();
  const request = useRef(0);
  const [open, setOpen] = useState<{
    preview?: DraftSkillResponse["creationSkill"];
    error?: string;
  }>();
  const [file, setFile] = useState<{
    path: string;
    content?: DraftSkillResponse["creationFile"];
    error?: string;
  }>();
  const fileLabels = capabilityFileLabels(open?.preview?.files ?? []);
  useEffect(() => {
    ++request.current;
    setFile(undefined);
    setOpen(undefined);
  }, [revision]);

  async function toggleSkill() {
    const ticket = ++request.current;
    setFile(undefined);
    setOpen(open ? undefined : {});
    if (open) return;
    try {
      const { creationSkill } = await load();
      if (!creationSkill) throw Error("未能读取这份技能。");
      if (ticket !== request.current) return;
      reviewed?.(creationSkill.digest);
      setOpen({ preview: creationSkill });
    } catch (cause) {
      if (ticket === request.current)
        setOpen({
          error: cause instanceof Error ? cause.message : String(cause),
        });
    }
  }

  async function toggleFile(path: string) {
    if (!open?.preview) return;
    const ticket = ++request.current;
    setFile(file?.path === path ? undefined : { path });
    if (file?.path === path) return;
    try {
      const { creationFile } = await load({
        path,
        digest: open.preview.digest,
      });
      if (!creationFile) throw Error("草稿中没有这份资源。");
      if (ticket === request.current) setFile({ path, content: creationFile });
    } catch (cause) {
      if (ticket === request.current)
        setFile({
          path,
          error: cause instanceof Error ? cause.message : String(cause),
        });
    }
  }

  return (
    <div>
      <div className="creation-resource-row creation-skill-row">
        <button
          type="button"
          className="text-button creation-skill-toggle"
          disabled={missing}
          title={referenced && !missing ? tr("查看原技能") : undefined}
          aria-expanded={!!open}
          aria-controls={open ? id : undefined}
          onClick={() => void toggleSkill()}
        >
          <DesignIcon name="skills" />
          <span>{name}</span>
          <DesignIcon
            name="chevron-right"
            className="creation-disclosure-indicator"
          />
        </button>
        {edit && (
          <button
            className="ui-icon-button creation-skill-edit"
            type="button"
            aria-label={tr("编辑 {0}", name)}
            disabled={locked}
            onClick={edit}
          >
            <DesignIcon name="edit" />
          </button>
        )}
        <button
          className="ui-icon-button creation-skill-remove"
          type="button"
          aria-label={tr("移除 {0}", name)}
          disabled={locked}
          onClick={() => {
            ++request.current;
            remove();
          }}
        >
          <DesignIcon name="x" />
        </button>
      </div>
      {open && (
        <div
          id={id}
          className="creation-skill-files"
          role="group"
          aria-label={tr("技能文件")}
        >
          {open.error ? (
            <ErrorNotice error={open.error} role="alert" />
          ) : !open.preview ? (
            <p className="creation-file-note" role="status">
              {tr("正在读取文件…")}
            </p>
          ) : (
            open.preview.files.map((path, index) => {
              const label = fileLabels.get(path)!;
              const main = index === 0 && label.name === "SKILL.md";
              const current = file?.path === path ? file : undefined;
              return (
                <div key={path} className="creation-skill-file">
                  <button
                    type="button"
                    className="text-button creation-skill-file-toggle"
                    aria-expanded={!!current}
                    title={path}
                    onClick={() => void toggleFile(path)}
                  >
                    <DesignIcon name="file" />
                    <span className="ui-item-copy">
                      <span>{main ? tr("技能原文") : label.name}</span>
                      {main ? (
                        <small>{path}</small>
                      ) : (
                        label.directory && <small>{label.directory}</small>
                      )}
                    </span>
                    <DesignIcon
                      name="chevron-right"
                      className="creation-disclosure-indicator"
                    />
                  </button>
                  {current &&
                    (current.error ? (
                      <ErrorNotice error={current.error} role="alert" />
                    ) : !current.content ? (
                      <p className="creation-file-note" role="status">
                        {tr("正在读取文件…")}
                      </p>
                    ) : current.content.text !== undefined ? (
                      <pre
                        className="creation-file-source"
                        tabIndex={0}
                        aria-label={path}
                      >
                        {current.content.text}
                      </pre>
                    ) : (
                      <p className="creation-file-note">
                        {tr(
                          "源文件 · {0} KB",
                          Math.max(1, Math.ceil(current.content.bytes / 1024)),
                        )}
                      </p>
                    ))}
                </div>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

function applyFileEdit(
  file: CreationFileInput,
  edit: FileEdit,
): CreationFileInput {
  if (edit.text !== edit.originalText)
    return { ...file, path: edit.path, text: edit.text };
  return file.path === edit.path ? file : { ...file, path: edit.path };
}

export function CreationMethodEditor({
  draft,
  initial,
  capabilities,
  disabled,
  directory,
  chooseFiles,
  readSkill,
  readFile,
  readManifest,
  save,
  removeEmpty,
  trial,
  close,
  ownerNavigation,
  confirm,
}: {
  draft: Pick<
    CreationDraftDetail,
    "previewFiles" | "capturedSkillIds" | "target"
  >;
  initial: MethodContent;
  capabilities?: CapabilitySnapshot;
  disabled: boolean;
  directory?: DirectoryEditor;
  chooseFiles(): Promise<string[]>;
  readSkill?: DraftSkillReader;
  readManifest?(
    content: MethodPlugin,
  ): Promise<{ text?: string; bytes: number }>;
  readFile(
    path: string,
    selectedFile?: string,
  ): Promise<{ text?: string; bytes: number }>;
  save(
    content: MethodContent,
    reviewedSkills?: ReviewedCreationSkill[],
  ): Promise<void>;
  removeEmpty?(): Promise<void>;
  trial?(content: MethodContent): Promise<void>;
  close(): void;
  ownerNavigation?: { dirty: boolean; close: () => void };
  confirm(value: Confirmation): Promise<boolean>;
}) {
  const tr = useT(),
    id = useId();
  const client = useAppClient();
  const [content, setContent] = useState(initial);
  const [member, setMember] = useState<PackagedSkill>();
  const [fileEdits, setFileEdits] = useState(() => new Map<number, FileEdit>());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [openResource, setOpenResource] = useState<ResourceKey>();
  const [skillFileOpen, setSkillFileOpen] = useState(false);
  const [showSkillPreview, setShowSkillPreview] = useState(false);
  const [manifestOpen, setManifestOpen] = useState(false);
  const [manifest, setManifest] = useState<{
    key: string;
    text?: string;
    error?: string;
  }>();
  const [removed, setRemoved] = useState<{
    name: string;
    restore(value: MethodPlugin): MethodPlugin;
  }>();
  const [preview, setPreview] = useState<{
    key: ResourceKey;
    text?: string;
    bytes?: number;
  }>();
  const fileRequest = useRef(0),
    saving = useRef(false),
    reviewedSkills = useRef(new Map<string, string>());
  const currentContent: MethodContent = fileEdits.size
    ? {
        ...content,
        files: content.files.map((file, index) => {
          const edit = fileEdits.get(index);
          return edit ? applyFileEdit(file, edit) : file;
        }),
      }
    : content;
  const dirty = JSON.stringify(currentContent) !== JSON.stringify(initial);
  const fileLabels = capabilityFileLabels(
    content.files.map(({ path }) => path),
  );
  const locked = pending || disabled;
  const plugin = content.kind === "plugin" ? content : undefined;
  const bundled = plugin?.bundledSkills ?? [];
  const canRemoveEmpty =
    plugin &&
    removeEmpty &&
    !plugin.skillIds.length &&
    !bundled.length &&
    !plugin.toolIds.length &&
    !plugin.files.length;
  const fileLimit =
    directory && !directory.skillDirectory
      ? content.kind === "skill"
        ? 127
        : 64
      : 24;
  const valid =
    !!content.name.trim() &&
    !!content.summary.trim() &&
    (content.kind === "skill"
      ? !!content.instructions.trim()
      : !!content.version.trim() &&
        !!(
          content.skillIds.length ||
          content.toolIds.length ||
          content.files.length ||
          bundled.length
        ));
  const manifestKey =
    manifestOpen && plugin && valid ? JSON.stringify(currentContent) : "";
  const readCurrentManifest = useRef(readManifest);
  readCurrentManifest.current = readManifest;
  useEffect(() => {
    if (!manifestKey || !readCurrentManifest.current) return;
    let current = true;
    const timer = window.setTimeout(() => {
      void readCurrentManifest
        .current?.(JSON.parse(manifestKey) as MethodPlugin)
        .then(({ text }) => {
          if (current) setManifest({ key: manifestKey, text });
        })
        .catch((cause) => {
          if (current)
            setManifest({
              key: manifestKey,
              error: cause instanceof Error ? cause.message : String(cause),
            });
        });
    }, 160);
    return () => {
      current = false;
      window.clearTimeout(timer);
    };
  }, [manifestKey]);
  const byId = new Map(capabilities?.entries.map((entry) => [entry.id, entry]));
  const updating =
    draft.target?.mode === "update" ? draft.target.id : undefined;
  const ownerId = directory?.entryId ?? updating;
  const memberIds = ownerId ? byId.get(ownerId)?.providedSkillIds : undefined;
  const targetId = directory?.skillDirectory
    ? memberIds && memberIds[directory.skillDirectory]
    : ownerId;
  const newSkills = bundled.filter(
    ({ directory: path }) =>
      !memberIds?.[path] && !directory?.skillOrigins?.[path],
  );
  const nameTaken = (name: string) =>
    !!name.trim() &&
    capabilities?.entries.some(
      (entry) =>
        entry.section === "skills" &&
        !isPluginSkill(entry) &&
        capabilityNameKey(entry.name) === capabilityNameKey(name),
    );
  const duplicateSkill =
    directory?.skillDirectory &&
    !targetId &&
    !directory?.skillOrigins?.[directory.skillDirectory]
      ? nameTaken(content.name)
      : newSkills.some(({ definition }) => nameTaken(definition.name));
  const usage = useCatalogUsage(content.kind, targetId);
  const blocked =
    plugin &&
    usage &&
    (canRemoveEmpty
      ? usage
      : memberIds
        ? pluginRemovalImpact(
            usage,
            new Set(bundled.map((member) => memberIds[member.directory])),
          )
        : undefined);
  const missingSkill = plugin?.skillIds.some(
    (key) =>
      !draft.capturedSkillIds?.includes(key) &&
      byId.get(key)?.section !== "skills",
  );
  const capabilityName = (key: string) => {
    const entry = byId.get(key);
    return (
      (entry && (entry.source || isPluginSkill(entry))
        ? entry.name
        : tr(entry?.name)) || key
    );
  };
  const selectedSkills = new Set(
    plugin?.skillIds.map((id) => byId.get(id)?.originId ?? id),
  );
  const selectedNames = new Set(
    plugin?.skillIds.map((id) => capabilityNameKey(byId.get(id)?.name ?? id)),
  );
  const bundledNames = new Set(
    bundled.map(({ definition }) => capabilityNameKey(definition.name)),
  );
  const bundledOrigins = new Set(
    Object.values(directory?.skillOrigins ?? {}).filter((origin) =>
      bundled.some(
        ({ directory: folder }) => directory?.skillOrigins?.[folder] === origin,
      ),
    ),
  );
  const skillOptions = [...byId.values()].filter(
    (entry) =>
      entry.section === "skills" &&
      (!ownerId || entry.packageId !== ownerId) &&
      entry.availability.available &&
      !entry.internal &&
      !selectedSkills.has(entry.originId ?? entry.id) &&
      !selectedNames.has(capabilityNameKey(entry.name)) &&
      !bundledOrigins.has(entry.originId ?? entry.id) &&
      !bundledNames.has(capabilityNameKey(entry.name)),
  );
  const skillSources = skillChoiceSources(
    capabilities?.entries ?? [],
    tr,
    skillOptions,
  );
  const toolOptions = [...byId.values()].filter(
    (entry) =>
      (["browser-tools", "desktop-tools"].includes(entry.id) ||
        (["connectors", "mcp", "enhancements"].includes(entry.section) &&
          !entry.internal)) &&
      !plugin?.toolIds.includes(entry.id),
  );

  function changeFile(index: number, next: CreationFileInput) {
    setContent((old) => ({
      ...old,
      files: old.files.map((file, i) => (i === index ? next : file)),
    }));
  }
  function changeFileEdit(index: number, edit?: FileEdit) {
    setFileEdits((previous) => {
      const next = new Map(previous);
      if (edit) next.set(index, edit);
      else next.delete(index);
      return next;
    });
  }
  function finishFileEdit(index: number, apply: boolean) {
    const edit = fileEdits.get(index);
    if (!edit) return;
    if (apply) changeFile(index, applyFileEdit(content.files[index], edit));
    changeFileEdit(index);
    ++fileRequest.current;
    setPreview({ key: index, text: edit.originalText });
    requestAnimationFrame(() => {
      document
        .getElementById(`${id}-edit-file-${index}`)
        ?.focus({ preventScroll: true });
    });
  }
  function removeFile(index: number) {
    ++fileRequest.current;
    setOpenResource(undefined);
    setPreview(undefined);
    setFileEdits((previous) => {
      const next = new Map<number, FileEdit>();
      for (const [position, edit] of previous)
        if (position !== index)
          next.set(position > index ? position - 1 : position, edit);
      return next;
    });
    setContent((old) => ({
      ...old,
      files: old.files.filter((_, i) => i !== index),
    }));
  }
  async function addFiles() {
    if (saving.current || locked) return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      const added = await chooseFiles();
      setContent((value) => {
        const files = [...value.files];
        for (const fromFile of added) {
          if (
            files.length >= fileLimit ||
            files.some((file) => file.fromFile === fromFile)
          )
            continue;
          const name = fromFile.split(/[\\/]/).pop() || "resource";
          const used = new Set(
            files.map((file, index) =>
              (fileEdits.get(index)?.path ?? file.path)
                .normalize("NFC")
                .toLowerCase(),
            ),
          );
          let target = `assets/${name}`;
          for (
            let suffix = 2;
            used.has(target.normalize("NFC").toLowerCase());
            suffix++
          )
            target = `assets/${suffix}-${name}`;
          files.push({ path: target, fromFile });
        }
        return { ...value, files };
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  function readIncludedFile(
    input: CreationFileInput,
    folder = directory?.skillDirectory,
    previous = initial.files,
  ) {
    if (input.text !== undefined)
      return Promise.resolve({
        text: input.text,
        bytes: new TextEncoder().encode(input.text).length,
      });
    const filePath = (path: string) => (folder ? folder + "/" + path : path);
    const fromFile = input.fromFile;
    if (fromFile?.startsWith("package:"))
      return readFile(fromFile.slice("package:".length));
    const original =
      fromFile &&
      (previous.find(
        (file) => file.fromFile === fromFile && file.path === input.path,
      ) ??
        previous.find((file) => file.fromFile === fromFile));
    const existing = original && filePath(original.path);
    const retained =
      existing && draft.previewFiles.some((file) => file.path === existing);
    return retained
      ? readFile(existing)
      : readFile(filePath(input.path), fromFile);
  }
  async function view(key: ResourceKey, input: CreationFileInput) {
    setError("");
    setOpenResource(key === openResource ? undefined : key);
    const request = ++fileRequest.current;
    setPreview(undefined);
    if (key === openResource || input.text !== undefined || fileEdits.has(key))
      return;
    try {
      const file = await readIncludedFile(input);
      if (request === fileRequest.current) setPreview({ key, ...file });
    } catch (cause) {
      if (request === fileRequest.current)
        setError(cause instanceof Error ? cause.message : String(cause));
    }
  }
  function openSkillPreviewLink(href: string) {
    if (/^https?:\/\//i.test(href)) {
      void client.openExternal(href);
      return;
    }
    const path = resolveSkillLink("SKILL.md", href);
    const index = content.files.findIndex(
      (file, index) => (fileEdits.get(index)?.path ?? file.path) === path,
    );
    if (index < 0) return;
    if (openResource !== index) void view(index, content.files[index]);
    requestAnimationFrame(() => {
      const file = document.getElementById(id + "-file-" + index);
      file?.querySelector("button")?.focus({ preventScroll: true });
      file?.scrollIntoView({ block: "nearest" });
    });
  }
  async function finish(action: "save" | "trial") {
    if (
      locked ||
      !valid ||
      saving.current ||
      missingSkill ||
      duplicateSkill ||
      (action === "save" && blocked)
    )
      return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      await (action === "save"
        ? save(
            currentContent,
            currentContent.kind === "plugin" && reviewedSkills.current.size
              ? Array.from(reviewedSkills.current, ([id, digest]) => ({
                  id,
                  digest,
                })).filter(({ id }) => currentContent.skillIds.includes(id))
              : undefined,
          )
        : trial?.(currentContent));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  async function dismiss() {
    if (saving.current) return;
    saving.current = true;
    try {
      if (
        !dirty ||
        (await confirm({
          title: "放弃未保存的修改？",
          description: directory ? "" : "原来的草稿仍在对话中。",
          confirm: "放弃修改",
          cancel: "继续编辑",
          danger: true,
        }))
      )
        close();
    } finally {
      saving.current = false;
    }
  }
  async function removeEmptyPlugin() {
    if (!removeEmpty || locked || saving.current || blocked) return;
    saving.current = true;
    setError("");
    try {
      if (
        await confirm({
          title: "移除空插件？",
          description: "插件会从目录中移除，独立技能和历史对话仍保留。",
          confirm: "移除插件",
          cancel: "继续编辑",
          danger: true,
        })
      ) {
        setPending(true);
        await removeEmpty();
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  function displayedFile(key: ResourceKey, text?: string) {
    const resource = preview?.key === key ? preview : undefined;
    const availableText = text ?? resource?.text;
    if (availableText !== undefined)
      return <pre className="creation-file-source">{availableText}</pre>;
    if (!resource)
      return (
        <p className="creation-file-note">
          {tr("保存草稿内容后可以读取这份资源。")}
        </p>
      );
    return (
      <p className="creation-file-note">
        {tr(
          "源文件 · {0} KB",
          Math.max(1, Math.ceil((resource.bytes ?? 0) / 1024)),
        )}
      </p>
    );
  }
  async function chooseSource() {
    if (!directory?.chooseSource || locked || saving.current) return;
    saving.current = true;
    setPending(true);
    setError("");
    try {
      if (
        dirty &&
        !(await confirm({
          title: "用技能文件夹填充？",
          description: "已填写的内容会替换成所选技能。",
          confirm: "选择文件夹",
          cancel: "继续编辑",
        }))
      )
        return;
      await directory.chooseSource();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  function addMember() {
    const slug = "skill-" + crypto.randomUUID().slice(0, 8);
    setMember({
      directory: "skills/" + slug,
      definition: {
        kind: "skill",
        name: "",
        summary: "",
        slug,
        instructions: "",
        files: [],
      },
    });
  }
  function removeSkill(name: string, reference: string, fromBundle: boolean) {
    if (!plugin) return;
    const index = fromBundle
      ? bundled.findIndex(({ directory }) => directory === reference)
      : plugin.skillIds.indexOf(reference);
    const item = bundled[index];
    setRemoved({
      name,
      restore(value) {
        if (fromBundle && item) {
          const members = [...(value.bundledSkills ?? [])];
          members.splice(index, 0, item);
          return { ...value, bundledSkills: members };
        }
        const skillIds = [...value.skillIds];
        skillIds.splice(index, 0, reference);
        return { ...value, skillIds };
      },
    });
    if (fromBundle)
      setContent({
        ...plugin,
        bundledSkills: bundled.filter(
          ({ directory }) => directory !== reference,
        ),
      });
    else
      setContent({
        ...plugin,
        skillIds: plugin.skillIds.filter((id) => id !== reference),
      });
  }
  async function readBundledSkill(
    item: PackagedSkill,
    request?: CreationSkillFile,
  ) {
    const owned = directory?.skillAssets?.[item.directory] ?? [];
    const external = (
      directory?.skillExternalFiles?.[item.directory] ?? []
    ).filter(
      ({ packagePath }) =>
        owned.includes(packagePath) ||
        currentContent.files.some(({ path }) => path === packagePath),
    );
    const files = item.definition.files;
    if (!request)
      return {
        creationSkill: {
          digest: item.directory,
          files: [
            "SKILL.md",
            ...files.map(({ path }) => path),
            ...external.map(({ path }) => path),
          ],
        },
      };
    if (request.path === "SKILL.md") {
      const saved =
        initial.kind === "plugin"
          ? initial.bundledSkills?.find(
              ({ directory }) => directory === item.directory,
            )?.definition
          : undefined;
      const original = item.directory + "/SKILL.md";
      if (
        saved &&
        saved.name === item.definition.name &&
        saved.summary === item.definition.summary &&
        saved.slug === item.definition.slug &&
        saved.instructions === item.definition.instructions &&
        draft.previewFiles.some(({ path }) => path === original)
      ) {
        return { creationFile: await readFile(original) };
      }
      const text = capabilitySkillFile(
        item.definition,
        directory?.skillHeaders?.[item.directory],
        item.directory,
      );
      return {
        creationFile: { text, bytes: new TextEncoder().encode(text).length },
      };
    }
    const file = files.find(({ path }) => path === request.path);
    const previous =
      initial.kind === "plugin"
        ? initial.bundledSkills?.find(
            ({ directory }) => directory === item.directory,
          )?.definition.files
        : undefined;
    if (file)
      return {
        creationFile: await readIncludedFile(file, item.directory, previous),
      };
    const shared = external.find(({ path }) => path === request.path);
    if (shared) {
      const resource = currentContent.files.find(
        ({ path }) => path === shared.packagePath,
      );
      return {
        creationFile: resource
          ? await readIncludedFile(resource)
          : await readFile(shared.packagePath),
      };
    }
    throw Error("包内没有这份资源。");
  }
  function previewSkillFile(skill: Extract<MethodContent, { kind: "skill" }>) {
    try {
      const folder = directory?.skillDirectory ?? "";
      const headers = directory?.skillHeaders;
      const header =
        headers && Object.hasOwn(headers, folder) ? headers[folder] : undefined;
      const source = directory
        ? capabilitySkillFile(skill, header, folder)
        : creationMethodFile(skill);
      return (
        <pre
          className="creation-file-source"
          aria-label={tr("SKILL.md 原文")}
          tabIndex={0}
        >
          {source}
        </pre>
      );
    } catch (cause) {
      return (
        <ErrorNotice
          error={cause instanceof Error ? cause.message : String(cause)}
          role="alert"
        />
      );
    }
  }
  const form = (
    <OrganizationModal
      configuration
      back={!!directory?.skillDirectory}
      busy={pending}
      title={
        directory?.title ??
        (draft.target?.mode === "update"
          ? "修订稿"
          : draft.target?.mode === "copy"
            ? "副本草稿"
            : creationLabels[content.kind].draft)
      }
      className="workbench-editor-dialog creation-editor-dialog"
      onClose={() => void dismiss()}
    >
      <form
        className="workbench-editor"
        onSubmit={(event) => {
          event.preventDefault();
          void finish("save");
        }}
      >
        <div className="workbench-editor-body">
          <div className="workbench-input-field">
            <div className="workbench-section-line">
              <label className="ui-label" htmlFor={id + "-name"}>
                {tr("名称")}
              </label>
              {directory?.chooseSource && (
                <button
                  type="button"
                  className="workbench-add-link"
                  disabled={locked}
                  onClick={() => void chooseSource()}
                >
                  <DesignIcon name="folder" />
                  {tr("从技能文件夹开始")}
                </button>
              )}
            </div>
            <input
              id={id + "-name"}
              className="ui-input"
              data-dialog-initial-focus
              value={content.name}
              maxLength={100}
              required
              disabled={locked}
              onChange={(event) =>
                setContent({ ...content, name: event.target.value })
              }
            />
          </div>
          <label
            className="workbench-input-field ui-label"
            htmlFor={id + "-summary"}
          >
            {tr("用途")}
            <textarea
              id={id + "-summary"}
              className="ui-input creation-purpose-text"
              rows={2}
              value={content.summary}
              maxLength={1000}
              required
              disabled={locked}
              onChange={(event) =>
                setContent({
                  ...content,
                  summary: event.target.value.replace(/\r?\n/g, " "),
                })
              }
            />
          </label>
          {content.kind === "skill" ? (
            <div className="workbench-input-field">
              <div className="workbench-section-line">
                <label className="ui-label" htmlFor={id + "-method"}>
                  {tr("技能正文")}
                </label>
                <div
                  className="ui-segmented"
                  role="group"
                  aria-label={tr("技能正文")}
                >
                  <button
                    type="button"
                    aria-pressed={!showSkillPreview}
                    onClick={() => setShowSkillPreview(false)}
                  >
                    {tr("编辑")}
                  </button>
                  <button
                    type="button"
                    aria-pressed={showSkillPreview}
                    disabled={!content.instructions.trim()}
                    onClick={() => setShowSkillPreview(true)}
                  >
                    {tr("预览")}
                  </button>
                </div>
              </div>
              <textarea
                id={id + "-method"}
                className="ui-input creation-method-text"
                rows={8}
                value={content.instructions}
                placeholder={tr(
                  "用 Markdown 写清技能如何工作，例如步骤、完成前核对和交付内容。",
                )}
                maxLength={creationTextLimit}
                required
                disabled={locked}
                hidden={showSkillPreview}
                onChange={(event) =>
                  setContent({ ...content, instructions: event.target.value })
                }
              />
              {showSkillPreview && (
                <div className="creation-skill-preview">
                  <SkillDocument
                    body={content.instructions}
                    onOpenLink={openSkillPreviewLink}
                  />
                </div>
              )}
              <details
                className="creation-source-details"
                onToggle={(event) => setSkillFileOpen(event.currentTarget.open)}
              >
                <summary>
                  <DesignIcon name="file" />
                  {tr("SKILL.md 原文")}
                  <DesignIcon name="chevron-down" />
                </summary>
                {skillFileOpen && previewSkillFile(content)}
              </details>
            </div>
          ) : (
            <>
              <label
                className="workbench-input-field ui-label"
                htmlFor={id + "-version"}
              >
                {tr("版本")}
                <input
                  id={id + "-version"}
                  className="ui-input creation-version"
                  value={content.version}
                  maxLength={100}
                  required
                  disabled={locked}
                  onChange={(event) =>
                    setContent({ ...content, version: event.target.value })
                  }
                />
              </label>
              <section className="creation-resource-section">
                <div className="workbench-section-line creation-relation-heading">
                  <h3>{tr("技能")}</h3>
                  <div className="creation-relation-actions">
                    <button
                      type="button"
                      className="ui-button ui-button--small"
                      disabled={
                        locked || bundled.length + content.skillIds.length >= 64
                      }
                      onClick={addMember}
                    >
                      <DesignIcon name="plus" />
                      {tr("新建技能")}
                    </button>
                    <SettingSelect
                      label={tr("选用已有技能")}
                      value="add-skill"
                      options={[
                        {
                          value: "add-skill",
                          label: tr("选用已有技能"),
                          disabled: true,
                        },
                        ...skillOptions.map(({ id }) => ({
                          value: id,
                          label: capabilityName(id),
                          description: skillSources.get(id),
                        })),
                      ]}
                      disabled={
                        locked ||
                        !skillOptions.length ||
                        bundled.length + content.skillIds.length >= 64
                      }
                      onSelect={(choice) => {
                        setRemoved(undefined);
                        setContent({
                          ...content,
                          skillIds: [...content.skillIds, choice],
                        });
                      }}
                    />
                  </div>
                </div>
                <div className="creation-relation-items">
                  {newSkills.length > 0 && !duplicateSkill && (
                    <p className="creation-file-note">
                      {tr("保存插件时，新建的技能会一并保存到「技能」。")}
                    </p>
                  )}
                  {bundled.map((item) => (
                    <DraftSkillRow
                      key={item.directory}
                      name={item.definition.name}
                      locked={locked}
                      revision={item.definition}
                      load={(file) => readBundledSkill(item, file)}
                      edit={() => setMember(item)}
                      remove={() =>
                        removeSkill(item.definition.name, item.directory, true)
                      }
                    />
                  ))}
                  {content.skillIds.map((ref) => {
                    const captured = draft.capturedSkillIds?.includes(ref);
                    const missing =
                      !captured && byId.get(ref)?.section !== "skills";
                    const name = missing
                      ? tr("技能已移除")
                      : capabilityName(ref);
                    return (
                      <DraftSkillRow
                        key={ref}
                        name={name}
                        locked={locked}
                        referenced={!captured}
                        missing={missing}
                        load={(file) => {
                          if (!readSkill) throw Error("未能读取这份技能。");
                          return readSkill(ref, file);
                        }}
                        reviewed={
                          captured
                            ? (digest) =>
                                reviewedSkills.current.set(ref, digest)
                            : undefined
                        }
                        remove={() => removeSkill(name, ref, false)}
                      />
                    );
                  })}
                  {removed && (
                    <div className="creation-removal-notice">
                      <span role="status">
                        {tr("已移除 {0}", removed.name)}
                      </span>
                      <button
                        type="button"
                        className="text-button"
                        disabled={locked}
                        onClick={() => {
                          setContent(removed.restore(content));
                          setRemoved(undefined);
                        }}
                      >
                        {tr("撤销")}
                      </button>
                    </div>
                  )}
                </div>
              </section>
              <section className="creation-resource-section">
                <div className="workbench-section-line creation-relation-heading">
                  <h3>{tr("工具")}</h3>
                  <SettingSelect
                    label={tr("添加工具")}
                    value="add-tool"
                    options={[
                      {
                        value: "add-tool",
                        label: tr("添加工具"),
                        disabled: true,
                      },
                      ...toolOptions.map(({ id }) => ({
                        value: id,
                        label: capabilityName(id),
                      })),
                    ]}
                    disabled={
                      locked ||
                      !toolOptions.length ||
                      content.toolIds.length >= (directory ? 64 : 16)
                    }
                    onSelect={(choice) =>
                      setContent({
                        ...content,
                        toolIds: [...content.toolIds, choice],
                      })
                    }
                  />
                </div>
                <div className="creation-relation-items">
                  {content.toolIds.map((ref) => (
                    <div key={ref} className="creation-resource-row">
                      <span className="creation-tool-name">
                        <DesignIcon
                          name={
                            ref === "browser-tools"
                              ? "globe"
                              : ref === "desktop-tools"
                                ? "app-window"
                                : "connector"
                          }
                        />
                        <span>{capabilityName(ref)}</span>
                      </span>
                      <button
                        className="ui-icon-button"
                        type="button"
                        aria-label={tr("移除 {0}", capabilityName(ref))}
                        disabled={locked}
                        onClick={() =>
                          setContent({
                            ...content,
                            toolIds: content.toolIds.filter((id) => id !== ref),
                          })
                        }
                      >
                        <DesignIcon name="x" />
                      </button>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}
          <section className="creation-resource-section">
            <div className="workbench-section-line">
              <h3>{tr("配套文件")}</h3>
              <button
                type="button"
                className="workbench-add-link"
                disabled={locked || content.files.length >= fileLimit}
                onClick={() => void addFiles()}
              >
                <DesignIcon name="plus" />
                {tr("添加文件")}
              </button>
            </div>
            {content.files.map((file, i) => {
              const edit = fileEdits.get(i);
              const label = fileLabels.get(file.path)!;
              const expanded = openResource === i;
              const text =
                file.text ?? (preview?.key === i ? preview.text : undefined);
              return (
                <div key={i} id={id + "-file-" + i}>
                  <div className="creation-resource-row">
                    <button
                      type="button"
                      className="text-button"
                      aria-expanded={expanded}
                      aria-label={file.path}
                      title={file.path}
                      onClick={() => void view(i, file)}
                    >
                      <DesignIcon name="file" />
                      <span className="ui-item-copy">
                        <span>{label.name}</span>
                        {label.directory && <small>{label.directory}</small>}
                      </span>
                    </button>
                    <button
                      className="ui-icon-button"
                      type="button"
                      aria-label={tr("移除 {0}", file.path)}
                      disabled={locked}
                      onClick={() => removeFile(i)}
                    >
                      <DesignIcon name="x" />
                    </button>
                  </div>
                  {expanded && (
                    <div className="creation-resource-edit">
                      <label className="workbench-input-field ui-label">
                        {tr("包内路径")}
                        <input
                          className="ui-input"
                          value={edit?.path ?? file.path}
                          maxLength={240}
                          disabled={locked}
                          onChange={(event) => {
                            const path = event.target.value;
                            if (edit) changeFileEdit(i, { ...edit, path });
                            else changeFile(i, { ...file, path });
                          }}
                        />
                      </label>
                      {edit ? (
                        <>
                          <label className="workbench-input-field ui-label">
                            {tr("文件内容")}
                            <textarea
                              className="ui-input creation-file-text"
                              rows={5}
                              value={edit.text}
                              maxLength={creationTextLimit}
                              disabled={locked}
                              autoFocus
                              onChange={(event) =>
                                changeFileEdit(i, {
                                  ...edit,
                                  text: event.target.value,
                                })
                              }
                            />
                          </label>
                          <div className="creation-file-actions">
                            <button
                              type="button"
                              className="ui-button ui-button--ghost ui-button--small"
                              disabled={locked}
                              aria-label={tr("取消文件编辑")}
                              onClick={() => finishFileEdit(i, false)}
                            >
                              {tr("取消")}
                            </button>
                            <button
                              type="button"
                              className="ui-button ui-button--small"
                              disabled={locked}
                              aria-label={tr("完成文件编辑")}
                              onClick={() => finishFileEdit(i, true)}
                            >
                              {tr("完成")}
                            </button>
                          </div>
                        </>
                      ) : (
                        <>
                          {displayedFile(i, text)}
                          {text !== undefined && (
                            <button
                              id={`${id}-edit-file-${i}`}
                              type="button"
                              className="workbench-add-link"
                              disabled={locked}
                              onClick={() =>
                                changeFileEdit(i, {
                                  path: file.path,
                                  originalText: text,
                                  text,
                                })
                              }
                            >
                              <DesignIcon name="edit" />
                              {tr("编辑文件内容")}
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </section>
          {plugin && readManifest && (
            <details
              className="creation-source-details creation-manifest"
              onToggle={(event) => setManifestOpen(event.currentTarget.open)}
            >
              <summary>
                <DesignIcon name="file" />
                {tr("查看插件清单")}
                <DesignIcon name="chevron-down" />
              </summary>
              {manifestOpen &&
                (manifest?.key === manifestKey && manifest.error ? (
                  <ErrorNotice error={manifest.error} role="alert" />
                ) : manifest?.key === manifestKey &&
                  manifest.text !== undefined ? (
                  <pre
                    className="creation-file-source"
                    tabIndex={0}
                    aria-label={tr("插件清单")}
                  >
                    {manifest.text}
                  </pre>
                ) : (
                  <p className="creation-file-note" role="status">
                    {tr(
                      valid ? "正在准备清单…" : "补齐插件内容后即可预览清单。",
                    )}
                  </p>
                ))}
            </details>
          )}
          {canRemoveEmpty && !blocked && (
            <p className="creation-file-note">
              {tr(
                "插件已无内容。可以添加一项技能、工具或文件，也可以移除插件。",
              )}
            </p>
          )}
          {error && <ErrorNotice error={error} role="alert" />}
        </div>
        {duplicateSkill && (
          <p role="alert" className="catalog-usage catalog-usage-error">
            {tr("已有同名技能，请改名或直接选择已有技能。")}
          </p>
        )}
        {missingSkill && (
          <p role="alert" className="catalog-usage catalog-usage-error">
            {tr("请移除或替换已失效的技能引用。")}
          </p>
        )}
        <CatalogUsageNotice
          usage={blocked ?? usage}
          blocked={!!blocked}
          dirty={dirty || ownerNavigation?.dirty}
          onLeave={ownerNavigation?.close ?? close}
          busy={locked}
        />
        <footer className="dialog-actions">
          {content.kind === "skill" && trial && (
            <button
              className="ui-button ui-button--ghost"
              type="button"
              disabled={locked || !valid}
              onClick={() => void finish("trial")}
            >
              {tr("试用")}
            </button>
          )}
          <button
            className="ui-button"
            type="button"
            disabled={pending}
            onClick={() => void dismiss()}
          >
            {tr("取消")}
          </button>
          {canRemoveEmpty ? (
            <button
              className="ui-button ui-button--danger"
              type="button"
              disabled={locked || !!blocked}
              onClick={() => void removeEmptyPlugin()}
            >
              {tr("移除插件")}
            </button>
          ) : (
            <button
              className="ui-button ui-button--primary"
              type="submit"
              disabled={
                locked ||
                !valid ||
                !!blocked ||
                !!missingSkill ||
                !!duplicateSkill
              }
            >
              {tr(
                directory?.saveLabel ??
                  creationSaveLabel({
                    kind: content.kind,
                    target: draft.target,
                  }),
              )}
            </button>
          )}
        </footer>
      </form>
    </OrganizationModal>
  );
  return (
    <>
      {form}
      {member && content.kind === "plugin" && (
        <CreationMethodEditor
          key={member.directory}
          ownerNavigation={{ dirty, close }}
          draft={draft}
          initial={member.definition}
          capabilities={capabilities}
          disabled={disabled}
          directory={{
            title: bundled.some((item) => item.directory === member.directory)
              ? "编辑技能"
              : "新建技能",
            saveLabel: "应用到插件",
            skillHeaders: directory?.skillHeaders,
            entryId: ownerId,
            skillOrigins: directory?.skillOrigins,
            skillDirectory: member.directory,
          }}
          chooseFiles={chooseFiles}
          readFile={readFile}
          save={async (definition) => {
            if (definition.kind !== "skill") return;
            const updated = { directory: member.directory, definition };
            setRemoved(undefined);
            const next = bundled.some(
              (item) => item.directory === member.directory,
            )
              ? bundled.map((item) =>
                  item.directory === member.directory ? updated : item,
                )
              : [...bundled, updated];
            setContent({ ...content, bundledSkills: next });
            setMember(undefined);
          }}
          close={() => setMember(undefined)}
          confirm={confirm}
        />
      )}
    </>
  );
}
