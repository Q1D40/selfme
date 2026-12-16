import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { useState, useRef, useId, type FormEvent } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import type { PluggableList } from "unified";
import { formFields } from "../../../packages/contracts/src/elicitation.ts";
import remarkGfm from "remark-gfm";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import type {
  PendingPrompt,
  RendererCommand,
} from "../../../packages/contracts/src/contracts.ts";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { markRoleMentions, type MentionRole } from "./role-mentions.tsx";
import { citedFileIndex, type ReplyFileSources } from "./reply-file-sources.ts";
import { remarkFileCitations } from "./remark-file-citations.ts";
import { attachmentName } from "./attachment-paths.ts";

const iconAliases = {
  arrow: "arrow-up",
  close: "x",
  panel: "preview",
  chevron: "chevron-right",
  stop: "square",
  sidebar: "panel",
  browser: "app-window",
} as const;
export function Icon({
  name,
}: {
  name: DesignIconName | keyof typeof iconAliases;
}) {
  return (
    <DesignIcon
      className="icon"
      name={
        name in iconAliases
          ? iconAliases[name as keyof typeof iconAliases]
          : (name as DesignIconName)
      }
    />
  );
}

export function Markdown({
  text,
  onOpenLink,
  baseUrl,
  passive = false,
  imagesAsLinks = false,
  localizeText,
  mentionRoles,
  mentionParticipants,
  fileSources,
}: {
  text: string;
  onOpenLink?: (href: string) => void;
  baseUrl?: string;
  /** A selected sample file grants access only to its own contents. */
  passive?: boolean;
  imagesAsLinks?: boolean;
  localizeText?: (value: string) => string;
  mentionRoles?: readonly MentionRole[];
  mentionParticipants?: readonly MentionRole[];
  fileSources?: ReplyFileSources;
}) {
  const root = useRef<HTMLDivElement>(null);
  const prefix = useId().replace(/:/g, "");
  const plain = (node: unknown): string => {
    if (!node || typeof node !== "object") return "";
    const value = node as { value?: unknown; children?: unknown[] };
    return typeof value.value === "string"
      ? value.value
      : (value.children ?? []).map(plain).join("");
  };
  const slug = (text: string) =>
    text
      .toLowerCase()
      .trim()
      .replace(/[^\p{L}\p{N}\s_-]/gu, "")
      .replace(/\s+/g, "-");
  function headingIds() {
    return (tree: unknown) => {
      const counts = new Map<string, number>();
      const walk = (node: unknown) => {
        if (!node || typeof node !== "object") return;
        const value = node as {
          type?: string;
          value?: string;
          children?: unknown[];
          data?: { hProperties?: Record<string, unknown> };
        };
        if (value.type === "heading") {
          const name = slug(plain(node));
          const count = counts.get(name) ?? 0;
          counts.set(name, count + 1);
          value.data ??= {};
          value.data.hProperties ??= {};
          value.data.hProperties.id =
            prefix + "-" + name + (count ? "-" + count : "");
        }
        if (
          value.type === "text" &&
          typeof value.value === "string" &&
          localizeText
        )
          value.value = localizeText(value.value);
        value.children?.forEach(walk);
      };
      walk(tree);
    };
  }
  function roleMentions() {
    return (tree: unknown) => {
      if (mentionRoles?.length)
        markRoleMentions(tree, mentionRoles, mentionParticipants);
    };
  }
  const plugins: PluggableList = [remarkGfm, headingIds];
  if (fileSources && text.includes(":codex-file-citation{"))
    plugins.push([remarkFileCitations, fileSources.files]);
  if (mentionRoles?.length) plugins.push(roleMentions);
  return (
    <div className="markdown" ref={root}>
      <ReactMarkdown
        remarkPlugins={plugins}
        urlTransform={(url, key) =>
          key === "href" && /^(?:file:\/\/|[A-Za-z]:[\\/])/.test(url)
            ? url
            : defaultUrlTransform(url)
        }
        components={{
          ...(passive && {
            img: ({ alt }: { alt?: string }) => <span>{alt}</span>,
          }),
          ...(!passive &&
            imagesAsLinks && {
              img: ({ alt, src }: { alt?: string; src?: string }) =>
                src && onOpenLink ? (
                  <button
                    type="button"
                    className="text-button"
                    onClick={() => onOpenLink(src)}
                  >
                    {alt || src}
                  </button>
                ) : (
                  <span>{alt}</span>
                ),
            }),
          a: ({ node, ...props }) => {
            if (passive && !props.href?.startsWith("#"))
              return <span>{props.children}</span>;
            if (fileSources && props.href) {
              const cited = node?.properties.dataMessageFileSource;
              const index =
                typeof cited === "number"
                  ? cited
                  : citedFileIndex(props.href, fileSources.files, true);
              const file = fileSources.files[index];
              if (file !== undefined && !passive) {
                const name = attachmentName(
                  typeof file === "string" ? file : file.path,
                );
                const fullPathLabel =
                  typeof props.children === "string" &&
                  /^(?:\/|file:\/\/|[A-Za-z]:[\\/]|\\\\)/.test(props.children);
                return (
                  <button
                    type="button"
                    className="message-file-source"
                    onClick={() => fileSources.open(file)}
                  >
                    {typeof cited === "number" || fullPathLabel
                      ? name
                      : props.children}
                  </button>
                );
              }
            }
            return (
              <a
                {...props}
                href={
                  baseUrl && props.href
                    ? new URL(props.href, baseUrl).href
                    : props.href
                }
                target="_blank"
                rel="noopener noreferrer"
                onClick={(event) => {
                  if (props.href?.startsWith("#")) {
                    event.preventDefault();
                    try {
                      root.current
                        ?.querySelector(
                          "#" +
                            CSS.escape(
                              prefix +
                                "-" +
                                slug(decodeURIComponent(props.href.slice(1))),
                            ),
                        )
                        ?.scrollIntoView({
                          block: "start",
                          behavior: "smooth",
                        });
                    } catch {
                      /* A malformed anchor cannot trigger file access. */
                    }
                    return;
                  }
                  if (props.href && onOpenLink) {
                    event.preventDefault();
                    onOpenLink(props.href);
                  }
                }}
              />
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}

type AnswerCommand = Omit<
  Extract<RendererCommand, { type: "prompt.answer" }>,
  "type" | "runId" | "promptId" | "commandId"
>;
export function PromptCard({
  prompt,
  busy,
  onAnswer,
  attribution,
}: {
  prompt: PendingPrompt;
  busy: boolean;
  onAnswer: (value: AnswerCommand) => void | Promise<void>;
  attribution?: string;
}) {
  const tr = useT();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [multipleAnswers, setMultipleAnswers] = useState<
    Record<string, string[]>
  >({});
  const [error, setError] = useState("");
  const positive =
    prompt.choices?.filter(
      (choice) => !["decline", "cancel"].includes(choice.kind),
    ) ?? [];
  const [selected, setSelected] = useState(
    positive.find((choice) => choice.kind === "once")?.key ?? "",
  );
  const choice = positive.find((option) => option.key === selected);
  const fields = prompt.schema ? formFields(prompt.schema) : [];
  const single = fields?.length === 1 ? fields[0] : undefined;
  const desktopChoice =
    prompt.kind === "elicitation" &&
    (prompt.operation?.name === "cua_repl" || !!prompt.computerChoices) &&
    single?.type === "string" &&
    single.required &&
    single.options?.length &&
    single.options.length <= 4 &&
    !prompt.url
      ? single
      : undefined;
  const isForm =
    prompt.kind === "input" ||
    (prompt.kind === "elicitation" && !!prompt.schema);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    if (prompt.kind === "input") {
      onAnswer({
        answers: Object.fromEntries(
          (prompt.questions ?? []).map((q) => [
            q.id,
            q.multiple
              ? [
                  ...(multipleAnswers[q.id] ?? []),
                  ...(answers[q.id]?.trim() ? [answers[q.id].trim()] : []),
                ]
              : [answers[q.id] ?? ""],
          ]),
        ),
      });
      return;
    }
    try {
      const data = new FormData(event.currentTarget);
      const content: Record<string, unknown> = {};
      for (const field of fields ?? []) {
        const raw = data.get(field.name);
        if (field.type === "boolean") content[field.name] = raw === "on";
        else if (field.type === "array")
          content[field.name] = data
            .getAll(field.name)
            .map((value) => JSON.parse(String(value)));
        else if (raw != null && String(raw).trim())
          content[field.name] = field.options
            ? JSON.parse(String(raw))
            : ["number", "integer"].includes(field.type)
              ? Number(raw)
              : String(raw);
      }
      onAnswer({ decision: "accept", content });
    } catch {
      setError("有一项内容无法读取，请检查后重试。");
    }
  }
  const deny =
    prompt.choices?.find((option) => option.kind === "decline") ??
    prompt.choices?.find((option) => option.kind === "cancel");
  if (["command", "file", "permissions"].includes(prompt.kind))
    return (
      <ApprovalCard
        prompt={prompt}
        busy={busy}
        attribution={attribution}
        onAnswer={onAnswer}
        renderPlan={(text) => <Markdown text={text} />}
      />
    );
  return (
    <section className="decision-card native-prompt">
      <div className="section-kicker" data-approval-attribution={attribution}>
        <Icon
          name={prompt.source === "电脑与浏览器操作" ? "browser" : "terminal"}
        />
        {attribution ?? prompt.source ?? tr("执行中的请求")}
      </div>
      <h2>{prompt.title}</h2>
      {prompt.summary && <p className="prompt-summary">{prompt.summary}</p>}
      {prompt.scope && <p className="prompt-scope">{prompt.scope}</p>}
      {(prompt.command || prompt.detail || prompt.cwd) && (
        <details className="prompt-technical">
          <summary>
            {prompt.command ? tr("查看命令与权限详情") : tr("查看请求详情")}
            <Icon name="chevron" />
          </summary>
          {prompt.cwd && (
            <div className="prompt-location">
              <Icon name="folder" />
              <span>{prompt.cwd}</span>
            </div>
          )}
          {prompt.command && (
            <pre className="prompt-detail">{prompt.command}</pre>
          )}
          {prompt.detail && (
            <pre className="prompt-detail">{prompt.detail}</pre>
          )}
        </details>
      )}
      {prompt.url && (
        <p>
          <a href={prompt.url} target="_blank" rel="noopener noreferrer">
            {tr("打开工具提供的页面")}
          </a>
          <small className="field-hint">
            {tr("完成页面中的操作后，返回这里继续。")}
          </small>
        </p>
      )}
      {desktopChoice ? (
        <div
          className="decision-actions"
          role="group"
          aria-label={
            prompt.computerChoices ? prompt.title : desktopChoice.title
          }
        >
          {!prompt.computerChoices && (
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() => onAnswer({ decision: "decline" })}
            >
              {tr("不允许")}
            </button>
          )}
          {(prompt.computerChoices ?? desktopChoice.options)?.map((option) => (
            <button
              type="button"
              className="ui-button ui-button--ghost"
              key={JSON.stringify(option.value)}
              disabled={busy}
              title={desktopChoice.description || undefined}
              onClick={() =>
                onAnswer({
                  decision: "accept",
                  content: { [desktopChoice.name]: option.value },
                })
              }
            >
              {tr(option.label)}
            </button>
          ))}
        </div>
      ) : isForm ? (
        <form onSubmit={submit}>
          {prompt.questions?.map((question) => (
            <fieldset className="native-question" key={question.id}>
              <legend>{question.question}</legend>
              {question.options.map((option) => (
                <label className="decision-option" key={option.label}>
                  <input
                    type={question.multiple ? "checkbox" : "radio"}
                    name={question.id}
                    checked={
                      question.multiple
                        ? (multipleAnswers[question.id]?.includes(
                            option.label,
                          ) ?? false)
                        : answers[question.id] === option.label
                    }
                    onChange={() =>
                      question.multiple
                        ? setMultipleAnswers((previous) => {
                            const selected = previous[question.id] ?? [];
                            return {
                              ...previous,
                              [question.id]: selected.includes(option.label)
                                ? selected.filter((v) => v !== option.label)
                                : [...selected, option.label],
                            };
                          })
                        : setAnswers((previous) => ({
                            ...previous,
                            [question.id]: option.label,
                          }))
                    }
                  />
                  <span>
                    <strong>{option.label}</strong>
                    <small>{option.description}</small>
                  </span>
                </label>
              ))}
              <input
                aria-label={tr("{0}，也可以直接回答", question.question)}
                type={question.secret ? "password" : "text"}
                autoComplete="off"
                value={answers[question.id] ?? ""}
                onChange={(event) =>
                  setAnswers((previous) => ({
                    ...previous,
                    [question.id]: event.target.value,
                  }))
                }
                placeholder={tr("也可以直接回答…")}
                required={
                  !question.multiple || !multipleAnswers[question.id]?.length
                }
              />
            </fieldset>
          ))}
          {fields?.map((field) => (
            <fieldset className="form-field" key={field.name}>
              <legend>
                {field.title}
                {field.required ? " *" : ""}
              </legend>
              {field.options &&
              (field.type === "array" || field.options.length <= 4) ? (
                <div className="form-choices">
                  {field.options.map((option) => (
                    <label key={JSON.stringify(option.value)}>
                      <input
                        type={field.type === "array" ? "checkbox" : "radio"}
                        name={field.name}
                        value={JSON.stringify(option.value)}
                        required={field.required && field.type !== "array"}
                      />
                      <span>
                        {option.label}
                        {option.description && (
                          <small className="field-hint">
                            {option.description}
                          </small>
                        )}
                      </span>
                    </label>
                  ))}
                </div>
              ) : field.options ? (
                <select
                  name={field.name}
                  required={field.required}
                  defaultValue=""
                >
                  <option value="" disabled>
                    {tr("请选择")}
                  </option>
                  {field.options.map((option) => (
                    <option
                      key={JSON.stringify(option.value)}
                      value={JSON.stringify(option.value)}
                    >
                      {option.description
                        ? option.label + " · " + option.description
                        : option.label}
                    </option>
                  ))}
                </select>
              ) : field.type === "boolean" ? (
                <label className="boolean-field">
                  <input type="checkbox" name={field.name} />
                  <span>{tr("是")}</span>
                </label>
              ) : (
                <input
                  name={field.name}
                  aria-label={field.title}
                  type={
                    ["number", "integer"].includes(field.type)
                      ? "number"
                      : field.format === "email"
                        ? "email"
                        : "text"
                  }
                  step={field.type === "number" ? "any" : undefined}
                  min={field.minimum}
                  max={field.maximum}
                  minLength={field.minLength}
                  maxLength={field.maxLength}
                  required={field.required}
                  autoComplete="off"
                />
              )}
              {field.description && (
                <small className="field-hint">{field.description}</small>
              )}
            </fieldset>
          ))}
          {error && <ErrorNotice error={error} role="alert" />}
          <div className="decision-actions">
            <button
              type="button"
              className="text-button"
              disabled={busy}
              onClick={() =>
                onAnswer({
                  decision: prompt.kind === "input" ? "cancel" : "decline",
                })
              }
            >
              {tr("暂不提供")}
            </button>
            <button
              className="ui-button ui-button--primary"
              disabled={busy || fields === null}
            >
              {tr("确认并继续")}
              <Icon name="chevron" />
            </button>
          </div>
        </form>
      ) : (
        <>
          {(positive.length > 1 ||
            (positive.length === 1 && positive[0].kind !== "once")) && (
            <fieldset className="approval-scope">
              <legend>{tr("许可范围")}</legend>
              {positive.map((option) => (
                <label key={option.key}>
                  <input
                    type="radio"
                    name={`approval-${prompt.id}`}
                    checked={selected === option.key}
                    onChange={() => setSelected(option.key)}
                  />
                  <span>
                    <strong>{tr(option.label)}</strong>
                    <small>{tr(option.detail)}</small>
                  </span>
                </label>
              ))}
            </fieldset>
          )}
          <div className="decision-actions">
            <button
              className="text-button"
              disabled={busy || (!!prompt.choices && !deny)}
              onClick={() =>
                onAnswer(
                  deny ? { decisionKey: deny.key } : { decision: "decline" },
                )
              }
            >
              {deny?.label ? tr(deny.label) : tr("不允许")}
            </button>
            {(positive.length > 0 || !prompt.choices) && (
              <button
                className="ui-button ui-button--primary"
                disabled={busy || (!!prompt.choices && !choice)}
                onClick={() =>
                  onAnswer(
                    prompt.choices
                      ? { decisionKey: choice!.key }
                      : { decision: "accept" },
                  )
                }
              >
                {prompt.url
                  ? tr("已完成，继续")
                  : ((choice?.label ? tr(choice.label) : undefined) ??
                    (prompt.kind === "permissions"
                      ? tr("允许本轮使用")
                      : tr("允许这一次")))}
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}
