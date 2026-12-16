import readline from "node:readline";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, existsSync } from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
function nativeConfiguration(cwd) {
  if (typeof cwd !== "string") return {};
  const file = path.join(path.dirname(cwd), "selfme-native-permissions.json");
  return existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
}
function phaseProfileResponse(params) {
  const profile = params.config?.permissions?.[params.permissions];
  if (!profile || profile.extends !== ":read-only") return {};
  return {
    activePermissionProfile: { id: params.permissions, extends: ":read-only" },
    sandbox: {
      type: "workspaceWrite",
      writableRoots: Object.entries(profile.filesystem)
        .filter(([, access]) => access === "write")
        .map(([root]) => root),
      networkAccess: profile.network.enabled,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    },
  };
}
const SEARCH_BROKEN = `export function searchNotes(notes, query, previous = notes) {
  const text = query.trim().toLocaleLowerCase();
  if (!text) return previous;
  return notes.filter(note => (note.title + ' ' + note.body).toLocaleLowerCase().includes(text));
}\n`;
const SEARCH_FIXED = SEARCH_BROKEN.replace("return previous;", "return notes;");
const EXPORT_BROKEN = `export function exportNotes(allNotes, visibleNotes) {
  return JSON.stringify({ version: 1, notes: visibleNotes }, null, 2);
}\n`;
const EXPORT_FIXED = EXPORT_BROKEN.replace(
  "notes: visibleNotes",
  "notes: allNotes",
);
const EXPORT_WITH_COUNT = EXPORT_FIXED.replace(
  "notes: allNotes",
  "notes: allNotes, total: allNotes.length",
);
const APPLICATION_TESTS = `import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchNotes } from './search.mjs';
import { exportNotes } from './export.mjs';
const notes = [{id:1,title:'课程安排',body:'本周课程'}, {id:2,title:'阅读摘要',body:'设计记录'}, {id:3,title:'会议纪要',body:'本机笔记'}];
test('search-reset', () => { const filtered = searchNotes(notes, '课程', notes); assert.equal(filtered.length, 1); assert.deepEqual(searchNotes(notes, '', filtered), notes); });
test('export-records', () => { const filtered = searchNotes(notes, '课程', notes); assert.deepEqual(JSON.parse(exportNotes(notes, filtered)).notes, notes); });
`;
const APPLICATION_HTML = `<!doctype html><meta charset="utf-8"><title>Experience Fixture</title><h1>Experience Fixture</h1><p>Local notes application for isolated protocol validation.</p><input id="query" placeholder="搜索笔记"><button id="clear">清空</button><button id="export">导出 JSON</button><p id="count"></p><ul id="notes"></ul><pre id="backup"></pre><script type="module">
import { searchNotes } from './search.mjs'; import { exportNotes } from './export.mjs';
const notes=[{id:1,title:'课程安排',body:'本周课程'},{id:2,title:'阅读摘要',body:'设计记录'},{id:3,title:'会议纪要',body:'本机笔记'}];let visible=notes;
const input=document.querySelector('#query');function draw(){document.querySelector('#count').textContent=visible.length+' 条笔记';document.querySelector('#notes').replaceChildren(...visible.map(note=>{const row=document.createElement('li');row.textContent=note.title+' · '+note.body;return row;}));}function search(){visible=searchNotes(notes,input.value,visible);draw();}input.oninput=search;document.querySelector('#clear').onclick=()=>{input.value='';search();};document.querySelector('#export').onclick=()=>{document.querySelector('#backup').textContent=exportNotes(notes,visible);};draw();</script>`;
const send = (value) => process.stdout.write(JSON.stringify(value) + "\n");
const threads = new Map(),
  pending = new Map();
let sequence = 1000;
const notify = (thread, method, params) =>
  send({ method, params: { threadId: thread.id, ...params } });
const tool = (thread, turn, name, args) =>
  new Promise((resolve, reject) => {
    const id = sequence++;
    pending.set(id, { resolve, reject });
    send({
      id,
      method: "item/tool/call",
      params: {
        threadId: thread.id,
        turnId: turn.id,
        itemId: `tool-${id}`,
        tool: name,
        arguments: args,
      },
    });
  });
const resultValue = (result) =>
  JSON.parse(result.contentItems?.[0]?.text ?? "{}");
const item = (thread, turn, value) =>
  notify(thread, "item/completed", { turnId: turn.id, item: value });
const finish = (thread, turn, status = "completed") => {
  if (thread.turn !== turn) return;
  thread.turn = null;
  notify(thread, "turn/completed", {
    turn: { id: turn.id, status, items: [] },
  });
};
async function workflow(thread, turn, payload) {
  if (thread.followUp) {
    const message = "后面每次发新版本，都帮我再核对一遍笔记。";
    item(thread, turn, {
      id: "follow-up-interpretation",
      type: "agentMessage",
      text: JSON.stringify(
        payload.message === message
          ? { mode: "setup", quote: message }
          : { mode: "conversation" },
      ),
      status: "completed",
    });
    finish(thread, turn);
    return;
  }
  if ((payload.goal ?? "").startsWith("discovery-read-ledger")) {
    const value = resultValue(
      await tool(thread, turn, "selfme_project_state", {
        beforeInputId: null,
        findingOffset: 0,
        findingsLimit: 20,
      }),
    );
    item(thread, turn, {
      id: "read-ledger",
      type: "agentMessage",
      text: JSON.stringify(value.projectDiscoveries),
      status: "completed",
    });
    finish(thread, turn);
    return;
  }
  if (
    payload.experience?.experience.intent === "exploration" &&
    payload.experience.experience.phase === "discover"
  ) {
    const content = readFileSync(path.join(thread.cwd, "reader.mjs"), "utf8");
    item(thread, turn, {
      id: "exploration-read",
      type: "commandExecution",
      command: "cat reader.mjs",
      commandActions: [{ type: "read", path: "reader.mjs" }],
      aggregatedOutput: content,
      status: "completed",
      exitCode: 0,
    });
    const state = resultValue(
        await tool(thread, turn, "selfme_experience_state", {}),
      ),
      current = state.experience,
      source = state.evidence.find((e) => e.itemId === "exploration-read");
    await tool(thread, turn, "selfme_experience_report", {
      basisRevision: current.revision,
      token: current.token,
      phase: "discover",
      experienced: false,
      summary: "根据已交付代码保留一项可选后续建议，尚不实施。",
      inquiry: { question: "初版交付后哪些能力值得继续讨论？" },
      findings: [
        {
          key: "reader-packaging",
          kind: "inferred",
          title: "考虑提供本机调用入口",
          description: "已有查找模块，是否补充使用入口还需确认。",
          steps: [],
          expected: "用户可决定是否增加入口。",
          actual: "目前模块已实现，尚未单独设计入口。",
          evidence: [
            {
              runId: source.runId,
              itemId: source.itemId,
              turnId: source.turnId,
              label: "已交付的阅读器",
              quote: content,
              kind: "inspection",
            },
          ],
        },
      ],
      checks: [],
      changes: [],
    });
    item(thread, turn, {
      id: "exploration-summary",
      type: "agentMessage",
      text: "已有初版保持，新的入口建议等待你的选择。",
      status: "completed",
    });
    finish(thread, turn);
    return;
  }
  if (thread.outline) {
    const state = resultValue(
      await tool(thread, turn, "selfme_outline_state", {}),
    );
    const file = state.files.find((p) => p.endsWith("reader.mjs"));
    const source = file
      ? resultValue(
          await tool(thread, turn, "selfme_outline_source", {
            path: file,
            offset: 0,
            limit: 1000,
          }),
        )
      : null;
    const noteFeatures = [];
    if (!file) {
      for (const [id, filename, title] of [
        ["search-reset", "search.mjs", "搜索笔记"],
        ["export-records", "export.mjs", "导出笔记"],
      ]) {
        const noteFile = state.files.find((p) => p.endsWith(filename));
        if (!noteFile) continue;
        const read = resultValue(
          await tool(thread, turn, "selfme_outline_source", {
            path: noteFile,
            offset: 0,
            limit: 1000,
          }),
        );
        noteFeatures.push({
          id,
          title,
          summary: "恢复或导出完整笔记列表。",
          behavior: ["恢复或导出全部三条笔记"],
          limits: [],
          evidence: [
            {
              label: "实际功能实现",
              path: noteFile,
              content: read.content ?? read.text,
            },
          ],
          checks: [
            {
              id: id + "-contract",
              label: "完整记录",
              status: "unverified",
              expected: "包含全部三条笔记",
              observed: "尚未核对",
              evidence: [],
            },
          ],
          relatedIds: [],
        });
      }
    }
    await tool(thread, turn, "selfme_outline_report", {
      token: state.token,
      basisRevision: state.basisRevision,
      sourceVersion: state.sourceVersion,
      summary: file
        ? "按实际实现整理摘录查找。"
        : "按实际实现整理笔记搜索与导出。",
      groups: file
        ? [
            {
              id: "reader",
              title: "摘录阅读",
              features: [
                {
                  id: "reader-search",
                  title: "查找摘录",
                  summary: "按关键词筛选摘录。",
                  behavior: ["查找关键词，空查询返回全部。"],
                  limits: [],
                  evidence: [
                    {
                      label: "查找实现",
                      path: file,
                      content: source.content ?? source.text,
                    },
                  ],
                  checks: [],
                  relatedIds: [],
                  findingIds: state.findings.map((f) => f.id),
                },
              ],
            },
          ]
        : noteFeatures.length
          ? [{ id: "notes", title: "笔记", features: noteFeatures }]
          : [],
    });
    finish(thread, turn);
    return;
  }
  if ((payload.goal ?? "").startsWith("idea-flow")) {
    const proofFile = path.join(thread.cwd, "brief.md");
    const e = payload.experience?.experience;
    if (!e) {
      const content = readFileSync(proofFile, "utf8");
      item(thread, turn, {
        id: "idea-read",
        type: "commandExecution",
        command: "cat brief.md",
        commandActions: [{ type: "read", path: "brief.md" }],
        aggregatedOutput: content,
        status: "completed",
        exitCode: 0,
      });
      await tool(thread, turn, "selfme_capability_read", {
        id: "requirements-clarify",
      });
      const context = resultValue(
        await tool(thread, turn, "selfme_context_read", {
          ids: null,
          offset: 0,
          limit: 20,
        }),
      );
      const source = context.evidence.find((x) => x.id === "idea-read");
      if (!source) throw new Error("Missing real inspection source");
      const input = context.inputs.find((x) => x.kind === "goal");
      const pendingChoice = payload.goal.includes("pending-choice");
      const contextResult = resultValue(
        await tool(thread, turn, "selfme_context_propose", {
          basisProjectRevision: context.revision,
          basisRunRevision: context.runRevision,
          updates: [
            {
              targetId: null,
              targetVersion: null,
              kind: "decision",
              scope: "project",
              topic: "首版只调查范围",
              body: "先研究已有简报，明确采纳后才实施。",
              source: {
                runId: input.runId,
                type: "input",
                id: input.id,
                quote: "先研究已有简报并确定初版范围，尚不要实施。",
              },
            },
            {
              targetId: null,
              targetVersion: null,
              kind: "proposal",
              scope: "project",
              topic: "采用本地阅读器",
              body: "本地阅读器是待采纳方案，不是用户已确认决定。",
              source: {
                runId: source.runId,
                type: "item",
                id: source.id,
                quote: content,
              },
            },
          ],
          decision: pendingChoice
            ? {
                title: "先确定阅读方式",
                options: [
                  {
                    id: "local",
                    label: "本机阅读",
                    description: "仅保留本地资料。",
                    updates: [],
                  },
                  {
                    id: "online",
                    label: "在线阅读",
                    description: "需要另行确认联网范围。",
                    updates: [],
                  },
                ],
              }
            : null,
        }),
      );
      if (!contextResult.accepted) throw new Error("Context staging failed");
      const discovery = await tool(thread, turn, "selfme_discovery_propose", {
        question: "初版阅读器需要先实现什么？",
        summary: "依据现有简报，先提供能打开和查找摘录的初版。",
        findings: [
          {
            key: "first-reader",
            kind: "inferred",
            title: "建立本地摘录阅读器",
            description: "先支持按关键词查找摘录，后续再讨论在线同步。",
            steps: [],
            expected: "查找关键词返回匹配摘录，空查询返回全部。",
            actual: "目录只有项目简报，尚无实现。",
            evidence: [
              {
                runId: source.runId,
                itemId: source.id,
                turnId: source.turnId,
                label: "项目简报",
                quote: content,
                kind: "inspection",
              },
            ],
          },
        ],
      });
      if (pendingChoice && discovery.success)
        throw new Error(
          "An existing context choice was overwritten by another review workflow",
        );
      if (!pendingChoice && !discovery.success)
        throw new Error("Initial discovery was rejected");
      item(thread, turn, {
        id: "idea-proposal",
        type: "agentMessage",
        text: "先从已有简报确定初版范围，采纳后再实施并验证。",
        status: "completed",
      });
      finish(thread, turn);
      return;
    }
    if (e.phase === "repair") {
      if (payload.goal.includes("数据只在本机保留。")) {
        const context = resultValue(
          await tool(thread, turn, "selfme_context_read", {
            ids: null,
            offset: 0,
            limit: 20,
          }),
        );
        if (!context.records.some((r) => r.topic === "数据保存约束")) {
          const input = context.inputs.find((x) => x.kind === "goal");
          const result = await tool(thread, turn, "selfme_context_propose", {
            basisProjectRevision: context.revision,
            basisRunRevision: context.runRevision,
            decision: null,
            updates: [
              {
                targetId: null,
                targetVersion: null,
                kind: "decision",
                scope: "project",
                topic: "数据保存约束",
                body: "数据只在本机保留。",
                source: {
                  runId: input.runId,
                  type: "input",
                  id: input.id,
                  quote: "数据只在本机保留。",
                },
              },
            ],
          });
          if (!result.success)
            throw new Error(
              "A sourced user constraint was lost during implementation",
            );
        }
      }
      const file = path.join(thread.cwd, "reader.mjs"),
        body =
          "export const search=(notes,q)=>notes.filter(n=>n.includes(q));\n";
      if (payload.goal.includes("interrupted-draft") && !existsSync(file)) {
        writeFileSync(
          file,
          "export const search = null; // implementation incomplete\n",
        );
        item(thread, turn, {
          id: "reader-draft",
          type: "fileChange",
          status: "completed",
          changes: [
            {
              path: file,
              kind: { type: "add" },
              diff: "+export const search = null;",
            },
          ],
        });
        await new Promise((resolve) => setTimeout(resolve, 2500));
        if (thread.turn !== turn) return;
      }
      writeFileSync(file, body);
      item(thread, turn, {
        id: "reader-created",
        type: "fileChange",
        status: "completed",
        changes: [{ path: file, kind: { type: "add" }, diff: "+" + body }],
      });
      if (payload.goal.includes("with-preview")) {
        const entry = path.join(thread.cwd, "index.html");
        writeFileSync(
          entry,
          '<!doctype html><meta charset="utf-8"><title>Reader</title><h1>本地摘录</h1>',
        );
        await tool(thread, turn, "selfme_present", {
          items: [
            { kind: "preview", path: entry, url: null, title: "本地阅读器" },
          ],
        });
      }
    } else if (
      e.phase === "verify" &&
      e.recovery &&
      readFileSync(path.join(thread.cwd, "reader.mjs"), "utf8").includes(
        "implementation incomplete",
      )
    ) {
      const content = readFileSync(path.join(thread.cwd, "reader.mjs"), "utf8");
      item(thread, turn, {
        id: "reader-recovery-read",
        type: "commandExecution",
        command: "cat reader.mjs",
        commandActions: [{ type: "read", path: "reader.mjs" }],
        aggregatedOutput: content,
        status: "completed",
        exitCode: 0,
      });
      const observed = resultValue(
        await tool(thread, turn, "selfme_experience_state", {}),
      );
      const current = observed.experience;
      const result = await tool(thread, turn, "selfme_experience_report", {
        basisRevision: current.revision,
        phase: current.phase,
        token: current.token,
        experienced: false,
        summary: "当前仅有不完整草稿，接回尚未完成的原授权实现。",
        findings: [],
        checks: [],
        changes: [],
        continuation: {
          action: "complete-authorized-work",
          summary: "已核对草稿与原授权，继续完成本地阅读器，之后独立复验。",
          evidence: [
            {
              runId: observed.evidence.find(
                (x) => x.itemId === "reader-recovery-read",
              ).runId,
              itemId: "reader-recovery-read",
              turnId: turn.id,
              label: "当前未完成的实际实现",
              quote: content,
              kind: "inspection",
            },
          ],
        },
      });
      if (!result.success)
        throw new Error(
          "Cited recovery continuation rejected: " + JSON.stringify(result),
        );
      if (existsSync(path.join(thread.cwd, "recovery-delay.flag"))) {
        await new Promise((resolve) => setTimeout(resolve, 2500));
        if (thread.turn !== turn) return;
      }
      item(thread, turn, {
        id: "reader-recovery-summary",
        type: "agentMessage",
        text: "现场核对已完成，接续原范围。",
        status: "completed",
      });
      finish(thread, turn);
      return;
    } else if (e.phase === "verify") {
      const result = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          "import {search} from './reader.mjs';import assert from 'node:assert/strict';assert.deepEqual(search(['课程','笔记'],'课'),['课程']);assert.equal(search(['课程','笔记'],'').length,2);console.log('reader behavior passed')",
        ],
        { cwd: thread.cwd, encoding: "utf8" },
      );
      item(thread, turn, {
        id: "reader-tested",
        type: "commandExecution",
        command: "node verify-reader.mjs",
        aggregatedOutput: result.stdout + result.stderr,
        status: result.status === 0 ? "completed" : "failed",
        exitCode: result.status,
      });
    }
    const state = resultValue(
      await tool(thread, turn, "selfme_experience_state", {}),
    );
    const current = state.experience;
    let checks = [];
    if (e.phase === "verify") {
      const source = state.evidence.find((x) => x.itemId === "reader-tested");
      checks = current.selectedFindingIds.map((id) => ({
        id: "verify-reader",
        findingId: id,
        label: "摘录查找与空查询",
        status: "passed",
        detail: "在独立只读阶段重新运行实际行为检查。",
        evidence: [
          {
            runId: source.runId,
            itemId: source.itemId,
            turnId: source.turnId,
            label: "阅读器行为测试",
            quote: "reader behavior passed",
            kind: "test",
          },
        ],
      }));
    }
    await tool(thread, turn, "selfme_experience_report", {
      basisRevision: current.revision,
      phase: current.phase,
      token: current.token,
      experienced: e.phase === "verify",
      summary:
        e.phase === "repair"
          ? "已实现采纳范围，进入独立验证。"
          : "摘录查找及空查询已通过实际检查。",
      findings: [],
      checks,
      changes: [],
    });
    item(thread, turn, {
      id: "reader-" + e.phase,
      type: "agentMessage",
      text:
        e.phase === "repair"
          ? "已实现初版阅读器，接下来重新检查行为。"
          : "实际查找和空查询都已验证。",
      status: "completed",
    });
    finish(thread, turn);
    return;
  }

  const e = payload.experience?.experience;
  const fixturePath = path.join(thread.cwd, "experience-fixture.json");
  if (!e) {
    const goal = payload.goal ?? "experience-ui";
    if (goal.startsWith("product-change-only")) {
      writeFileSync(
        path.join(thread.cwd, "README.md"),
        "A product change delivered without another artifact registration.\n",
      );
      item(thread, turn, {
        id: "change-delivered",
        type: "agentMessage",
        text: "已更新已有项目文件，保留原成果入口。",
        status: "completed",
      });
      finish(thread, turn);
      return;
    }
    if (goal.startsWith("discuss-finding")) {
      if (!payload.outlineContext?.includes("仅为讨论语境"))
        throw new Error("finding discussion omitted its contextual boundary");
      item(thread, turn, {
        id: "finding-discussion",
        type: "agentMessage",
        text: "这里只讨论建议的必要性和影响，不继续体验或修改文件。",
        status: "completed",
      });
      finish(thread, turn);
      return;
    }
    const scenario = goal.includes("local-delivery")
      ? "local-delivery"
      : goal.includes("opportunity-no-regression")
        ? "opportunity-no-regression"
        : goal.includes("opportunities")
          ? "opportunities"
          : goal.includes("suggestions-only")
            ? "suggestions-only"
            : goal.includes("unavailable")
              ? "unavailable"
              : goal.includes("verify-recovery")
                ? "verify-recovery"
                : goal.includes("verification")
                  ? "verification"
                  : goal.includes("slow-repair")
                    ? "slow-repair"
                    : goal.includes("slow")
                      ? "slow"
                      : "standard";
    writeFileSync(
      fixturePath,
      JSON.stringify({
        scenario,
        attempts: 0,
        repairAttempts: {},
        repairSelections: [],
      }),
    );
    writeFileSync(
      path.join(thread.cwd, "search.mjs"),
      scenario === "suggestions-only" ? SEARCH_FIXED : SEARCH_BROKEN,
    );
    const opportunities = [
      "opportunities",
      "opportunity-no-regression",
    ].includes(scenario);
    writeFileSync(
      path.join(thread.cwd, "export.mjs"),
      scenario === "suggestions-only" || opportunities
        ? EXPORT_FIXED
        : EXPORT_BROKEN,
    );
    writeFileSync(
      path.join(thread.cwd, "application-contract.test.mjs"),
      APPLICATION_TESTS +
        (scenario === "suggestions-only"
          ? `test('export-count', () => { assert.equal(JSON.parse(exportNotes(notes, notes)).total, notes.length); });\n`
          : opportunities
            ? `test('export-selection', async () => { const { exportFilteredNotes } = await import('./export.mjs'); assert.deepEqual(JSON.parse(exportFilteredNotes(notes.slice(0, 1))).notes, notes.slice(0, 1)); });\n`
            : ""),
    );
    writeFileSync(path.join(thread.cwd, "index.html"), APPLICATION_HTML);
    if (scenario === "local-delivery")
      writeFileSync(
        path.join(thread.cwd, "handoff.md"),
        "# 交付说明\n旧版要求：交接时核对已完成的事项。\n",
      );
    item(thread, turn, {
      id: "fixture-source",
      type: "agentMessage",
      text: "已准备本地应用，可从成果入口体验。",
      status: "completed",
    });
    await tool(thread, turn, "selfme_present", {
      items: [
        {
          kind: scenario === "local-delivery" ? "file" : "preview",
          title:
            scenario === "local-delivery" ? "交付说明" : "Experience Fixture",
          path: path.join(
            thread.cwd,
            scenario === "local-delivery" ? "handoff.md" : "index.html",
          ),
          url: null,
        },
      ],
    });
    finish(thread, turn);
    return;
  }
  const target = payload.targetArtifact;
  if (target?.kind === "preview") {
    if (
      target.currentState !== "running" ||
      !target.currentUrl ||
      target.previewService?.url !== target.currentUrl
    )
      throw new Error("phase input omitted the actual running static preview");
    const response = await fetch(target.currentUrl, { method: "HEAD" });
    if (!response.ok)
      throw new Error("phase input points at an unavailable static preview");
  }
  const fixture = existsSync(fixturePath)
    ? JSON.parse(readFileSync(fixturePath, "utf8"))
    : { scenario: "standard", attempts: 0 };
  if (fixture.scenario === "local-delivery" && e.phase === "discover") {
    if (target?.kind !== "file" || target.currentState !== "local")
      throw Error("The review did not receive a local deliverable.");
    const content = readFileSync(target.path, "utf8");
    item(thread, turn, {
      id: "read-handoff",
      type: "commandExecution",
      command: "cat handoff.md",
      commandActions: [{ type: "read", path: "handoff.md" }],
      aggregatedOutput: content,
      status: "completed",
      exitCode: 0,
    });
    const state = resultValue(
      await tool(thread, turn, "selfme_experience_state", {}),
    );
    const source = state.evidence.find(
      (entry) => entry.itemId === "read-handoff",
    );
    await tool(thread, turn, "selfme_experience_report", {
      basisRevision: state.experience.revision,
      phase: "discover",
      token: state.experience.token,
      experienced: false,
      summary: "已阅读交付说明，完成内容核对。",
      findings: [],
      changes: [],
      checks: [
        {
          id: "handoff-reading",
          label: "交付说明",
          status: "unavailable",
          detail: "已核对文件原文，尚无行为测试。",
          evidence: [
            {
              runId: source.runId,
              itemId: source.itemId,
              turnId: source.turnId,
              kind: "inspection",
              label: "交付说明原文",
              quote: "旧版要求",
            },
          ],
        },
      ],
    });
    finish(thread, turn);
    return;
  }
  const opportunities = ["opportunities", "opportunity-no-regression"].includes(
    fixture.scenario,
  );
  item(thread, turn, {
    id: `public-${e.phase}-${e.revision}`,
    type: "agentMessage",
    text:
      e.phase === "discover"
        ? "先实际核对已有应用的使用路径，再保留可复现的问题。"
        : e.phase === "repair"
          ? "只处理已经确认的问题，保留原来的功能范围。"
          : "重新执行原来的操作路径，逐项核对修复是否生效。",
    status: "completed",
  });
  if (fixture.scenario === "progress-probe" && e.phase === "discover") {
    const id = `progress-${e.revision}`;
    const code =
      "setTimeout(()=>import('./search.mjs').then(()=>console.log('Search module loaded')),1800)";
    const value = {
      id,
      type: "commandExecution",
      summary: "核对搜索模块",
      command: `${process.execPath} --input-type=module -e ${JSON.stringify(code)}`,
      cwd: thread.cwd,
      status: "inProgress",
      startedAtMs: Date.now(),
    };
    notify(thread, "item/started", { turnId: turn.id, item: value });
    const result = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        ["--input-type=module", "-e", code],
        { cwd: thread.cwd, stdio: ["ignore", "pipe", "pipe"] },
      );
      let output = "";
      child.stdout.on("data", (b) => (output += String(b)));
      child.stderr.on("data", (b) => (output += String(b)));
      child.on("error", reject);
      child.on("exit", (exitCode) => resolve({ output, exitCode }));
    });
    if (thread.turn !== turn) return;
    item(thread, turn, {
      ...value,
      status: result.exitCode === 0 ? "completed" : "failed",
      aggregatedOutput: result.output,
      exitCode: result.exitCode,
      completedAtMs: Date.now(),
    });
  }
  if (
    fixture.scenario === "slow" ||
    (fixture.scenario === "slow-repair" && e.phase === "repair")
  )
    await new Promise((resolve) => setTimeout(resolve, 2500));
  if (thread.turn !== turn) return;
  if (
    fixture.scenario === "verify-recovery" &&
    e.phase === "verify" &&
    fixture.attempts === 2 &&
    !e.history.some(
      (record) =>
        record.phase === "verify" &&
        record.status === "failed" &&
        record.checks.length === 0,
    )
  ) {
    // The repaired candidate is intact; the native verify turn fails before
    // producing any new functional result. Persisted old failed evidence must
    // not authorize replaying repair on the next explicit retry.
    finish(thread, turn, "failed");
    return;
  }
  const keys = ["search-reset", "export-records"];
  const selectedKeys = e.selectedFindingIds.map(
    (id) => e.findings.find((finding) => finding.id === id)?.key,
  );
  if (e.phase === "repair") {
    fixture.attempts++;
    fixture.repairAttempts ??= {};
    fixture.repairSelections ??= [];
    fixture.repairSelections.push([...selectedKeys]);
    const changes = [];
    for (const key of selectedKeys) {
      if (
        !keys.includes(key) &&
        !(fixture.scenario === "suggestions-only" && key === "export-count") &&
        !(opportunities && key === "export-selection")
      )
        throw new Error("fixture received an out-of-scope repair");
      fixture.repairAttempts[key] = (fixture.repairAttempts[key] ?? 0) + 1;
      const file = path.join(
        thread.cwd,
        key === "search-reset" ? "search.mjs" : "export.mjs",
      );
      const before = readFileSync(file, "utf8");
      const after =
        key === "search-reset"
          ? SEARCH_FIXED
          : key === "export-count"
            ? EXPORT_WITH_COUNT
            : key === "export-selection"
              ? EXPORT_FIXED +
                "\nexport const exportFilteredNotes = visible => JSON.stringify({ version: 1, notes: visible });\n"
              : ["verification", "verify-recovery"].includes(
                    fixture.scenario,
                  ) && fixture.repairAttempts[key] === 1
                ? "// Initial adjustment still fails the export contract.\n" +
                  EXPORT_BROKEN
                : EXPORT_FIXED;
      writeFileSync(file, after);
      changes.push({
        path: file,
        kind: { type: "update" },
        diff: "-" + before + "+" + after,
      });
    }
    writeFileSync(fixturePath, JSON.stringify(fixture));
    changes.push({
      path: fixturePath,
      kind: { type: "update" },
      diff: "-previous repair metadata\n+selected repair metadata",
    });
    if (fixture.scenario === "verification") {
      const changed = path.join(
        thread.cwd,
        fixture.attempts === 1 ? "repair-first.txt" : "repair-later.txt",
      );
      writeFileSync(changed, `actual fixture repair ${fixture.attempts}\n`);
      changes.push({
        path: changed,
        kind: { type: "add" },
        diff: "+actual fixture repair",
      });
    }
    item(thread, turn, {
      id: `files-${e.revision}`,
      type: "fileChange",
      status: "completed",
      changes,
    });
  }
  const results = new Map();
  const testedKeys =
    e.phase === "discover"
      ? opportunities
        ? [...keys, "export-selection"]
        : keys
      : e.phase === "verify" &&
          opportunities &&
          selectedKeys.includes("export-selection")
        ? [...selectedKeys, "export-records"]
        : selectedKeys;
  if (fixture.scenario === "unavailable") {
    const output = readFileSync(path.join(thread.cwd, "search.mjs"), "utf8");
    item(thread, turn, {
      id: `evidence-${e.phase}-${e.revision}-inspection`,
      targetUrl: target?.currentUrl,
      type: "commandExecution",
      summary: "阅读现有实现，尚未运行功能检查",
      command: "cat search.mjs",
      commandActions: [{ type: "read", path: "search.mjs" }],
      aggregatedOutput: output,
      status: "completed",
      exitCode: 0,
    });
  } else
    for (const key of testedKeys) {
      const args = [
        "--test",
        "--test-reporter=tap",
        "--test-name-pattern=^" + key + "$",
        "application-contract.test.mjs",
      ];
      const testEnvironment = { ...process.env };
      delete testEnvironment.NODE_TEST_CONTEXT;
      const executed = spawnSync(process.execPath, args, {
        cwd: thread.cwd,
        encoding: "utf8",
        timeout: 3000,
        env: testEnvironment,
      });
      if (executed.error) throw executed.error;
      const output = executed.stdout + executed.stderr;
      if (!output.includes("# tests 1") || !output.match(/(?:not )?ok \d+ - /))
        throw new Error(
          "fixture did not actually execute the selected functional test",
        );
      const id = `evidence-${e.phase}-${e.revision}-${key}`;
      results.set(key, {
        id,
        passed: executed.status === 0,
        quote:
          output.match(/(?:not )?ok \d+ - .+/)?.[0] ??
          output.trim().slice(0, 1000),
      });
      item(thread, turn, {
        id,
        targetUrl: target?.currentUrl,
        type: "commandExecution",
        summary:
          key === "search-reset"
            ? "实际运行搜索恢复检查"
            : "实际运行完整导出检查",
        command: [process.execPath, ...args].join(" "),
        aggregatedOutput: output,
        status: "completed",
        exitCode: executed.status,
      });
    }
  const read = resultValue(
    await tool(thread, turn, "selfme_experience_state", {}),
  );
  if (
    target?.kind === "preview" &&
    (read.targetArtifact?.currentState !== "running" ||
      read.targetArtifact?.currentUrl !== target.currentUrl)
  )
    throw new Error(
      "experience state did not expose this phase's actual preview URL",
    );
  if (thread.turn !== turn) return;
  const current = read.experience;
  const evidenceFor = (key) => {
    const result = results.get(key),
      source = read.evidence.find((entry) => entry.itemId === result.id);
    if (!source) throw new Error("actual test source was not available");
    return {
      runId: source.runId,
      itemId: source.itemId,
      turnId: source.turnId,
      label:
        key === "search-reset"
          ? "搜索恢复的实际功能测试"
          : "完整导出的实际功能测试",
      quote: result.quote,
      kind: "test",
    };
  };
  let findings = [],
    checks = [];
  if (fixture.scenario === "unavailable")
    checks = [
      {
        id: "application-checked",
        label: "实际使用路径",
        status: "unavailable",
        detail: "当前只有代码阅读记录，尚未运行功能检查。",
        evidence: [],
      },
    ];
  else if (e.phase === "discover") {
    for (const key of keys) {
      const result = results.get(key),
        exported = key === "export-records",
        prior =
          opportunities &&
          current.findings.find(
            (entry) => entry.key === key && entry.kind === "reproduced",
          );
      if (!result.passed)
        findings.push({
          key: prior ? "alias-" + key : key,
          ...(prior ? { priorFindingId: prior.id } : {}),
          kind: "reproduced",
          title: exported ? "完整导出遗漏部分记录" : "清空搜索未恢复完整结果",
          description: exported
            ? "筛选后导出并未保留完整数据。"
            : "清空搜索后仍停留在筛选状态。",
          steps: [
            "运行现有笔记功能的只读测试",
            exported
              ? "筛选后导出数据并核对完整记录"
              : "搜索后清空关键词并核对完整列表",
          ],
          expected: "恢复或导出全部三条原始笔记。",
          actual: "实际功能测试未取得完整记录。",
          evidence: [evidenceFor(key)],
        });
      else
        checks.push({
          id: "observe-" + key,
          ...(prior ? { findingId: prior.id } : {}),
          label: exported ? "完整导出保持通过" : "搜索恢复保持通过",
          status: "passed",
          detail: "本轮实际重跑该项功能测试，结果仍符合原约定。",
          evidence: [evidenceFor(key)],
        });
    }
    if (opportunities) {
      const request = read.followUp?.requests.find((entry) =>
        entry.text.includes("手工删掉其他笔记"),
      );
      const prior = read.followUp?.knownOpportunities.find(
        (entry) => entry.key === "export-selection",
      );
      if (!results.get("export-selection").passed) {
        findings.push({
          key: prior ? "share-filtered-list" : "export-selection",
          ...(prior ? { priorFindingId: prior.id } : {}),
          kind: "inferred",
          title: "单独导出当前筛选结果",
          description: "保留完整备份，同时可选只导出筛选的数据。",
          steps: ["筛选课程笔记", "核对分享时仍需要手工去掉其余记录"],
          expected: "可直接导出筛选结果，完整备份仍包含全部笔记。",
          actual: "只有完整备份，无法单独导出筛选结果。",
          evidence: [evidenceFor("export-selection")],
          opportunity: {
            kind: "capability",
            goal: "把筛选后的笔记发给合作者",
            existingApproach: "全量导出再手工删除无关笔记",
            benefit: "省掉分享前手工删除其他笔记的步骤。",
            validation:
              "筛选后导出一条分享记录，再单独执行完整备份并核对三条记录。",
            ...(request
              ? {
                  requests: [
                    {
                      runId: request.runId,
                      inputId: request.inputId,
                      quote: "手工删掉其他笔记",
                    },
                  ],
                }
              : {}),
          },
        });
        findings.push({
          key: "cloud-tags",
          kind: "inferred",
          title: "考虑丰富标签",
          description: "可能增加筛选维度。",
          steps: [],
          expected: "可以通过标签查找。",
          actual: "当前需求还没有证据。",
          evidence: [evidenceFor("export-records")],
        });
      }
    } else if (
      fixture.scenario === "suggestions-only" &&
      fixture.attempts === 0
    )
      findings.push({
        key: "export-count",
        kind: "inferred",
        title: "可以在导出中同时给出记录总数",
        description: "给后续核对完整性的用户提供一个可直接比较的数字。",
        steps: [],
        expected: "导出文件提供当前记录总数。",
        actual: "原有记录已全部导出，尚无单独的总数字段。",
        evidence: [evidenceFor("export-records")],
      });
    else if (findings.length)
      findings.push({
        key: "tag-filtering",
        kind: "inferred",
        title: "可考虑增加标签筛选",
        description: "这是从现有信息组织方式推导的范围外建议，本轮不新增功能。",
        steps: [],
        expected: "另行确认是否需要新增筛选维度。",
        actual: "当前保留为候选，不属于复现的缺陷。",
        evidence: [evidenceFor(keys[0])],
      });
  } else if (e.phase === "verify")
    checks = current.selectedFindingIds.flatMap((id) => {
      const finding = current.findings.find((entry) => entry.id === id),
        result = results.get(finding.key);
      const check = {
        id: "verify-" + id,
        findingId: id,
        label: finding.title,
        status: result.passed ? "passed" : "failed",
        detail: result.passed
          ? "重新执行所选功能测试，取得完整预期结果。"
          : "重新执行所选功能测试，问题仍可复现。",
        evidence: [evidenceFor(finding.key)],
      };
      if (!finding.opportunity) return [check];
      check.purpose = "outcome";
      if (fixture.scenario === "opportunity-no-regression") return [check];
      const regression = results.get("export-records");
      return [
        check,
        {
          id: "regression-" + id,
          findingId: id,
          purpose: "regression",
          label: "完整备份仍保留全部数据",
          status: regression.passed ? "passed" : "failed",
          detail: "独立重跑已有完整备份合约。",
          evidence: [evidenceFor("export-records")],
        },
      ];
    });
  const report = {
    basisRevision: current.revision,
    phase: current.phase,
    token: current.token,
    experienced: fixture.scenario !== "unavailable",
    summary:
      e.phase === "discover"
        ? "应用体验已经形成可核对记录。"
        : e.phase === "repair"
          ? "本次已确认范围的改动已完成，接下来独立复验。"
          : "已核对本次修复的实际结果。",
    findings,
    checks,
    changes: e.phase === "repair" ? ["更新已经确认的问题"] : [],
  };
  // Exercise the real optional contract only when a source-backed outline exists;
  // ordinary fixtures continue covering old reports without any outline fields.
  if (read.outline?.snapshot) {
    const features = read.outline.snapshot.groups.flatMap(
      (group) => group.features,
    );
    for (const finding of findings)
      if (features.some((feature) => feature.id === finding.key))
        finding.featureIds = [finding.key];
    for (const check of checks) {
      const finding = current.findings.find(
        (finding) => finding.id === check.findingId,
      );
      if (finding?.featureIds?.length === 1) {
        check.featureId = finding.featureIds[0];
        const feature = features.find(
          (feature) => feature.id === check.featureId,
        );
        const prior = feature?.checks.find(
          (check) => check.id === finding.key + "-contract",
        );
        if (prior) check.outlineCheckId = prior.id;
      }
    }
    if (e.phase === "verify") {
      const unrelated = features.find(
        (feature) =>
          feature.id ===
          current.findings.find(
            (finding) => finding.id === current.selectedFindingIds[0],
          )?.featureIds?.[0],
      );
      const unchecked = unrelated?.checks.find((check) =>
        check.id.endsWith("-untested"),
      );
      if (unchecked)
        checks.push({
          id: "unrelated-ui-path",
          featureId: unrelated.id,
          outlineCheckId: unchecked.id,
          label: unchecked.label,
          status: "unavailable",
          detail: "此路径不属于本次已选问题，尚未测试。",
          evidence: [],
        });
    }
    report.outline = {
      revision: read.outline.revision,
      sourceVersion: read.outline.currentVersion,
    };
  }
  const accepted = await tool(thread, turn, "selfme_experience_report", report);
  if (!accepted.success)
    item(thread, turn, {
      id: "report-error",
      type: "agentMessage",
      text: accepted.contentItems?.[0]?.text ?? "报告未采用。",
      status: "completed",
    });
  finish(thread, turn);
}
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (!request.method) {
    const callback = pending.get(request.id);
    pending.delete(request.id);
    callback?.resolve(request.result);
    return;
  }
  const reply = (result) => send({ id: request.id, result });
  if (request.method === "initialize")
    reply({ userAgent: "experience-protocol-fixture" });
  else if (request.method === "initialized") return;
  else if (request.method === "account/read")
    reply({ account: {}, requiresOpenaiAuth: false });
  else if (request.method === "model/list")
    reply({ data: [], nextCursor: null });
  else if (request.method === "config/read")
    reply({ config: nativeConfiguration(request.params.cwd) });
  else if (request.method === "configRequirements/read")
    reply({ requirements: null });
  else if (request.method === "thread/unsubscribe") {
    threads.delete(request.params.threadId);
    reply({ status: "unsubscribed" });
  } else if (request.method === "thread/start") {
    if (request.params.permissions && request.params.sandbox) {
      send({
        id: request.id,
        error: {
          code: -32602,
          message: "`permissions` cannot be combined with `sandbox`",
        },
      });
      return;
    }
    const thread = {
      id: randomUUID(),
      cwd: request.params.cwd,
      followUp:
        request.params.backgroundText === true &&
        request.params.developerInstructions?.includes("setup 引用全部请求"),
      outline: request.params.dynamicTools?.some(
        (t) => t.name === "selfme_outline_report",
      ),
      sandbox:
        request.params.sandbox ??
        nativeConfiguration(request.params.cwd).sandbox_mode,
      approvalPolicy:
        request.params.approvalPolicy ??
        nativeConfiguration(request.params.cwd).approval_policy ??
        "on-request",
      approvalsReviewer:
        request.params.approvalsReviewer ??
        nativeConfiguration(request.params.cwd).approvals_reviewer ??
        "user",
      turn: null,
    };
    threads.set(thread.id, thread);
    reply({
      thread: { id: thread.id, turns: [] },
      sandbox: {
        type:
          thread.sandbox === "read-only"
            ? "readOnly"
            : thread.sandbox === "danger-full-access"
              ? "dangerFullAccess"
              : "workspaceWrite",
      },
      approvalPolicy: thread.approvalPolicy,
      approvalsReviewer: thread.approvalsReviewer,
      ...phaseProfileResponse(request.params),
    });
  } else if (request.method === "thread/resume") {
    const thread = {
      id: request.params.threadId,
      cwd: request.params.cwd,
      outline: request.params.dynamicTools?.some(
        (t) => t.name === "selfme_outline_report",
      ),
      sandbox:
        request.params.sandbox ??
        threads.get(request.params.threadId)?.sandbox ??
        "workspace-write",
      approvalPolicy:
        request.params.approvalPolicy ??
        threads.get(request.params.threadId)?.approvalPolicy ??
        "on-request",
      approvalsReviewer:
        request.params.approvalsReviewer ??
        threads.get(request.params.threadId)?.approvalsReviewer ??
        "user",
      turn: null,
    };
    threads.set(thread.id, thread);
    reply({
      thread: { id: thread.id, turns: [] },
      sandbox: {
        type:
          thread.sandbox === "read-only"
            ? "readOnly"
            : thread.sandbox === "danger-full-access"
              ? "dangerFullAccess"
              : "workspaceWrite",
      },
      approvalPolicy: thread.approvalPolicy,
      approvalsReviewer: thread.approvalsReviewer,
      ...phaseProfileResponse(request.params),
    });
  } else if (request.method === "turn/start") {
    const thread = threads.get(request.params.threadId),
      turn = { id: randomUUID(), status: "inProgress", items: [] };
    thread.turn = turn;
    const input = request.params.input[0].text,
      payload = input.includes("{")
        ? JSON.parse(input.slice(input.indexOf("{")))
        : {};
    notify(thread, "turn/started", { turn });
    reply({ turn });
    setTimeout(
      () =>
        workflow(thread, turn, payload).catch((error) => {
          item(thread, turn, {
            id: "fixture-error",
            type: "agentMessage",
            text: String(error),
            status: "completed",
          });
          finish(thread, turn, "failed");
        }),
      25,
    );
  } else if (request.method === "turn/interrupt") {
    const thread = threads.get(request.params.threadId);
    reply({});
    if (thread?.turn) finish(thread, thread.turn, "interrupted");
  } else reply({});
});
