import { useMemo } from "react";
import { presentError } from "../../../packages/contracts/src/error-presentation.ts";
import { useLocale, useT } from "./localization.tsx";

export function ErrorNotice({
  error,
  detail,
  fallback,
  className,
  id,
  role,
}: {
  error?: string | null;
  detail?: string;
  fallback?: string;
  className?: string;
  id?: string;
  role?: "alert" | "status";
}) {
  const locale = useLocale();
  const tr = useT();
  const issue = useMemo(
    () => presentError(error, locale, { detail, fallback }),
    [error, locale, detail, fallback],
  );
  if (!issue.text) return null;
  return (
    <div
      className={className ? "error-notice " + className : "error-notice"}
      id={id}
    >
      <p className="error-notice-text" role={role}>
        {issue.text}
      </p>
      {issue.detail && (
        <details className="error-diagnostic" key={issue.detail}>
          <summary>{tr("原始错误")}</summary>
          <pre tabIndex={0} translate="no">
            {issue.detail}
          </pre>
        </details>
      )}
    </div>
  );
}
