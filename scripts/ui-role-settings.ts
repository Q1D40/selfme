import assert from "node:assert/strict";
import type {
  CommandResult,
  RendererCommand,
  Snapshot,
} from "../packages/contracts/src/contracts.ts";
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
  await click('[data-role-config="assistant"]');
  await click('.role-config-panel [data-field="tool"]');
}

export type RoleSetting = "tool" | "model" | "effort" | "speed";
type Click = (selector: string) => Promise<unknown>;
type Wait = (expression: string) => Promise<unknown>;

export async function chooseRoleSetting(
  field: RoleSetting,
  value: string,
  click: Click,
  wait: Wait,
) {
  await click(`.role-config-panel [data-field="${field}"]`);
  // Some CLIs use JSON-encoded model IDs. Quote the entire data attribute.
  await click(
    `.role-config-options [data-option-value=${JSON.stringify(value)}]`,
  );
  await wait(
    "!!document.querySelector('.role-config-panel:not([aria-busy=true])')&&!document.querySelector('.role-config-options')",
  );
}

export async function selectAssistantTool(
  tool: AgentToolId,
  click: (selector: string) => Promise<unknown>,
  evaluate: <T>(expression: string) => Promise<T>,
  wait: Wait,
  fixture?: { model: string; effort?: string },
) {
  await openAssistantTools(click);
  assert.equal(
    await evaluate(
      "document.querySelectorAll('.role-config-options [role=menuitemradio]').length",
    ),
    AGENT_TOOL_IDS.length,
  );
  await click(`.role-config-options [data-option-value="${tool}"]`);
  await wait(
    `window.selfme.send({type:'snapshot'}).then(reply=>reply.ok&&reply.value.snapshot.selectedTool===${JSON.stringify(tool)})`,
  );
  if (fixture) {
    await wait(
      "!!document.querySelector('.role-config-panel:not([aria-busy=true]) [data-field=model]:enabled')&&!document.querySelector('.role-config-options')",
    );
    await chooseRoleSetting("model", fixture.model, click, wait);
    if (fixture.effort)
      await chooseRoleSetting("effort", fixture.effort, click, wait);
    const assistant = await evaluate<{
      model?: string;
      tuning?: { effort?: string };
    }>(
      "window.selfme.send({type:'snapshot'}).then(reply=>reply.value.snapshot.agentRoles.assistant)",
    );
    assert.equal(assistant.model, fixture.model);
    assert.equal(assistant.tuning?.effort, fixture.effort);
    assert.equal(
      await evaluate(
        `"defaults" in window.selfme.toolSettings.read('${tool}')`,
      ),
      false,
    );
    assert.equal(
      await evaluate(
        "!!document.querySelector('.role-config-panel [data-field=speed]')",
      ),
      false,
    );
  }
  await click('.activity-rail .rail-item[aria-label="SelfMe"]');
}

// The nonselected-CLI restart tests boot with Codex intentionally unavailable.
// Preserve the tested tool on the expert group and clear the assistant override
// before changing the isolated store's startup tool, just as tool.select does.
export async function pinExpertsBeforeRestart(
  command: (value: RendererCommand) => Promise<CommandResult>,
) {
  const { selectedTool: tool, agentRoles: roles } = (
    await command({ type: "snapshot" })
  ).snapshot;
  assert.ok(roles && tool);
  const { model, tuning } = roles.assistant;
  const saved = await command({
    type: "role.expert-default",
    expectedRevision: roles.revision,
    tool,
    model,
    tuning,
  });
  await command({
    type: "role.save",
    expectedRevision: saved.snapshot.agentRoles!.revision,
    role: { ...roles.assistant, tool, model: undefined, tuning: undefined },
  });
  return (state: Snapshot) => {
    assert.equal(state.selectedTool, "codex");
    assert.equal(state.agentRoles!.assistant.model, undefined);
    assert.equal(state.agentRoles!.assistant.tuning, undefined);
    assert.equal(state.agentRoles!.expertDefaultTool, tool);
    assert.equal(state.agentRoles!.expertDefaultModel, model);
    assert.deepEqual(state.agentRoles!.expertDefaultTuning, tuning);
  };
}
