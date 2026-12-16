import { ErrorNotice } from "./ErrorNotice.tsx";
import { useRef, useState } from "react";
import type { BrowserView } from "../../../packages/contracts/src/browser.ts";
import type {
  RendererCommand,
  CommandResult,
} from "../../../packages/contracts/src/contracts.ts";
import { useT } from "./localization.tsx";
import { SettingSelect } from "./SettingSelect.tsx";

export function BrowserSettings({
  view,
  disabled,
  command,
}: {
  view?: BrowserView;
  disabled?: boolean;
  command(value: RendererCommand): Promise<CommandResult | null | undefined>;
}) {
  const tr = useT();
  const [pending, setPending] = useState(false),
    [error, setError] = useState("");
  const lock = useRef(false);
  const preference = view?.configuration.preference ?? "auto";
  const browsers = view?.browsers ?? ["chrome", "edge"];
  const selected =
    preference === "auto" && browsers.length === 1 ? browsers[0]! : preference;
  const options = [
    ...(browsers.length > 1 ? [{ value: "auto", label: tr("自动") }] : []),
    ...(["chrome", "edge"] as const)
      .filter((id) => browsers.includes(id) || preference === id)
      .map((id) => ({
        value: id,
        label: id === "chrome" ? "Google Chrome" : "Microsoft Edge",
        disabled: !browsers.includes(id),
      })),
    ...(!browsers.length && preference === "auto"
      ? [{ value: "auto", label: tr("未检测到可用浏览器"), disabled: true }]
      : []),
  ];
  return (
    <section
      className="settings-group browser-settings"
      aria-label={tr("浏览器设置")}
    >
      <div className="ui-group">
        <div className="ui-setting-row">
          <div>
            <span className="ui-setting-title">{tr("浏览器偏好")}</span>
            <p className="ui-hint">{tr("用于网页检查和打开页面。")}</p>
          </div>
          <SettingSelect
            label={tr("浏览器偏好")}
            value={selected}
            options={options}
            disabled={disabled || pending}
            onSelect={(value) => {
              if (lock.current || value === selected) return;
              lock.current = true;
              setPending(true);
              setError("");
              void command({
                type: "browser.preference",
                preference: value as "auto" | "chrome" | "edge",
                expectedRevision: view?.configuration.revision ?? 0,
              })
                .catch((cause: unknown) =>
                  setError(
                    cause instanceof Error ? cause.message : String(cause),
                  ),
                )
                .finally(() => {
                  lock.current = false;
                  setPending(false);
                });
            }}
          />
        </div>
      </div>
      {error && <ErrorNotice error={error} className="ui-error" role="alert" />}
    </section>
  );
}
