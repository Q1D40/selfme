import type { ComposerReferenceSource } from "../../../packages/contracts/src/composer-references.ts";
import { deliveryReference } from "./composer-sources.ts";
import { ErrorNotice } from "./ErrorNotice.tsx";
import { useT } from "./localization.tsx";
import { Fragment, useEffect, useRef, useState } from "react";
import type {
  PreviewService,
  RunView,
  WorkItem,
} from "../../../packages/contracts/src/contracts.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { ActivityDisclosure, ActivityFiles } from "./ConversationActivity.tsx";
import {
  activityFileIndex,
  type ActivityFile,
} from "./conversation-activity-model.ts";
import {
  canonicalDeliveries,
  isExperienceTarget,
  type DeliveryArtifact,
} from "./delivery-bindings.ts";
import { ExperienceEntry, type ExperienceMode } from "./ExperienceView.tsx";
import {
  copyResourceText,
  localResourceActions,
  ResourceMenu,
  type RunFileAction,
} from "./ResourceMenu.tsx";
import {
  canOpenLocalResource,
  resourceAssetFormat,
  resourceExtension,
} from "../../../packages/contracts/src/resource-preview.ts";

function fileGlyph(path: string) {
  const format = resourceAssetFormat(path)?.[0];
  if (format === "image") return "image";
  if (format === "audio" || format === "video") return "play";
  const extension = resourceExtension(path);
  if (extension === "zip") return "archive";
  if (["csv", "tsv", "xlsx"].includes(extension)) return "grid";
  return "file";
}

export function ArtifactDelivery({
  conversationId,
  workId,
  artifacts,
  changes,
  verification,
  busy,
  readOnly,
  loadingChanges,
  changesError,
  onRetryChanges,
  onOpen,
  onFileAction,
  onQuote,
  quoteProjectId,
  onBrowserOpen,
  onNotice,
  onOutline,
  onServiceState,
  onPreviewFile,
  onPreviewDiff,
  onExperience,
  experienceDisabled = false,
  serviceOwners,
  experienceTargetIdentity,
}: {
  conversationId: string;
  workId?: string;
  artifacts: readonly DeliveryArtifact[];
  changes: readonly WorkItem[];
  verification?: RunView["deliveryVerification"];
  busy: boolean;
  readOnly: boolean;
  loadingChanges?: boolean;
  changesError?: string;
  onRetryChanges?: () => void;
  onOpen: (artifact: DeliveryArtifact) => Promise<void>;
  onFileAction?: RunFileAction;
  onQuote?: (source: ComposerReferenceSource) => void;
  quoteProjectId?: string;
  onBrowserOpen?: (url: string) => Promise<void>;
  onNotice?: (message: string, kind?: "error") => void;
  onOutline?: () => void;
  onServiceState: (
    service: PreviewService,
    state: "running" | "stopped",
  ) => Promise<void>;
  onPreviewFile: (file: ActivityFile, item: WorkItem) => void;
  onPreviewDiff: (file: ActivityFile, item: WorkItem) => void;
  onExperience?: (
    artifact: DeliveryArtifact,
    mode: ExperienceMode,
  ) => Promise<void>;
  experienceDisabled?: boolean;
  serviceOwners?: ReadonlyMap<string, string>;
  experienceTargetIdentity?: string;
}) {
  const tr = useT();
  const lock = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const files = activityFileIndex(changes);
  const canonical = canonicalDeliveries(artifacts);
  const hasApp = canonical.some((artifact) =>
    ["preview", "web"].includes(artifact.kind),
  );
  const documents = canonical.filter(
    (artifact) =>
      hasApp &&
      artifact.kind === "file" &&
      /\.(?:md|markdown)$/i.test(artifact.path ?? ""),
  );
  const deliveries = canonical.filter(
    (artifact) =>
      !documents.includes(artifact) &&
      !isExperienceTarget(artifact, experienceTargetIdentity),
  );
  const primaryLocal =
    !hasApp &&
    deliveries.find(
      (artifact) => artifact.kind === "file" || artifact.kind === "folder",
    );
  const seenServices = new Set<string>();
  const lifecycleArtifacts = canonical.filter((artifact) => {
    const service = artifact.previewService;
    if (
      !service ||
      seenServices.has(service.id) ||
      (serviceOwners &&
        serviceOwners.get(service.id) !== `${artifact.runId}/${artifact.id}`)
    )
      return false;
    seenServices.add(service.id);
    return true;
  });
  const identity = JSON.stringify([
    conversationId,
    ...(workId ? [[workId]] : artifacts.map((a) => [a.runId, a.id])),
  ]);
  async function act(operation: () => Promise<void>) {
    if (lock.current || busy) return;
    lock.current = true;
    setPending(true);
    setError("");
    try {
      await operation();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "操作未能完成，请重试。",
      );
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const disabled = busy || pending;
  function menu(artifact: DeliveryArtifact) {
    const local = artifact.path
      ? localResourceActions(
          artifact.path,
          artifact.kind === "folder" ? "folder" : "file",
          { kind: "artifact", runId: artifact.runId, artifactId: artifact.id },
          onFileAction,
          onNotice,
        )
      : [];
    if (onQuote && !readOnly)
      local.unshift({
        label: "引用到对话",
        icon: "link",
        run: () =>
          onQuote(deliveryReference(artifact, conversationId, quoteProjectId)),
      });
    if (artifact.kind === "web" && artifact.url) {
      const url = artifact.url;
      if (onBrowserOpen)
        local.push({
          label: "在浏览器打开",
          icon: "external",
          run: () => onBrowserOpen(url),
        });
      local.push({
        label: "复制网址",
        icon: "link",
        run: () => copyResourceText(url, onNotice),
      });
    }
    return (
      <ResourceMenu
        actions={local}
        disabled={disabled}
        onNotice={onNotice}
        target={artifact.title}
      />
    );
  }
  const checks = [
    verification?.passed ? tr("{0} 项核验通过", verification.passed) : "",
    verification?.failed ? tr("{0} 项核验未通过", verification.failed) : "",
  ].filter(Boolean);
  const hasDeliveryContent = !!(
    deliveries.length ||
    lifecycleArtifacts.length ||
    files.length ||
    loadingChanges ||
    changesError
  );
  const executionEnd =
    verification && (hasDeliveryContent || checks.length > 0) ? (
      <p className="activity-action-result">
        {tr("执行已结束")} · {checks.join(" · ") || tr("暂无独立核验")}
      </p>
    ) : null;
  if (!hasDeliveryContent && !documents.length && !executionEnd) return null;
  return (
    <>
      {hasDeliveryContent && (
        <section
          className={artifacts.length ? "activity-delivery" : undefined}
          aria-label={artifacts.length ? tr("本轮成果") : tr("本轮变更")}
        >
          {executionEnd}
          {deliveries.map((artifact) => {
            if (artifact.kind === "file" && artifact.path) {
              const extension = resourceExtension(artifact.path);
              return (
                <Fragment key={`${artifact.runId}/${artifact.id}`}>
                  <div className="activity-file-delivery">
                    <button
                      type="button"
                      className="collaboration-link activity-file-entry"
                      disabled={disabled}
                      aria-label={tr("查看文件 {0}", artifact.title)}
                      title={artifact.path}
                      onClick={() => void act(() => onOpen(artifact))}
                    >
                      <DesignIcon name={fileGlyph(artifact.path)} />
                      <strong>{artifact.title}</strong>
                      {extension &&
                        !artifact.title
                          .toLowerCase()
                          .endsWith("." + extension) && (
                          <span className="activity-file-kind">
                            {extension.toUpperCase()}
                          </span>
                        )}
                    </button>
                    {menu(artifact)}
                  </div>
                  {onExperience && primaryLocal === artifact && (
                    <ExperienceEntry
                      disabled={disabled || experienceDisabled}
                      readOnly={readOnly}
                      onStart={(mode) => onExperience(artifact, mode)}
                    />
                  )}
                </Fragment>
              );
            }
            const service = artifact.previewService;
            const needsStart =
              service && ["stopped", "failed"].includes(service.state);
            const canStart = needsStart && !readOnly;
            const label = canStart
              ? service.state === "failed"
                ? "重试打开"
                : "启动并打开"
              : artifact.kind === "preview"
                ? "打开应用"
                : artifact.kind === "web"
                  ? "打开网页"
                  : artifact.kind === "folder"
                    ? artifact.path &&
                      !canOpenLocalResource(artifact.path, "folder")
                      ? "在文件夹中显示"
                      : "打开文件夹"
                    : "查看文件";
            return (
              <Fragment key={`${artifact.runId}/${artifact.id}`}>
                <div className="activity-delivery-heading">
                  <DesignIcon
                    name={
                      artifact.kind === "folder"
                        ? "folder"
                        : artifact.kind === "file"
                          ? "file"
                          : "app-window"
                    }
                  />
                  <strong>{artifact.title}</strong>
                </div>
                <div className="activity-delivery-actions">
                  <button
                    type="button"
                    className={
                      "collaboration-link activity-link" +
                      (artifact.kind === "preview" || artifact.kind === "web"
                        ? " activity-delivery-primary"
                        : "")
                    }
                    disabled={disabled || (!!needsStart && readOnly)}
                    title={
                      needsStart && readOnly
                        ? tr("服务已停止，当前记录只读")
                        : (artifact.path ?? artifact.url ?? artifact.title)
                    }
                    onClick={() =>
                      void act(async () => {
                        if (canStart) await onServiceState(service, "running");
                        if (!mounted.current) return;
                        await onOpen(artifact);
                      })
                    }
                  >
                    <DesignIcon
                      name={
                        artifact.kind === "folder"
                          ? "folder"
                          : artifact.kind === "file"
                            ? "file"
                            : "eye"
                      }
                    />
                    <span>{tr(pending ? tr("正在处理…") : label)}</span>
                  </button>
                  {onOutline && ["preview", "web"].includes(artifact.kind) && (
                    <button
                      type="button"
                      className="collaboration-link activity-link"
                      onClick={onOutline}
                    >
                      <DesignIcon name="list" />
                      <span>{tr("了解功能")}</span>
                    </button>
                  )}
                  {menu(artifact)}
                </div>
                {onExperience &&
                  (primaryLocal === artifact ||
                    ["preview", "web"].includes(artifact.kind)) && (
                    <ExperienceEntry
                      disabled={disabled || experienceDisabled}
                      readOnly={readOnly}
                      onStart={(mode) => onExperience(artifact, mode)}
                    />
                  )}
              </Fragment>
            );
          })}
          {(!!files.length || loadingChanges || changesError) && (
            <ActivityDisclosure
              storageKey={identity + ":files"}
              className="activity-disclosure activity-delivery-files"
              label={
                loadingChanges || changesError
                  ? tr("本轮变更")
                  : tr("本轮变更 · {0} 个文件", files.length)
              }
            >
              {() => (
                <>
                  {loadingChanges ? (
                    <p className="activity-action-result">
                      {tr("正在读取变更记录…")}
                    </p>
                  ) : changesError ? (
                    <>
                      <ErrorNotice
                        error={changesError}
                        className="activity-action-result"
                        role="alert"
                      />
                      <button
                        type="button"
                        className="collaboration-link activity-link"
                        disabled={disabled}
                        onClick={onRetryChanges}
                      >
                        {tr("重新读取")}
                      </button>
                    </>
                  ) : (
                    files.map(({ file, item }) => (
                      <ActivityFiles
                        key={`${item.runId}/${item.id}/${file.path}`}
                        files={[file]}
                        item={item}
                        onPreviewFile={onPreviewFile}
                        onPreviewDiff={onPreviewDiff}
                      />
                    ))
                  )}
                </>
              )}
            </ActivityDisclosure>
          )}
          {lifecycleArtifacts.map((artifact) => {
            const service = artifact.previewService!;
            return (
              <div
                className="activity-service-actions"
                key={`${artifact.runId}/${artifact.id}:service`}
              >
                <ActivityDisclosure
                  storageKey={identity + ":service:" + service.id}
                  className="activity-disclosure activity-service-details"
                  serviceState={service.state}
                  label={tr(
                    "预览服务 · {0}",
                    {
                      running: tr("运行中"),
                      stopped: tr("已停止"),
                      failed: tr("不可用"),
                    }[service.state],
                  )}
                >
                  {() => (
                    <>
                      <code className="activity-action-path">
                        {service.url}
                      </code>
                      <span className="activity-service-owner">
                        {tr("由 SelfMe 启动")}
                      </span>
                      {!readOnly && (
                        <button
                          type="button"
                          className="collaboration-link activity-link"
                          disabled={disabled}
                          onClick={() =>
                            void act(() =>
                              onServiceState(
                                service,
                                service.state === "running"
                                  ? "stopped"
                                  : "running",
                              ),
                            )
                          }
                        >
                          <DesignIcon
                            name={
                              service.state === "running" ? "square" : "play"
                            }
                          />
                          <span>
                            {service.state === "running"
                              ? tr("停止服务")
                              : tr("启动服务")}
                          </span>
                        </button>
                      )}
                    </>
                  )}
                </ActivityDisclosure>
              </div>
            );
          })}
          {error && (
            <ErrorNotice
              error={error}
              className="activity-action-result"
              role="alert"
            />
          )}
        </section>
      )}
      {!hasDeliveryContent && executionEnd}
      {!!documents.length && (
        <div className="activity-document-links">
          {documents.map((artifact) => (
            <div
              className="activity-document-action"
              key={`${artifact.runId}/${artifact.id}`}
            >
              <button
                type="button"
                className="collaboration-link activity-link"
                disabled={disabled}
                title={artifact.path ?? artifact.title}
                onClick={() => void act(() => onOpen(artifact))}
              >
                <DesignIcon name="file" />
                <span>{artifact.title}</span>
              </button>
              {menu(artifact)}
            </div>
          ))}
        </div>
      )}
    </>
  );
}
