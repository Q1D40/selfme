import test from "node:test";
import assert from "node:assert/strict";
import {
  findToolModel,
  reconcileToolDefaults,
  normalizeToolEffective,
  resolveToolSpeed,
  resolveToolEffort,
  roleToolDefaults,
  validateRoleSelection,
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

test("exact model IDs beat aliases regardless of order, ambiguous aliases and labels never select a model", () => {
  const catalog = [
    { ...models[0], aliases: ["small", "same", "inherit"] },
    { ...models[1], aliases: ["same"] },
  ];
  assert.equal(findToolModel(catalog, "small"), catalog[1]);
  assert.equal(findToolModel(catalog, "same"), undefined);
  assert.equal(findToolModel(catalog, "Small"), undefined);
  assert.equal(findToolModel(catalog, "inherit"), undefined);
  assert.throws(() => roleToolDefaults({ models: catalog }, "same"), /未列出/);
});

test("tier aliases work both ways, only on a matching model, and distinct native IDs take precedence", () => {
  const priority = { value: "priority", label: "Fast" };
  const codex = { ...models[0], speeds: [priority] };
  const both = { ...models[0], speeds: [priority, ...models[0].speeds!] };
  assert.equal(resolveToolSpeed(codex, "fast"), "priority");
  assert.equal(resolveToolSpeed(models[0], "priority"), "fast");
  assert.equal(resolveToolSpeed(both, "fast"), "fast");
  assert.equal(resolveToolSpeed(both, "priority"), "priority");
  assert.equal(resolveToolSpeed(models[1], "fast"), undefined);
  assert.equal(resolveToolSpeed(models[3], "default"), undefined);
  assert.equal(resolveToolSpeed(codex, "faster"), undefined);
  assert.equal(resolveToolEffort(models[0], "HIGH"), "high");
  assert.equal(resolveToolEffort(models[0], "max"), undefined);
  assert.equal(resolveToolEffort(models[2], "high"), undefined);
  assert.equal(
    resolveToolEffort(
      {
        ...models[0],
        efforts: [
          { value: "HiGH", label: "A" },
          { value: "HIGH", label: "B" },
        ],
      },
      "high",
    ),
    undefined,
  );
  const settings = {
    models: [codex],
    effective: { model: "alias", speed: "fast", effort: "HIGH" },
  };
  assert.deepEqual(
    normalizeToolEffective(settings.models, settings.effective),
    { model: "alias", speed: "priority", effort: "high" },
  );
  assert.deepEqual(
    normalizeToolEffective([], settings.effective),
    settings.effective,
  );
  assert.deepEqual(
    normalizeToolEffective(settings.models, { model: "alias", speed: null }),
    { model: "alias", speed: null },
  );
  validateRoleSelection(settings, {
    model: "alias",
    effort: "HIGH",
    speed: "fast",
  });
  assert.deepEqual(
    roleToolDefaults(settings, "alias", { speed: "fast", effort: "HIGH" }),
    { model: "full", effort: "high", speed: "priority" },
  );
  assert.deepEqual(roleToolDefaults(settings), {
    model: "inherit",
    effort: "inherit",
    speed: "inherit",
  });
});
