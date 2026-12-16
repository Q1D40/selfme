import { Fragment, useEffect, useRef, useState } from "react";
import type { RoleMention } from "../../../packages/contracts/src/agent-roles.ts";
import type { ComposerReference } from "../../../packages/contracts/src/composer-references.ts";
import type { WorkbenchSampleMaterial } from "../../../packages/contracts/src/workbenches.ts";
import {
  ComposerAttachmentTray,
  splitComposerAttachments,
  type ChatAttachment,
} from "./ComposerAttachments.tsx";
import { useT } from "./localization.tsx";
import "./composer-inline.css";

const sourceNames = {
  artifact: "交付内容",
  message: "消息",
  resource: "文件",
  outline: "大纲",
  discussion: "讨论记录",
  improvement: "改进建议",
  skill: "技能",
  plugin: "插件",
  connector: "连接器",
  browser: "浏览器操作",
  computer: "电脑操作",
  creation: "草稿",
} as const;

function SourceMark({
  reference,
  text,
  editing,
}: {
  reference: ComposerReference;
  text: string;
  editing?: boolean;
}) {
  const { source } = reference;
  const tr = useT();
  const root = useRef<HTMLSpanElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (event.target instanceof Node && !root.current?.contains(event.target))
        setOpen(false);
    };
    document.addEventListener("pointerdown", dismiss);
    return () => document.removeEventListener("pointerdown", dismiss);
  }, [open]);
  const style = [
    "skill",
    "plugin",
    "connector",
    "browser",
    "computer",
  ].includes(source.kind)
    ? "composer-capability-mark"
    : "composer-source-mark";
  if (editing) return <mark className={style}>{text}</mark>;
  return (
    <span
      className="composer-source-wrap"
      ref={root}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation();
          setOpen(false);
        }
      }}
    >
      <button
        type="button"
        className={style}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {text}
      </button>
      {open && (
        <span className="composer-source-detail" role="note">
          <small>
            {tr(sourceNames[source.kind])}
            {source.location ? " · " + source.location : ""}
          </small>
          <strong>{source.label}</strong>
          {source.excerpt && <span>{source.excerpt}</span>}
          {source.path && <small dir="auto">{source.path}</small>}
        </span>
      )}
    </span>
  );
}

export function ComposerMessage({
  text,
  mentions = [],
  references = [],
  materials,
  onPreview,
  editing = false,
}: {
  text: string;
  mentions?: readonly RoleMention[];
  references?: readonly ComposerReference[];
  materials?: readonly WorkbenchSampleMaterial[];
  onPreview?: (item: ChatAttachment) => void;
  editing?: boolean;
}) {
  const body = editing ? { text, paths: [] } : splitComposerAttachments(text);
  const marks = [
    ...references.map((reference) => ({ ...reference, reference })),
    ...mentions.map((mention) => ({ ...mention, mention })),
  ].sort((a, b) => a.start - b.start);
  let cursor = 0;
  return (
    <>
      {onPreview && (
        <ComposerAttachmentTray
          paths={body.paths}
          materials={materials}
          onPreview={onPreview}
        />
      )}
      {marks.map((mark) => {
        if (
          mark.start < cursor ||
          mark.end <= mark.start ||
          mark.end > body.text.length
        )
          return null;
        const prefix = body.text.slice(cursor, mark.start);
        const token = body.text.slice(mark.start, mark.end);
        cursor = mark.end;
        return (
          <Fragment key={mark.start}>
            {prefix}
            {"reference" in mark ? (
              <SourceMark
                reference={mark.reference}
                text={token}
                editing={editing}
              />
            ) : (
              <mark
                className="inline-role-mention"
                data-role-mention={mark.mention.roleId}
              >
                {token}
              </mark>
            )}
          </Fragment>
        );
      })}
      {body.text.slice(cursor)}
    </>
  );
}
