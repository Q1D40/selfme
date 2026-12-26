import { createContext, useContext, useId, useMemo, useState } from "react";
import {
  brokenUses,
  catalogUses,
  type CatalogTarget,
  type CatalogUse,
} from "../../../packages/contracts/src/catalog-usage.ts";
import type { Snapshot } from "../../../packages/contracts/src/contracts.ts";
import type { Confirmation } from "./OrganizationDialogs.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import { useLocale, useT } from "./localization.tsx";
import "./catalog-usage.css";

export const CatalogUsageContext = createContext<{
  snapshot: Snapshot;
  open: (use: CatalogUse) => void;
  confirm: (request: Confirmation) => Promise<boolean>;
} | null>(null);

export function useCatalogUsage(
  kind: CatalogTarget["kind"],
  id?: string,
  toolOnly = false,
) {
  const context = useContext(CatalogUsageContext);
  const snapshot = context?.snapshot;
  return useMemo(() => {
    if (!id || !snapshot) return;
    const uses = catalogUses(snapshot, { kind, id, toolOnly });
    if (!uses.length) return;
    return { kind, id, uses, toolOnly };
  }, [id, kind, toolOnly, snapshot]);
}

type Usage = ReturnType<typeof useCatalogUsage>;

export function pluginRemovalImpact(
  usage: Usage,
  retained?: ReadonlySet<string>,
) {
  if (!usage || usage.kind !== "plugin") return;
  const uses = brokenUses(usage.uses, usage.id, retained);
  return uses.length ? { ...usage, uses } : undefined;
}

type Translate = ReturnType<typeof useT>;
export function usageCounts(
  uses: CatalogUse[],
  tr: Translate,
  separator: string,
) {
  const counts = { workbench: 0, plugin: 0, conversation: 0 };
  for (const use of uses) counts[use.kind]++;
  return [
    counts.workbench &&
      tr(
        counts.workbench === 1 ? "1 个工作台" : "{0} 个工作台",
        counts.workbench,
      ),
    counts.plugin &&
      tr(counts.plugin === 1 ? "1 个插件" : "{0} 个插件", counts.plugin),
    counts.conversation &&
      tr(
        counts.conversation === 1 ? "1 段对话" : "{0} 段对话",
        counts.conversation,
      ),
  ]
    .filter(Boolean)
    .join(separator);
}

const icons = {
  plugin: "extension",
  workbench: "workbench",
  conversation: "message",
} as const;

export function CatalogUsageNotice({
  usage,
  blocked = false,
  dirty,
  onLeave,
  busy,
}: {
  usage: Usage;
  blocked?: boolean;
  dirty?: boolean;
  onLeave?: () => void;
  busy?: boolean;
}) {
  const context = useContext(CatalogUsageContext);
  const tr = useT(),
    locale = useLocale(),
    id = useId();
  const [expanded, setExpanded] = useState(false);
  if (!usage || !context) return null;
  const { kind, uses } = usage;
  const { snapshot } = context;
  const separator = locale === "en" ? ", " : "、";
  const labels =
    locale === "en"
      ? { workbench: "Workbench", plugin: "Plugin", conversation: "Chat" }
      : {
          workbench: tr("工作台"),
          plugin: tr("插件"),
          conversation: tr("对话"),
        };
  const counts = usageCounts(uses, tr, separator);
  const entries = new Map(
    snapshot.capabilities?.entries.map((item) => [item.id, item]),
  );
  const childNames = (items: CatalogUse[]) =>
    kind === "plugin"
      ? [...new Set(items.flatMap((item) => item.references))].flatMap(
          (key) => {
            const member = entries.get(key);
            return member?.packageId === usage.id ? [member.name] : [];
          },
        )
      : [];
  const affected = blocked ? childNames(uses) : [];
  const title = blocked
    ? affected.length === 1
      ? tr("「{0}」仍被引用，暂不能移除", affected[0])
      : tr("{0}仍在引用，暂不能移除", counts)
    : kind === "workbench"
      ? tr("{0}会保留原有流程", counts)
      : tr("已被 {0} 引用", counts);
  const detail = blocked
    ? tr(
        uses.some((use) => use.task)
          ? "请先处理下方的引用，等待相关任务完成或结束。"
          : uses.some((use) => use.kind === "conversation")
            ? "请先移除或替换下方的引用。对话中可切换或停用工作台。"
            : "请先在下列位置移除或替换引用。",
      )
    : kind === "workbench"
      ? tr(
          "新流程在下次选用工作台时生效。已有对话的技能和专家仍按各自的设置更新。",
        )
      : kind === "expert"
        ? locale === "en"
          ? "Changes apply to the next task. Names and settings chosen for individual chats stay the same."
          : "下次分配任务时使用新设置。对话中单独设置的名称和执行配置保持不变。"
        : kind === "plugin"
          ? tr("下次使用时按新的插件配置执行。调整技能引用会保留原技能。")
          : tr("下次读取时使用更新后的技能，已读取的内容保持不变。");
  const show = blocked || expanded;
  async function visit(use: CatalogUse) {
    if (!context || busy) return;
    if (
      dirty &&
      !(await context.confirm({
        title: "放弃未保存的修改？",
        description: "本次填写不会保存。",
        confirm: "放弃并前往",
        cancel: "继续编辑",
        danger: true,
      }))
    )
      return;
    onLeave?.();
    context.open(use);
  }
  return (
    <section
      className="catalog-usage"
      data-blocked={blocked || undefined}
      aria-label={tr("引用情况")}
    >
      <div className="catalog-usage-header">
        <DesignIcon name={blocked ? "alert-circle" : "link"} />
        <span role={blocked ? "alert" : undefined} title={title}>
          {title}
        </span>
        {!blocked && (
          <button
            type="button"
            className="workbench-add-link"
            aria-expanded={show}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
          >
            {tr(expanded ? "收起" : "查看")}
            <DesignIcon name={expanded ? "chevron-up" : "chevron-down"} />
          </button>
        )}
      </div>
      <div id={id} hidden={!show} className="catalog-usage-detail">
        <p>{detail}</p>
        {show &&
          uses.map((use) => {
            const chat =
              use.kind === "conversation" &&
              snapshot.conversations.find((item) => item.id === use.id);
            const project =
              chat &&
              snapshot.projects.find((item) => item.id === chat.projectId);
            const meta = [
              labels[use.kind],
              project && project.name,
              use.task && tr("任务未结束"),
              (use.archived || (project && project.archivedAt)) && tr("已归档"),
              childNames([use]).join(separator),
            ]
              .filter(Boolean)
              .join(" · ");
            return (
              <button
                type="button"
                key={use.kind + use.id}
                disabled={busy}
                onClick={() => void visit(use)}
                data-catalog-use={use.kind}
                title={use.name + " · " + meta}
              >
                <DesignIcon name={icons[use.kind]} />
                <span>{use.name}</span>
                <span>{meta}</span>
                <DesignIcon name="chevron-right" />
              </button>
            );
          })}
      </div>
    </section>
  );
}
