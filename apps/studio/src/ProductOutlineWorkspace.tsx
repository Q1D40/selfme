import { useT, useLocale } from "./localization.tsx";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { Project } from "../../../packages/contracts/src/contracts.ts";
import {
  outlineReviewStatus,
  outlineFeatures,
  type OutlineContext,
  type OutlineEvidence,
  type OutlineFeature,
  type OutlineReference,
  type ProjectOutlineView,
} from "../../../packages/contracts/src/product-outline.ts";
import "./design-product-outline-view.js";
import "./design-path-display.js";
import { OutlineRenderQueue } from "./outline-render-queue.ts";
import { improvementFindings } from "./product-improvement-bindings.ts";
import { DesignIcon } from "./DesignIcon.tsx";

type ReadingState = {
  openIds: Set<string>;
  selectedId: string;
  query: string;
  scroll: number;
};
type OutlineHandlers = {
  refresh: () => void;
  cancel?: () => void;
  discuss: (featureId: string, action: OutlineContext["action"]) => void;
  reference: (reference: OutlineReference) => void;
  openCode: (evidence: OutlineEvidence, feature: OutlineFeature) => void;
  select: (featureId: string) => void;
  finding: (findingId: string, action: "source" | "discuss") => void;
  source: (source: { runId: string; itemId: string }) => void;
};
type OutlineBrowser = Window & {
  SelfMeUI?: { icon?: (name: string) => SVGSVGElement; [key: string]: unknown };
  SelfMeProductOutline?: { reviewStatus: (feature: OutlineFeature) => string };
  SelfMeProductOutlineView?: {
    updateProgress: (root: HTMLElement, now?: number) => void;
    updateActivity: (
      root: HTMLElement,
      job: ProjectOutlineView["job"],
      canRefresh: boolean,
    ) => void;
    render: (
      view: unknown,
      handlers: Partial<OutlineHandlers>,
      state: ReadingState,
    ) => HTMLElement;
  };
};
const browser =
  typeof window !== "undefined" ? (window as OutlineBrowser) : undefined;
const sourceVersions = new WeakMap<object, string>();

/** The same sprite, dimensions and presentation used by the React icon component. */
function icon(name: string) {
  const symbol = document.getElementById(`i-${name}`);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "ui-icon");
  svg.setAttribute("viewBox", symbol?.getAttribute("viewBox") ?? "0 0 24 24");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  const use = document.createElementNS(svg.namespaceURI, "use");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}
if (browser) {
  browser.SelfMeUI = {
    ...browser.SelfMeUI,
    icon,
    toast:
      browser.SelfMeUI?.toast ??
      ((message: string, type?: string) =>
        window.dispatchEvent(
          new CustomEvent("selfme:code-preview-notice", {
            detail: { message, type },
          }),
        )),
  };
  browser.SelfMeProductOutline = {
    reviewStatus: (feature) =>
      outlineReviewStatus(feature, sourceVersions.get(feature) ?? ""),
  };
}

/** Canonical workbench markup and styles, backed by durable project-level records. */
export function ProductOutlineWorkspace({
  project,
  outline,
  automatic,
  loading,
  error,
  disabled,
  selectedFeatureId,
  onRefresh,
  onCancel,
  onDiscuss,
  onOpenReference,
  onOpenCode,
  onFinding,
  onEvidenceSource,
  onReturn,
}: {
  project?: Project;
  outline?: ProjectOutlineView;
  automatic?: boolean;
  loading?: boolean;
  error?: string;
  disabled?: boolean;
  selectedFeatureId?: string;
  onRefresh: () => void;
  onCancel: () => void;
  onDiscuss: OutlineHandlers["discuss"];
  onOpenReference: (reference: OutlineReference) => void;
  onOpenCode: OutlineHandlers["openCode"];
  onFinding?: OutlineHandlers["finding"];
  onEvidenceSource?: OutlineHandlers["source"];
  onReturn?: () => void;
}) {
  const tr = useT();
  const locale = useLocale();
  const kind = outline?.snapshot?.kind;
  const title = tr(
    kind
      ? {
          recap: "工作回顾",
          document: "文档结构",
          design: "设计脉络",
          mixed: "成果与记录",
        }[kind]
      : "功能大纲",
  );
  const body = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const states = useRef(new Map<string, ReadingState>());
  const previousOwner = useRef("");
  const handlers = useRef({
    onRefresh,
    onCancel,
    onDiscuss,
    onOpenReference,
    onOpenCode,
    onFinding,
    onEvidenceSource,
  });
  handlers.current = {
    onRefresh,
    onCancel,
    onDiscuss,
    onOpenReference,
    onOpenCode,
    onFinding,
    onEvidenceSource,
  };
  const previousSelection = useRef("");
  const renderQueue = useRef(new OutlineRenderQueue());
  const compositionFrame = useRef<number | null>(null);
  useLayoutEffect(() => {
    const host = body.current;
    if (!host) return;
    const prior = previousOwner.current;
    if (prior) {
      const saved = states.current.get(prior);
      if (saved) saved.scroll = host.scrollTop;
    }
    previousOwner.current = project?.id ?? "";
    if (!project || prior !== project.id) {
      renderQueue.current.reset();
      if (compositionFrame.current !== null)
        cancelAnimationFrame(compositionFrame.current);
      compositionFrame.current = null;
    }
    if (!project) return;
    let reading = states.current.get(project.id);
    if (!reading) {
      reading = { openIds: new Set(), selectedId: "", query: "", scroll: 0 };
      states.current.set(project.id, reading);
    }
    const selectionKey = `${project.id}:${selectedFeatureId ?? ""}`;
    if (
      selectedFeatureId &&
      (prior !== project.id || previousSelection.current !== selectionKey)
    ) {
      reading.selectedId = selectedFeatureId;
      reading.openIds.add(selectedFeatureId);
      reading.query = "";
    }
    previousSelection.current = selectionKey;
    const discoveries = improvementFindings(project, outline),
      known = outlineFeatures(outline?.snapshot ?? null);
    const view = {
      ...outline?.snapshot,
      automatic,
      translate: tr,
      locale,
      groups: outline?.snapshot?.groups.map((group) => ({
        ...group,
        features: group.features.map((feature) => ({
          ...feature,
          findings: discoveries.filter((finding) =>
            finding.featureIds.includes(feature.id),
          ),
          checks: feature.checks.map((check) => ({
            ...check,
            source: check.evidence.find((evidence) => evidence.runId),
          })),
        })),
      })),
      findings: discoveries.filter(
        (finding) =>
          !known.some((feature) => finding.featureIds.includes(feature.id)),
      ),
      status: error ? "failed" : (outline?.status ?? "empty"),
      revision: outline?.revision ?? 0,
      currentVersion: outline?.currentVersion ?? "",
      changes: outline?.changes ?? [],
      error: error || outline?.error || "",
      job: outline?.job,
      readOnly: !!project.archivedAt,
      canRefresh: !loading && !disabled,
      projectRoots: project.directories?.length
        ? project.directories
        : project.path
          ? [project.path]
          : [],
    };
    const renderer = browser?.SelfMeProductOutlineView;
    if (!renderer) return;
    const signature = JSON.stringify([
      project.id,
      title,
      automatic,
      view.projectRoots,
      view.readOnly,
      view.status,
      view.revision,
      view.currentVersion,
      outline?.snapshot?.sourceVersion,
      outline?.snapshot?.checkedAt,
      outline?.snapshot === null,
      view.changes,
      view.error,
      !!disabled,
      discoveries,
      outline?.job?.id,
      selectionKey,
    ]);
    const renderContent = () => {
      const active = document.activeElement;
      const focused =
        active instanceof HTMLElement && host.contains(active) ? active : null;
      const row = focused?.closest<HTMLElement>("[data-feature-outline-id]");
      const disclosure = focused?.closest<HTMLElement>(
        "[data-outline-disclosure]",
      );
      const focus = focused && {
        tag: focused.tagName.toLowerCase(),
        feature: row?.dataset.featureOutlineId,
        disclosure: disclosure?.dataset.outlineDisclosure,
        action: focused.dataset.outlineAction,
        label: focused.getAttribute("aria-label") || focused.textContent,
        selection:
          focused instanceof HTMLInputElement
            ? [focused.selectionStart, focused.selectionEnd]
            : null,
      };
      for (const feature of view.groups?.flatMap((group) => group.features) ??
        [])
        sourceVersions.set(feature, outline?.currentVersion ?? "");
      host.replaceChildren(
        renderer.render(
          view,
          {
            refresh: () => handlers.current.onRefresh(),
            ...(outline?.job && !disabled
              ? { cancel: () => handlers.current.onCancel() }
              : {}),
            ...(!disabled
              ? {
                  discuss: (id: string, action: OutlineContext["action"]) =>
                    handlers.current.onDiscuss(id, action),
                  reference: (reference: OutlineReference) =>
                    handlers.current.onOpenReference(reference),
                  finding: (id: string, action: "source" | "discuss") =>
                    handlers.current.onFinding?.(id, action),
                  source: (source: { runId: string; itemId: string }) =>
                    handlers.current.onEvidenceSource?.(source),
                  openCode: (
                    evidence: OutlineEvidence,
                    feature: OutlineFeature,
                  ) => handlers.current.onOpenCode(evidence, feature),
                }
              : {}),
            select: (id) => {
              reading.selectedId = id;
            },
          },
          reading,
        ),
      );
      host.scrollTop = reading.scroll;
      if (selectedFeatureId && prior !== project.id) {
        host
          .querySelector<HTMLElement>(
            `[data-feature-outline-id="${CSS.escape(selectedFeatureId)}"]`,
          )
          ?.scrollIntoView({ block: "nearest" });
      }
      if (prior !== project.id) heading.current?.focus({ preventScroll: true });
      else if (focus) {
        const scope =
          (focus.feature &&
            host.querySelector<HTMLElement>(
              `[data-feature-outline-id="${CSS.escape(focus.feature)}"]`,
            )) ||
          host;
        let target: HTMLElement | null | undefined;
        if (focus.tag === "input") target = host.querySelector("input");
        else if (focus.tag === "summary")
          target = focus.disclosure
            ? scope.querySelector<HTMLElement>(
                `[data-outline-disclosure="${CSS.escape(focus.disclosure)}"] > summary`,
              )
            : scope.querySelector("summary");
        else
          target = [
            ...scope.querySelectorAll<HTMLButtonElement>("button"),
          ].find(
            (candidate) =>
              !candidate.disabled &&
              (focus.action
                ? candidate.dataset.outlineAction === focus.action
                : (candidate.getAttribute("aria-label") ||
                    candidate.textContent) === focus.label),
          );
        const restored =
          target ||
          scope.querySelector<HTMLElement>("summary") ||
          host.querySelector<HTMLElement>("input") ||
          heading.current;
        restored?.focus({ preventScroll: true });
        if (restored instanceof HTMLInputElement && focus.selection)
          restored.setSelectionRange(focus.selection[0], focus.selection[1]);
      }
    };
    renderQueue.current.request(signature, renderContent, () => {
      renderer.updateActivity(host, outline?.job, view.canRefresh);
    });
  }, [
    tr,
    locale,
    title,
    automatic,
    project?.id,
    project?.experience,
    project?.archivedAt,
    outline,
    loading,
    error,
    disabled,
    selectedFeatureId,
  ]);
  useEffect(() => {
    if (!project || outline?.status !== "updating") return;
    const timer = window.setInterval(() => {
      if (body.current)
        browser?.SelfMeProductOutlineView?.updateProgress(body.current);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [project?.id, outline?.status, outline?.job?.id]);
  useEffect(
    () => () => {
      if (compositionFrame.current !== null)
        cancelAnimationFrame(compositionFrame.current);
      renderQueue.current.reset();
    },
    [],
  );
  return (
    <section
      id="product-outline-workspace"
      className="product-outline-workspace"
      hidden={!project}
      role="region"
      aria-labelledby="product-outline-project product-outline-title"
      aria-busy={loading || outline?.status === "updating"}
    >
      <header className="product-outline-workspace-header">
        {onReturn && (
          <button
            type="button"
            className="ui-icon-button product-outline-back"
            id="product-outline-back"
            aria-label={tr("返回对话")}
            data-tooltip={tr("返回对话")}
            onClick={onReturn}
          >
            <DesignIcon name="arrow-left" />
          </button>
        )}
        <div>
          <h2
            id="product-outline-project"
            ref={heading}
            tabIndex={-1}
            title={project?.name}
          >
            {project?.name}
          </h2>
          <span id="product-outline-title">{title}</span>
        </div>
      </header>
      <div
        id="product-outline-body"
        ref={body}
        onCompositionStart={(event) => {
          if (!(event.target instanceof HTMLInputElement)) return;
          if (compositionFrame.current !== null)
            cancelAnimationFrame(compositionFrame.current);
          compositionFrame.current = null;
          renderQueue.current.beginComposition();
        }}
        onCompositionEnd={(event) => {
          if (!(event.target instanceof HTMLInputElement)) return;
          const input = event.target;
          if (compositionFrame.current !== null)
            cancelAnimationFrame(compositionFrame.current);
          compositionFrame.current = requestAnimationFrame(() => {
            compositionFrame.current = null;
            const reading = project && states.current.get(project.id);
            if (reading && body.current?.contains(input))
              reading.query = input.value;
            renderQueue.current.finishComposition();
          });
        }}
        onScroll={(event) => {
          const reading = project && states.current.get(project.id);
          if (reading) reading.scroll = event.currentTarget.scrollTop;
        }}
      />
    </section>
  );
}
