import assert from "node:assert/strict";
import {
  AGENT_TOOL_IDS,
  type AgentToolId,
} from "../packages/contracts/src/ui-services.ts";

export async function openAssistantTools(
  click: (selector: string) => Promise<unknown>,
) {
  await click('.activity-rail .rail-item[aria-label="SelfMe"]');
  await click('.activity-rail .rail-item[aria-label="设置"]');
  await click('[data-settings-section="tools"]');
  await click('[data-assistant-cli] button[aria-haspopup="listbox"]');
}

export async function selectAssistantTool(
  tool: AgentToolId,
  click: (selector: string) => Promise<unknown>,
  evaluate: <T>(expression: string) => Promise<T>,
  wait: (expression: string) => Promise<unknown>,
) {
  await openAssistantTools(click);
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.app-settings-popup [role=option]').length",
    ),
    AGENT_TOOL_IDS.length,
  );
  await click(`.app-settings-popup [data-option-value="${tool}"]`);
  await wait(
    `window.selfme.send({type:'snapshot'}).then(reply=>reply.ok&&reply.value.snapshot.selectedTool===${JSON.stringify(tool)})`,
  );
  await click('.activity-rail .rail-item[aria-label="SelfMe"]');
}
