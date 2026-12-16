import test from "node:test";
import assert from "node:assert/strict";
import {
  findToolModel,
  reconcileToolDefaults,
  toolEffortLabel,
  toolModelSpeeds,
} from "../packages/contracts/src/tool-model-options.ts";
import type { ToolModelChoice } from "../packages/contracts/src/ui-services.ts";

const models: ToolModelChoice[] = [
  {
    value: "full",
    label: "Full",
    aliases: ["alias"],
    efforts: [
      { value: "low", label: "Low" },
      { value: "high", label: "High" },
    ],
    speeds: [
      { value: "default", label: "标准" },
      { value: "fast", label: "Fast" },
    ],
  },
  { value: "small", label: "Small", efforts: [{ value: "low", label: "Low" }] },
  {
    value: "thinking",
    label: "Thinking",
    efforts: [
      { value: "on", label: "开启" },
      { value: "off", label: "关闭" },
    ],
  },
  {
    value: "native-only",
    label: "Native only",
    speeds: [{ value: "default", label: "标准" }],
  },
];
const view = { models, effective: { model: "alias" } };
test("a model edit preserves compatible values, resets only incompatible fields and understands native aliases", () => {
  assert.equal(findToolModel(models, "alias"), models[0]);
  assert.deepEqual(
    reconcileToolDefaults(view, {
      model: "inherit",
      effort: "high",
      speed: "fast",
    }).reset,
    [],
  );
  assert.deepEqual(
    reconcileToolDefaults(view, {
      model: "small",
      effort: "low",
      speed: "fast",
    }),
    {
      defaults: { model: "small", effort: "low", speed: "inherit" },
      reset: ["速度"],
    },
  );
  assert.deepEqual(
    reconcileToolDefaults(view, {
      model: "custom",
      effort: "high",
      speed: "fast",
    }).defaults,
    { model: "custom", effort: "inherit", speed: "inherit" },
  );
});
test("thinking toggles and reasoning levels are distinguished by actual choices, and standard alone is no speed control", () => {
  assert.equal(toolEffortLabel(models[2]), "思考模式");
  assert.equal(toolEffortLabel(models[0]), "推理强度");
  assert.equal(toolModelSpeeds(models[3]).length, 0);
  assert.equal(toolModelSpeeds(models[0]).length, 2);
});
