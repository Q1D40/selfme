import { useState, useRef } from "react";
import { useLocale, useT } from "./localization.tsx";
import type { RendererCommand } from "../../../packages/contracts/src/contracts.ts";
import type {
  ComputerPermission,
  ComputerUseView,
} from "../../../packages/contracts/src/computer-use.ts";

type PermissionStatus = Pick<
  ComputerUseView,
  "permissions" | "screenLocked" | "askingPermission"
>;
type Command = (value: RendererCommand) => Promise<unknown>;
export const labels = { screen: "屏幕录制", input: "辅助功能" } as const;
export const permissionState = {
  checking: "正在检查…",
  granted: "已开启",
  required: "需要授权",
  unavailable: "暂不可用",
} as const;

export function useDesktopCommand(command: Command, view?: PermissionStatus) {
  const lock = useRef(false);
  const [pending, setPending] = useState(false);
  const [failure, setFailure] = useState<{
    message: string;
    permission?: ComputerPermission;
  }>();
  async function send(value: RendererCommand) {
    if (lock.current) return;
    lock.current = true;
    setPending(true);
    setFailure(undefined);
    try {
      await command(value);
    } catch (cause) {
      setFailure({
        message: cause instanceof Error ? cause.message : String(cause),
        permission:
          value.type === "computer.permissions.request"
            ? value.permission
            : undefined,
      });
    } finally {
      lock.current = false;
      setPending(false);
    }
  }
  const error =
    failure?.permission && view?.permissions[failure.permission] === "granted"
      ? undefined
      : failure?.message;
  return { pending, error, send };
}

export function DesktopPermissionButton({
  view,
  permission,
  pending,
  send,
  className,
}: {
  view: PermissionStatus;
  permission: ComputerPermission;
  pending: boolean;
  send: Command;
  className: string;
}) {
  const tr = useT();
  const locale = useLocale();
  const asking = view.askingPermission === permission;
  const label = asking ? tr("正在开启…") : locale === "en" ? "Enable" : "开启";
  return (
    <button
      type="button"
      className={className}
      disabled={pending || view.screenLocked || !!view.askingPermission}
      aria-busy={asking}
      aria-label={label + " · " + tr(labels[permission])}
      onClick={() =>
        void send({ type: "computer.permissions.request", permission })
      }
    >
      {label}
    </button>
  );
}
