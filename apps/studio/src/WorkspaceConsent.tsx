import { useT } from "./localization.tsx";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  DesktopAPI,
  WorkspaceTrustRequest,
} from "../../../packages/contracts/src/contracts.ts";
import { createWorkspaceConsentClient } from "../../../packages/contracts/src/workspace-consent-client.ts";
import { OrganizationModal } from "./OrganizationDialogs.tsx";
import { DesignIcon } from "./DesignIcon.tsx";
import "./workspace-consent.css";

export function useWorkspaceConsent(client: DesktopAPI) {
  const tr = useT();
  type Request = {
    value: WorkspaceTrustRequest;
    resolve: (yes: boolean) => void;
  };
  const queue = useRef<Request[]>([]);
  const [current, setCurrent] = useState<Request | null>(null);
  const ask = useCallback(
    (value: WorkspaceTrustRequest) =>
      new Promise<boolean>((resolve) => {
        const request = { value, resolve };
        queue.current.push(request);
        if (queue.current.length === 1) setCurrent(request);
      }),
    [],
  );
  const bridge = useMemo(
    () => createWorkspaceConsentClient(client, ask),
    [client, ask],
  );
  useEffect(
    () => () => {
      bridge.close();
      for (const request of queue.current) request.resolve(false);
      queue.current = [];
    },
    [bridge],
  );
  const settle = (yes: boolean) => {
    queue.current.shift()?.resolve(yes);
    setCurrent(queue.current[0] ?? null);
  };
  return {
    client: bridge.client,
    dialog: current && (
      <OrganizationModal
        title={tr("允许 Antigravity 使用这些目录？")}
        onClose={() => settle(false)}
        confirmation
      >
        <div className="workspace-consent" data-workspace-trust>
          <p>
            {tr(
              "Antigravity 将加载这些目录中的设置、指令和扩展。目录信任不代替后续的工具操作审批。",
            )}
          </p>
          <div className="workspace-consent-directories">
            {current.value.directories.map((directory) => (
              <div key={directory} className="workspace-consent-directory">
                <DesignIcon name="folder" className="ui-icon--small" />
                <div>
                  <span>
                    {directory === current.value.cwd
                      ? tr("工作目录")
                      : tr("关联目录")}
                  </span>
                  <code>{directory}</code>
                </div>
              </div>
            ))}
          </div>
          <p className="workspace-consent-note">
            {tr(
              "仅在本次 SelfMe 运行期间生效，不修改 Antigravity 的全局信任配置。",
            )}
          </p>
        </div>
        <footer className="ui-confirm-footer dialog-actions">
          <button
            className="ui-button"
            type="button"
            data-dialog-initial-focus
            onClick={() => settle(false)}
          >
            {tr("取消")}
          </button>
          <button
            className="ui-button ui-button--primary"
            type="button"
            onClick={() => settle(true)}
          >
            {tr("信任并继续")}
          </button>
        </footer>
      </OrganizationModal>
    ),
  };
}
