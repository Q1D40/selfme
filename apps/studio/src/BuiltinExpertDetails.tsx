import type { ReactNode } from "react";
import {
  expertCardSummary,
  expertInstructions,
  roleDisplayName,
  type AgentRole,
} from "../../../packages/contracts/src/agent-roles.ts";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT, useLocale } from "./localization.tsx";

export function BuiltinExpertDetails({
  role,
  bindingSaved,
  toolLabel,
  toolPicker,
}: {
  role: AgentRole;
  bindingSaved: boolean;
  toolLabel: string;
  toolPicker: ReactNode;
}) {
  const locale = useLocale();
  const tr = useT();
  return (
    <div className="expert-profile-body">
      <dl className="expert-profile-fields">
        <div>
          <dt className="ui-label">{tr("名称")}</dt>
          <dd className="expert-profile-name">{roleDisplayName(role, tr)}</dd>
        </div>
        <div>
          <dt className="ui-label">{tr("专家职责")}</dt>
          <dd>{tr(expertCardSummary(role))}</dd>
        </div>
      </dl>
      <details className="expert-instructions" data-expert-instructions>
        <summary className="ui-label">
          {tr("工作指令")}
          <DesignIcon name="chevron-right" />
        </summary>
        <div data-instruction-text dir="auto" translate="no">
          {expertInstructions(role, locale)}
        </div>
      </details>
      <div className="expert-profile-tools role-editor-tool">
        <span className="expert-cli-label">
          <span className="ui-label">{toolLabel}</span>
          {bindingSaved && (
            <span className="expert-save-status" role="status">
              <DesignIcon name="check" />
              {tr("已保存")}
            </span>
          )}
        </span>
        {toolPicker}
      </div>
    </div>
  );
}
