import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { AwakenVisual } from "../apps/desktop/src/awaken-visual.ts";
import { baseStep } from "../apps/desktop/src/awaken-routes.ts";

for (const platform of ["darwin", "win32"] as const) {
  for (const scenario of [
    "no change",
    "unrelated repaint",
    "partial",
    "premature answer",
    "two actions",
    "one action with two visible results",
  ]) {
    test(platform + " independent outcome check / " + scenario, async () => {
      const click = { ...baseStep("click", "Timeline"), x: 184, y: 128 };
      const next = { ...click, target: "Month", x: 620, y: 270 };
      let revision = 0,
        sent = 0,
        target = "",
        calls = 0;
      const all = scenario === "one action with two visible results";
      const two = scenario === "two actions";
      let timeline = false,
        month = false;
      const agent = new AwakenVisual(
        {
          platform,
          available: () => true,
          trace() {},
          activity() {},
          close() {},
          hide() {},
          async capture() {
            return {
              width: 1200,
              height: 800,
              bounds: { x: 0, y: 0, width: 1200, height: 800 },
              stamp: "user0",
              focus: "idonly",
              application: "Sample",
              jpeg: "snap" + revision,
              search: false,
            };
          },
          async hit() {
            return {
              role: platform === "darwin" ? "AXButton" : "ControlType.Button",
              label: target,
              application: "Sample",
              protected: false,
              editable: false,
              launcher: false,
              search: false,
              fence: target,
            };
          },
          async aim(_p, _c, valid) {
            return valid();
          },
          stable: () => true,
          effect: (a, b) => a.jpeg !== b.jpeg,
          async input() {
            sent++;
            if (scenario !== "no change") revision++;
            if (!["no change", "unrelated repaint"].includes(scenario))
              timeline = true;
            if ((target === "Month" && timeline) || all) month = true;
            return { stamp: "user0" };
          },
          async plan() {
            assert.ok(++calls <= 5);
            const action =
              calls === 1
                ? click
                : two && calls === 2
                  ? next
                  : scenario === "premature answer"
                    ? { ...baseStep("answer", ""), text: "已完成" }
                    : baseStep("done", "");
            target = action.target;
            return {
              ...action,
              goals: calls === 1 ? ["timeline", "month"] : [],
              checks: [
                ...(timeline
                  ? [{ goal: 1, evidence: "Timeline tab selected" }]
                  : []),
                ...(month
                  ? [{ goal: 2, evidence: "Month view is active" }]
                  : []),
              ],
            };
          },
          clearGuide() {},
        },
        "zh-CN",
        { speed: "fast", guidance: "" },
      );
      try {
        const result = await agent.run(
          randomUUID(),
          "切换到时间线，然后按月份查看",
          false,
        );
        assert.equal(sent, two ? 2 : 1);
        assert.equal(result.ok, all || two);
        if (result.ok) assert.equal(result.outcome?.kind, "done");
        else assert.equal(result.error, "uncertain");
      } finally {
        agent.close();
      }
    });
  }
}
