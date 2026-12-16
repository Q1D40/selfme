import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";
import { ErrorNotice } from "./ErrorNotice.tsx";

export function ResourcePreviewNotice({
  message,
  onOpen,
  label = "用系统应用打开",
  icon = "external",
  folder,
  inline = false,
}: {
  message?: string;
  onOpen?: () => void;
  label?: string;
  icon?: DesignIconName;
  folder?: boolean;
  inline?: boolean;
}) {
  const tr = useT();
  return (
    <div
      className={
        inline
          ? "resource-preview-notice resource-preview-notice--inline"
          : "resource-preview-notice"
      }
      role="status"
    >
      <span className="resource-notice-mark">
        {message ? (
          <DesignIcon
            name={folder ? "folder-open" : inline ? "info" : "alert-circle"}
          />
        ) : (
          <span className="ui-spinner" />
        )}
      </span>
      {folder ? (
        <p>{tr("文件夹")}</p>
      ) : message ? (
        <ErrorNotice
          error={message}
          fallback={
            inline
              ? "未能预览此文件。"
              : "未能预览此文件。可以使用系统应用打开。"
          }
        />
      ) : (
        <p>{tr("正在读取文件…")}</p>
      )}
      {message && onOpen && (
        <button
          type="button"
          className="ui-button ui-button--ghost"
          onClick={onOpen}
        >
          <DesignIcon name={icon} />
          {tr(label)}
        </button>
      )}
    </div>
  );
}
