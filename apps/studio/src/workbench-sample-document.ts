import type { ResourceView } from "../../../packages/contracts/src/contracts.ts";
import {
  workbenchSampleMaterialKey,
  type WorkbenchSampleMaterial,
} from "../../../packages/contracts/src/workbenches.ts";
import type { PreviewDocument } from "./PreviewPanel.tsx";
import { attachmentName } from "./attachment-paths.ts";

type PendingSample = Extract<PreviewDocument, { kind: "notice" }>;

function identity(material: WorkbenchSampleMaterial) {
  return {
    sampleFile: true,
    path: "selfme-sample:" + workbenchSampleMaterialKey(material),
    filePath: material.path,
    title: attachmentName(material.path),
  };
}
export function pendingSample(
  material: WorkbenchSampleMaterial,
): PendingSample {
  return { ...identity(material), kind: "notice", request: Symbol() };
}
export function sampleDocument(
  material: WorkbenchSampleMaterial,
  resource: ResourceView,
): PreviewDocument {
  const sample = identity(material);
  if (
    resource.kind === "markdown" ||
    resource.kind === "text" ||
    resource.kind === "asset" ||
    resource.kind === "archive"
  )
    return { ...resource, ...sample };
  return { kind: "notice", ...sample, message: "此文件类型暂不支持预览。" };
}

/** An obsolete read cannot reopen a closed tab or replace a newer version of that file. */
export function finishSample(
  tabs: (PreviewDocument & { projectId?: string })[],
  pending: PendingSample,
  document: PreviewDocument,
) {
  return tabs.map((tab) =>
    tab.kind === "notice" && tab.request === pending.request
      ? {
          ...document,
          projectId: tab.projectId,
          projectRoots: tab.projectRoots,
        }
      : tab,
  );
}
