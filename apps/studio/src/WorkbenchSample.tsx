import { useId, useLayoutEffect, useRef, useState } from "react";
import {
  captureAppFocus,
  restoreAppFocus,
  type FocusReturnRecord,
} from "./focus-modality.ts";
import { pendingSample } from "./workbench-sample-document.ts";
import type { WorkbenchSampleMaterial } from "../../../packages/contracts/src/workbenches.ts";
import {
  PreviewPanel,
  type PreviewDocument,
  type PreviewPanelProps,
} from "./PreviewPanel.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";
import "./workbench-sample-preview.css";

export function useCatalogSamplePreview(
  read: (material: WorkbenchSampleMaterial) => Promise<PreviewDocument>,
  onFileAction?: PreviewPanelProps["onFileAction"],
) {
  const id = useId();
  const [document, setDocument] = useState<PreviewDocument>();
  const [actionError, setActionError] = useState("");
  const opener = useRef<FocusReturnRecord | null>(null);
  const panel = useRef<HTMLDivElement>(null);
  const request = useRef<symbol | undefined>(undefined);
  useLayoutEffect(() => {
    if (!document) return;
    const back = panel.current
      ?.closest("dialog")
      ?.querySelector<HTMLButtonElement>("[data-return-to-editor]");
    if (back) restoreAppFocus(opener.current, { target: back });
  }, [document?.path]);
  function close() {
    request.current = undefined;
    setDocument(undefined);
    requestAnimationFrame(() => restoreAppFocus(opener.current));
  }
  async function open(material: WorkbenchSampleMaterial) {
    opener.current = captureAppFocus();
    const pending = pendingSample(material);
    setActionError("");
    const token = Symbol();
    request.current = token;
    setDocument(pending);
    let result: PreviewDocument;
    try {
      result = await read(material);
    } catch (cause) {
      result = {
        ...pending,
        message: cause instanceof Error ? cause.message : String(cause),
      };
    }
    if (request.current === token) setDocument(result);
  }
  const activeRequest = request.current;
  const pane = document && (
    <div
      ref={panel}
      className="workbench-file-reader"
      data-workbench-file-reader
    >
      <PreviewPanel
        embedded
        panelId={id}
        tabs={[document]}
        activePath={document.path}
        maximized={false}
        onFileAction={onFileAction}
        onNotice={(message, kind) => {
          if (kind === "error" && request.current === activeRequest)
            setActionError(message);
        }}
        onFollowLink={() => {}}
        onCollapse={close}
        onToggleMaximize={() => {}}
        onSelect={() => {}}
        onClose={close}
      />
      {actionError && (
        <ErrorNotice error={actionError} className="ui-error" role="alert" />
      )}
    </div>
  );
  return { open, close, pane, title: document?.title };
}
