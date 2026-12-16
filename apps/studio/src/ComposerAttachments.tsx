import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import type { DesktopAPI } from "../../../packages/contracts/src/contracts.ts";
import {
  asFolderPath,
  thumbnailImageName,
  type ComposerAttachmentKind,
  type ComposerAttachmentResource,
} from "../../../packages/contracts/src/composer-attachments.ts";
import {
  workbenchSampleMaterialKey,
  type WorkbenchSampleMaterial,
} from "../../../packages/contracts/src/workbenches.ts";
import { useT } from "./localization.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { attachmentName, workbenchAttachment } from "./attachment-paths.ts";
import "./composer-attachments.css";

export {
  mergeAttachmentPaths,
  splitComposerAttachments,
} from "./attachment-paths.ts";

// Small, decoded thumbnails only. A cold draft always retains its name, type and path.
const thumbnails = new Map<string, string>();
function rememberThumbnail(item: ComposerAttachmentResource) {
  if (!item.thumbnail) return;
  thumbnails.set(item.path, item.thumbnail);
  if (thumbnails.size > 256) thumbnails.delete(thumbnails.keys().next().value!);
}

async function imageThumbnail(file: File): Promise<string | undefined> {
  if (
    !/^image\/(?:png|jpeg|webp|gif|bmp|avif)$/i.test(file.type) ||
    file.size > 16 * 1024 * 1024
  )
    return;
  try {
    const bitmap = await createImageBitmap(file, { resizeWidth: 64 });
    try {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 64;
      const side = Math.min(bitmap.width, bitmap.height);
      canvas
        .getContext("2d")
        ?.drawImage(
          bitmap,
          (bitmap.width - side) / 2,
          (bitmap.height - side) / 2,
          side,
          side,
          0,
          0,
          64,
          64,
        );
      return canvas.toDataURL("image/png");
    } finally {
      bitmap.close();
    }
  } catch {
    /* Unsupported images retain their file icon. */
  }
}

function transferEntries(data: DataTransfer) {
  // Chromium protects the drag data store as soon as this event returns.
  const entries = Array.from(data.items)
    .filter((item) => item.kind === "file")
    .flatMap((item) => {
      const file = item.getAsFile();
      return file
        ? [{ file, folder: item.webkitGetAsEntry?.()?.isDirectory === true }]
        : [];
    });
  return entries.length
    ? entries
    : Array.from(data.files, (file) => ({ file, folder: false }));
}

export function useComposerAttachments({
  api,
  disabled,
  onAdd,
  onError,
}: {
  api?: DesktopAPI | null;
  disabled: boolean;
  onAdd: (paths: string[]) => void;
  onError: (message: string) => void;
}) {
  const tr = useT();
  const depth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const [pending, setPending] = useState(0);
  async function collect(
    read: () => Promise<ComposerAttachmentResource[] | null>,
    accept = onAdd,
  ) {
    if (!api || disabled) return;
    setPending((n) => n + 1);
    try {
      const items = await read();
      if (items?.length) {
        items.forEach(rememberThumbnail);
        accept(items.map((item) => item.path));
        return true;
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      onError(
        tr(
          detail.replace(
            /^Error invoking remote method '[^']+': (?:Error: )?/,
            "",
          ),
        ),
      );
    } finally {
      setPending((n) => n - 1);
    }
  }

  function choose(kind: ComposerAttachmentKind, accept = onAdd) {
    return collect(async () => {
      if (!api) return null;
      if (api.chooseAttachments) return api.chooseAttachments(kind);
      const paths =
        kind === "folder"
          ? await api.chooseDirectories()
          : await api.chooseFiles();
      return (
        paths?.map((path) => ({
          path: kind === "folder" ? asFolderPath(path) : path,
        })) ?? null
      );
    }, accept);
  }

  function receive(data: DataTransfer) {
    const entries = transferEntries(data);
    if (!entries.length) return;
    void collect(async () => {
      if (!api?.receiveAttachment)
        throw new Error("请通过加号选择要添加的文件或文件夹。");
      const items: ComposerAttachmentResource[] = [];
      let failure: string | undefined;
      for (const { file, folder } of entries) {
        try {
          const item = await api.receiveAttachment(file, folder);
          const thumbnail =
            item.thumbnail ??
            (!folder ? await imageThumbnail(file) : undefined);
          items.push({ path: item.path, thumbnail });
        } catch (error) {
          failure ??= error instanceof Error ? error.message : String(error);
        }
      }
      if (failure)
        onError(
          tr(
            failure.replace(
              /^Error invoking remote method '[^']+': (?:Error: )?/,
              "",
            ),
          ),
        );
      return items;
    });
  }
  const hasFiles = (event: DragEvent<HTMLDivElement>) =>
    event.dataTransfer.types.includes("Files");
  return {
    choose,
    dragging,
    loading: pending > 0,
    dropProps: {
      "data-attachment-dragging": dragging && !disabled ? "true" : undefined,
      onDragEnter(event: DragEvent<HTMLDivElement>) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current++;
        setDragging(true);
      },
      onDragOver(event: DragEvent<HTMLDivElement>) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = disabled ? "none" : "copy";
      },
      onDragLeave(event: DragEvent<HTMLDivElement>) {
        if (!hasFiles(event)) return;
        if (--depth.current <= 0) {
          depth.current = 0;
          setDragging(false);
        }
      },
      onDrop(event: DragEvent<HTMLDivElement>) {
        if (!hasFiles(event)) return;
        event.preventDefault();
        depth.current = 0;
        setDragging(false);
        if (!disabled) receive(event.dataTransfer);
      },
      onPaste(event: ClipboardEvent<HTMLDivElement>) {
        if (disabled || !(event.target instanceof HTMLTextAreaElement)) return;
        if (!event.clipboardData.types.includes("Files")) return;
        if (!event.clipboardData.getData("text/plain")) event.preventDefault();
        receive(event.clipboardData);
      },
    },
  };
}

export type ChatAttachment = string | WorkbenchSampleMaterial;

export function ComposerAttachmentTray({
  paths = [],
  materials = [],
  onPreview,
  onRemove,
}: {
  paths?: readonly string[];
  materials?: readonly WorkbenchSampleMaterial[];
  onPreview: (item: ChatAttachment) => void;
  onRemove?: (item: ChatAttachment) => void;
}) {
  const tr = useT();
  const items: ChatAttachment[] = [...materials, ...paths];
  if (!items.length) return null;
  const pathOf = (item: ChatAttachment) =>
    typeof item === "string" ? item : item.path;
  return (
    <div
      className="composer-attachments attachment-tray"
      aria-label={tr("附件")}
      role="list"
    >
      {items.map((item) => {
        const path = pathOf(item);
        const name = attachmentName(path);
        const folder = /[\\/]$/.test(path);
        const suffix =
          (!folder && name.match(/(\.[\p{L}\d]{1,12})$/u)?.[1]) || "";
        const stem =
          suffix && name.length > suffix.length
            ? name.slice(0, -suffix.length)
            : name;
        const image = !folder && thumbnailImageName(name);
        const thumbnail = thumbnails.get(path);
        const sample = typeof item !== "string";
        const duplicate = items.some(
          (other) =>
            pathOf(other) !== path && attachmentName(pathOf(other)) === name,
        );
        const parent =
          duplicate &&
          !workbenchAttachment(path) &&
          path
            .replace(/[\\/]+$/, "")
            .split(/[\\/]/)
            .at(-2);
        const type = folder
          ? tr("文件夹")
          : suffix.slice(1).toUpperCase() || tr("文件");
        return (
          <div
            className="composer-attachment attachment-card"
            role="listitem"
            key={sample ? workbenchSampleMaterialKey(item) : "local:" + path}
          >
            <button
              type="button"
              className="attachment-open"
              data-composer-attachment={path}
              data-composer-sample-material={sample ? path : undefined}
              aria-label={name}
              title={
                (sample && item.kind !== "file") || workbenchAttachment(path)
                  ? name
                  : path
              }
              onClick={() => onPreview(item)}
            >
              <span
                className="attachment-artwork"
                data-kind={folder ? "folder" : image ? "image" : "file"}
              >
                {thumbnail ? (
                  <img alt="" src={thumbnail} />
                ) : (
                  <DesignIcon
                    name={folder ? "folder" : image ? "image" : "file"}
                  />
                )}
              </span>
              <span className="attachment-caption">
                <strong>
                  <span>{stem}</span>
                  {stem !== name && <span>{suffix}</span>}
                </strong>
                <small>{parent ? parent + " · " + type : type}</small>
              </span>
            </button>
            {onRemove && (
              <button
                type="button"
                className="icon-button"
                aria-label={tr("移除附件 {0}", name)}
                onClick={() => onRemove(item)}
              >
                <DesignIcon name="x" />
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
