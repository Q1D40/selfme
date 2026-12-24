import assert from "node:assert/strict";
import test from "node:test";
import { AwakenTask } from "../apps/desktop/src/awaken-task.ts";
import {
  MenuSession,
  launcherPresentation,
  launcherEffect,
} from "../apps/desktop/src/awaken-menu.ts";

import { intent } from "./awaken-fixture.ts";

import type {
  Context,
  DesktopFrame,
} from "../apps/desktop/src/awaken-decision.ts";
import type { Hit, VisualInput } from "../apps/desktop/src/awaken-visual.ts";
import { baseStep } from "../apps/desktop/src/awaken-routes.ts";

const ctx = (text: string): Context => ({
  locale: "en",
  platform: "darwin",
  text,
  steps: [],
  recent: [],
  recheck: false,
});
const frame: DesktopFrame = {
  width: 800,
  height: 600,
  bounds: { x: -400, y: 0, width: 800, height: 600 },
  application: "Mosaic",
  jpeg: "scene",
  stamp: "a",
  focus: "a",
  search: false,
};
const done = baseStep("done", "");
const checking = (goal: number, evidence: string) => ({
  ...done,
  checks: [{ goal, evidence }],
});
test("Only planner goals can split a request into work, even without quotation marks", () => {
  for (const text of [
    "Open Atlas then expand the sidebar",
    "输入先保存，然后退出",
    "配合这段话并再念一遍",
  ]) {
    const c = ctx(text);
    const task = new AwakenTask(c);
    assert.equal(c.orderedOutcomes, undefined);
    task.accept(
      { ...done, goals: ["one literal insertion"], checks: [] },
      frame,
    );
    assert.deepEqual(c.orderedOutcomes, ["one literal insertion"]);
  }
});
test("Observations bind to a task revision, not a planner completion or a mouse acknowledgement", () => {
  const c = ctx("Show depots in the diagram and switch to routes");
  const task = new AwakenTask(c);
  task.observe(frame);
  task.accept(
    { ...baseStep("click", "Depots"), goals: ["depots", "routes"], checks: [] },
    frame,
  );
  assert.equal(task.compound, true);
  task.dispatchedFrom(frame);
  const fake = checking(1, "Depot markers visible");
  task.accept(fake, frame);
  task.observe(frame);
  task.accept(fake, frame);
  assert.equal(task.pending, true);
  assert.deepEqual(c.progressState?.verified, []);
  const next = { ...frame, jpeg: "next" };
  task.observe(next);
  task.accept({ ...fake, goals: ["depot"] }, next);
  task.accept(checking(2, "done"), next);
  task.accept(checking(9, "different tab"), next);
  assert.deepEqual(c.progressState, {
    goals: ["depots", "routes"],
    verified: [1],
  });
  assert.equal(task.mayReview(), true);
  assert.equal(task.mayReview(), false);
  const answer = ctx("Blue");
  answer.pending = {
    request: c.text,
    question: "Which routes?",
    replies: [],
    progress: [],
    progressState: c.progressState,
  };
  const resumed = new AwakenTask(answer);
  assert.equal(answer.progressState, undefined);
  resumed.observe(next);
  resumed.accept(
    {
      ...checking(2, "Blue routes layer active"),
      intent: intent("ordinary", { relation: "continue" }),
    },
    next,
  );
  assert.equal(resumed.pending, false);
  assert.equal(task.pending, true);
});
test("Independent speech retains only unfinished outcomes. Corrections, stops and uncertain input never enqueue a replay", () => {
  for (const relation of ["new", "correct", "continue", "stop"] as const) {
    for (const lastDispatch of [
      "attempted",
      "delivered",
      "uncertain",
      "notSent",
    ] as const) {
      const c = ctx("Set up the other folder");
      c.interrupted = {
        utterances: ["Inspect the schedule, then mark the overdue rows"],
        progress: { goals: ["Inspect schedule", "Mark rows"], verified: [1] },
        inputs: ["scroll"],
        lastDispatch,
      };
      const task = new AwakenTask(c);
      task.observe(frame);
      task.accept(
        {
          ...baseStep("click", "Folders"),
          intent: intent("ordinary", { relation }),
          goals: ["Open folder"],
          checks: [],
        },
        frame,
      );
      const retain =
        relation === "new" &&
        (lastDispatch === "delivered" || lastDispatch === "notSent");
      assert.deepEqual(
        c.orderedOutcomes,
        retain ? ["Open folder", "Mark rows"] : ["Open folder"],
      );
      task.accept(checking(1, "Folder listing is visible"), frame);
      assert.equal(task.pending, retain);
      if (retain) {
        task.accept(checking(2, "Overdue rows are marked in orange"), frame);
        assert.equal(task.pending, false);
      }
    }
  }
});
test("An absent observation, a repeated description or a stale frame is not evidence", () => {
  const c = ctx("Show sections then switch to grid");
  const task = new AwakenTask(c);
  task.observe(undefined);
  task.accept(
    { ...checking(1, "Sidebar open"), goals: ["sections", "grid"] },
    undefined,
  );
  assert.deepEqual(c.progressState?.verified, []);
  task.observe(frame);
  task.accept(
    {
      ...done,
      checks: [1, 2].map((goal) => ({ goal, evidence: " Sections shown " })),
    },
    frame,
  );
  assert.deepEqual(c.progressState?.verified, [1]);
  task.accept(checking(2, "Sections shown"), frame);
  assert.equal(task.pending, true);
  task.observe({ ...frame, focus: "new" });
  task.accept(checking(2, "Grid visible"), frame);
  assert.equal(task.pending, true);
});
for (const platform of ["darwin", "win32"] as const) {
  const role = platform === "darwin" ? "AXMenuItem" : "ControlType.MenuItem";
  const owner: Hit = {
    role: "icon",
    fence: "parent",
    application: "Shell",
    label: "Kite",
    search: false,
    launcher: true,
    editable: false,
    protected: false,
  };
  const row: Hit = {
    ...owner,
    role,
    launcher: false,
    dockOwner: "Kite",
    label: "Show annotations",
    menuPath: ["Drawing", "Layers"],
    checked: false,
  };
  const menu = [
    {
      label: row.label,
      owner: owner.label,
      checked: false,
      submenu: false,
      x: 41,
      y: 88,
      path: row.menuPath!,
    },
  ];
  const visible = { ...frame, menu };
  const step = { ...baseStep("click", row.label), desiredState: true };
  test(
    platform +
      " controls bind to the observed menu hierarchy, owner and state, independent of screen location",
    () => {
      const s = new MenuSession();
      const input: VisualInput = { kind: "click" };
      for (const delta of [
        { protected: true },
        { visual: true },
        { checked: true },
        { checked: undefined },
        { submenu: true },
        { label: "Show another" },
        { dockOwner: "Other" },
        { menuPath: ["Drawing", "Other"] },
      ]) {
        assert.equal(
          s.bind({ ...row, ...delta }, input, step, owner, visible),
          "stale",
        );
      }
      assert.equal(s.bind(row, input, step, undefined, visible), "stale");
      assert.equal(
        s.bind(row, input, { ...step, desiredState: null }, owner, visible),
        "stale",
      );
      assert.equal(
        s.bind(row, input, { ...step, desiredState: false }, owner, visible),
        "satisfied",
      );
      assert.equal(
        s.bind(
          { ...row, ownerRef: "unrelated" },
          input,
          step,
          { ...owner, ownerRef: "first" },
          visible,
        ),
        "stale",
      );
      const b = s.bind(row, input, step, owner, visible);
      assert.ok(b && typeof b === "object");
      assert.equal(input.dockOwner, "Kite");
      s.committed(b);
      assert.equal(
        s.bind(row, input, step, owner, {
          ...frame,
          menu: [{ ...menu[0], x: 208 }],
        }),
        "stale",
      );
    },
  );
  test(
    platform +
      " menu evidence admits no second copy of an indistinguishable row",
    () => {
      const s = new MenuSession();
      assert.equal(
        s.bind(row, { kind: "click" }, step, owner, {
          ...frame,
          menu: [menu[0], { ...menu[0], y: 95 }],
        }),
        "stale",
      );
    },
  );
  test(
    platform +
      " ordinary nested menus need no launcher and support changed names",
    () => {
      for (const [label, path] of [
        ["Label rulers", "Overlay"],
        ["音轨标记", "时间轴"],
        ["Werkzeuge", "Anzeige"],
      ]) {
        const s = new MenuSession();
        const item = {
          ...row,
          dockOwner: undefined,
          label,
          menuPath: [path],
          application: frame.application,
        };
        const action = { ...step, target: label };
        const bound = s.bind(item, { kind: "click" }, action, undefined, {
          ...frame,
          menu: [{ ...menu[0], label, path: [path], owner: frame.application }],
        });
        assert.ok(bound && typeof bound === "object");
      }
    },
  );
  test(
    platform +
      " a shortcut is not a file, account, another application or arbitrary menu action",
    () => {
      const label = "Remove from Dock",
        request = intent("shortcut", {
          application: "Kite",
          quote: "Remove",
          pinned: false,
        });
      const hit = { ...row, label, checked: undefined };
      assert.equal(launcherPresentation(hit, owner, request, label), true);
      const toggle = { ...hit, label: "Keep in Dock" };
      assert.equal(
        launcherEffect(
          { ...toggle, checked: true },
          owner,
          request,
          toggle.label,
        ),
        "uncheck",
      );
      assert.equal(
        launcherEffect(
          { ...toggle, checked: false },
          owner,
          request,
          toggle.label,
        ),
        "satisfied",
      );
      assert.equal(
        launcherEffect(toggle, owner, request, toggle.label),
        "opposite",
      );
      assert.equal(
        launcherPresentation(
          { ...hit, ownerRef: "foreign" },
          { ...owner, ownerRef: "original" },
          request,
          label,
        ),
        false,
      );
      assert.equal(
        launcherPresentation({ ...hit, submenu: true }, owner, request, label),
        false,
      );
      for (const denied of [
        undefined,
        intent(),
        intent("shortcut", { application: "Kitewing", pinned: false }),
        intent("shortcut", { application: "Kite", pinned: null }),
      ]) {
        assert.equal(launcherPresentation(hit, owner, denied, label), false);
      }
      for (const changed of [
        { label: "Uninstall" },
        { dockOwner: "Other" },
        { protected: true },
        { visual: true },
      ])
        assert.equal(
          launcherPresentation({ ...hit, ...changed }, owner, request, label),
          false,
        );
    },
  );
}

test("Keyboard shortcuts require the actual visible controls and never activate secure panels", async () => {
  const { hasKeyControls } =
    await import("../apps/desktop/src/awaken-series.ts");
  assert.equal(
    hasKeyControls(["1", "8", "加", "小数点", "等号"], "1.8+1="),
    true,
  );
  assert.equal(
    hasKeyControls(["1", "8", "plus", "decimal point", "equals"], "1.8+1="),
    true,
  );
  assert.equal(hasKeyControls(["1", "8", "plus", "equals"], "1.8+1="), false);
  for (const word of ["PIN", "Payment", "密码", "验证码"])
    assert.equal(hasKeyControls(["1", "8", word], "1818"), false);
  assert.equal(hasKeyControls([], "0"), false);
});

test("Cross-turn receipts, duplicate delivery, uncertain outcomes and pre-input retries", () => {
  const make = () => {
    const a = new AwakenTask(ctx("Move the selected item"));
    a.observe(frame);
    return a;
  };
  const first = make(),
    second = make();
  const receipt = first.issue("drag");
  assert.throws(() => first.issue("drag"));
  assert.equal(second.settle(receipt, "delivered"), false);
  assert.equal(first.settle(receipt, "notSent"), true);
  assert.equal(first.settle(receipt, "delivered"), false);
  const another = first.issue("drag");
  assert.equal(first.settle(another, "uncertain"), true);
  assert.throws(() => first.issue("drag"));
  assert.equal(first.uncertain, true);
  const current = second.issue("click");
  assert.equal(second.settle(current, "delivered"), true);
  assert.equal(second.lastReceipt?.method, "click");
  assert.equal(second.uncertain, false);
});

test("Inline checked state belongs to the observed control, not an unrelated menu", () => {
  for (const role of [
    "AXCheckBox",
    "AXSwitch",
    "ControlType.CheckBox",
    "ControlType.Button",
    "ControlType.RadioButton",
  ]) {
    const hit: Hit = {
      label: "Indicators",
      application: frame.application,
      role,
      checked: false,
      editable: false,
      protected: false,
      search: false,
      launcher: false,
      fence: "toggle:0",
    };
    const step = { ...baseStep("click", hit.label), desiredState: true };
    const m = new MenuSession();
    const bind = (patch: Partial<Hit>) =>
      m.bind({ ...hit, ...patch }, { kind: "click" }, step, undefined, frame);
    for (const patch of [
      { label: "Other" },
      { checked: undefined },
      { protected: true },
      { application: "Other" },
      { launcher: true },
      { visual: true },
    ])
      assert.equal(bind(patch), "stale");
    assert.equal(bind({ checked: true }), "satisfied");
    const visualToggle = { ...hit, checked: undefined };
    const area = { ...frame, windowRef: "test-window" };
    const input: VisualInput = { kind: "click", point: { x: 0, y: 50 } };
    const view = new MenuSession();
    const first = view.bind(visualToggle, input, step, undefined, area);
    if (role === "ControlType.Button") assert.equal(first, "stale");
    else {
      assert.ok(first && typeof first === "object");
      view.committed(first);
      assert.equal(
        view.bind(visualToggle, input, step, undefined, area),
        "stale",
      );
      assert.equal(
        view.bind(
          { ...visualToggle, label: "Something else" },
          input,
          step,
          undefined,
          area,
        ),
        "stale",
      );
    }
    const commit = bind({});
    assert.ok(commit && typeof commit === "object");
    m.committed(commit);
    assert.equal(bind({}), "stale");
  }
});

test("Readings live in this task only, accept fresh frames, replace revisions and cap exposure", () => {
  const c = ctx("take note");
  const t = new AwakenTask(c);
  t.observe(frame);
  const step = {
    ...baseStep("click", "Details"),
    readings: [{ label: "total", value: "0045" }],
  };
  t.accept(step, { ...frame });
  assert.equal(Boolean(c.readings), false);
  t.accept(step, frame);
  t.accept(
    {
      ...step,
      readings: [
        { label: "total", value: "0081" },
        { label: "", value: "a\rb" },
      ],
    },
    frame,
  );
  assert.deepEqual(c.readings, [{ label: "total", value: "0081" }]);
  t.accept(
    {
      ...step,
      readings: Array.from({ length: 6 }, (_, i) => ({
        label: String(i),
        value: String(i),
      })),
    },
    frame,
  );
  assert.equal(c.readings?.length, 6);
  assert.ok(!JSON.stringify(c.progressState ?? {}).includes("0081"));
  assert.ok(!c.steps.join().includes("0081"));
  for (const f of [
    { ...frame, held: true },
    { ...frame, studio: true },
    { ...frame, search: true },
  ]) {
    const ctx2 = ctx("take note");
    const t2 = new AwakenTask(ctx2);
    t2.observe(f);
    t2.accept(step, f);
    assert.equal(ctx2.readings, undefined);
  }
});
test("Only a delivered exact last effect can close a sequence with the full prefix proved", () => {
  for (const receipt of [
    "delivered",
    "attempted",
    "notSent",
    "uncertain",
  ] as const) {
    const c = ctx("show board then fill the label"),
      t = new AwakenTask(c);
    t.observe(frame);
    t.accept(
      { ...done, goals: ["show board", "fill label"], checks: [] },
      frame,
    );
    assert.equal(t.lastOutstanding, false);
    assert.equal(t.confirmExactResult(), false);
    t.accept(checking(1, "board is visible with a blank label"), frame);
    assert.equal(t.lastOutstanding, true);
    assert.equal(t.confirmExactResult(), false);
    const id = t.issue("type");
    if (receipt !== "attempted") t.settle(id, receipt);
    assert.equal(t.confirmExactResult(), receipt === "delivered");
    assert.equal(t.pending, receipt !== "delivered");
    assert.equal(t.confirmExactResult(), false);
  }
});
