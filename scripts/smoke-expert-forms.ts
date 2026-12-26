import type { BrowserWindow } from "electron";
import { agentRoles } from "../packages/contracts/src/agent-roles.ts";

export const copySource = "research";
export const copyName = "教学资料调研员";
export const copySummary = "辨别教学资料的来源和适用对象。";
export const copyDuty =
  "先列出待核实的教学问题，再把每项发现标上出处和适用对象。";

export const customExpert = {
  name: "试读编辑",
  summary: "核对第一次阅读的体验。",
  instructions: "拿到指定文档后读一遍，按页码记录第一个无法理解的地方。",
};

// Both the isolated desktop renderer and the workbench exercise this same user flow.
export async function verifyExpertForms(
  view: BrowserWindow,
): Promise<{ copyId: string; customId: string }> {
  const templates = agentRoles(null).experts.map(
    ({ id, name, summary, instructions }) => ({
      id,
      name,
      summary,
      instructions,
    }),
  );

  const args = [
    copyName,
    copySummary,
    copyDuty,
    templates,
    copySource,
    customExpert,
  ];
  return view.webContents.executeJavaScript(
    "(" + exercise.toString() + ")(..." + JSON.stringify(args) + ")",
  );
}

async function exercise(
  name: string,
  summary: string,
  duty: string,
  templates: Array<{
    id: string;
    name: string;
    summary?: string;
    instructions: string;
  }>,
  sourceId: string,
  custom: typeof customExpert,
) {
  async function find<T extends HTMLElement>(
    query: () => T | null | undefined,
    description: string,
  ): Promise<T> {
    const deadline = Date.now() + 9000;
    while (Date.now() < deadline) {
      const result = query();
      if (result) return result;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error("Timed out waiting for " + description);
  }
  const element = (selector: string) =>
    find(() => document.querySelector<HTMLElement>(selector), selector);
  const waitUntil = (predicate: () => unknown, description: string) =>
    find(() => (predicate() ? document.body : null), description);
  const dialog = "dialog[open] ";
  const form = dialog + "form[data-custom-expert] ";
  const source = templates.find((role) => role.id === sourceId)!;
  const cardFor = (id: string) =>
    `[data-expert-role="${id}"][data-expert-profile="builtin"]`;
  const original = cardFor(sourceId);
  const cards = "[data-expert-role]";
  const cardCount = () => document.querySelectorAll(cards).length;
  const field = (suffix: string) => form + suffix;
  function assert(ok: unknown, description: string) {
    if (!ok) throw new Error(description);
  }
  function assertFields() {
    const labels = Array.from(
      document.querySelectorAll(dialog + ".ui-label"),
      (node) => node.textContent.trim(),
    );
    assert(
      labels.join("|") === "名称|专家职责|工作指令|执行配置",
      "Unexpected expert fields: " + labels.join(", "),
    );
  }
  const button = (scope: string, name: string) =>
    find(
      () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>(scope + "button"),
        ).find(
          (candidate) =>
            !candidate.disabled && candidate.textContent.trim() === name,
        ),
      name,
    );
  const cardNamed = (name: string) =>
    find(
      () =>
        Array.from(document.querySelectorAll<HTMLElement>(cards)).find(
          (item) => item.querySelector("strong")?.textContent === name,
        ),
      "expert card " + name,
    );
  function typeText(input: HTMLElement, text: string) {
    const proto =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value")!.set!.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  async function writeText(selector: string, text: string) {
    typeText(await element(field(selector)), text);
  }
  const toolSelect = dialog + 'button[data-role-config="profile"]';
  async function chooseTool(value: string) {
    (await element(toolSelect)).click();
    if (value === "inherit") {
      (await element(dialog + ".role-config-head button")).click();
      (await element(toolSelect)).click();
      return;
    }
    (await element(dialog + '[data-field="tool"]')).click();
    const option = await find(
      () =>
        Array.from(
          document.querySelectorAll<HTMLButtonElement>(
            dialog + '[role="menuitemradio"]',
          ),
        ).find((row) => {
          if (
            row.disabled ||
            row.querySelector("span")?.firstChild?.textContent?.trim() !== value
          )
            return false;
          const rect = row.getBoundingClientRect();
          return row.contains(
            document.elementFromPoint(
              rect.x + rect.width / 2,
              rect.y + rect.height / 2,
            ),
          );
        }),
      "CLI option " + value,
    );
    option.click();
    (await element(toolSelect)).click();
  }
  const clone = async () =>
    (await element(dialog + '[data-action="clone-expert"]')).click();
  const save = async (caption: "创建专家" | "创建副本" | "保存修改") => {
    const submit = await element(field('button[type="submit"]:not(:disabled)'));
    assert(
      submit.textContent.trim() === caption,
      "Unexpected submit action for " + caption,
    );
    submit.click();
    await find(
      () =>
        (!document.querySelector("dialog[open]") &&
          document.querySelector<HTMLElement>(cards)) ||
        null,
      "saved copy",
    );
  };
  const confirmation = 'dialog[open][role="alertdialog"] ';
  async function resolveDiscard(decision: "继续编辑" | "放弃修改") {
    (await button(confirmation, decision)).click();
    await waitUntil(
      () => !document.querySelector(confirmation.trim()),
      decision,
    );
  }
  async function waitForClosedEditor() {
    await waitUntil(
      () => !document.querySelector("dialog[open]"),
      "editor to close",
    );
  }
  (await element('.activity-rail .rail-item[aria-label="专家"]')).click();
  await element(original);
  const count = cardCount();
  assert(
    templates.length === 15 && count === 15,
    "Expected fifteen catalog experts",
  );
  const directory = await element(".expert-directory");
  const headings = () =>
    Array.from(directory.querySelectorAll("h2, h3"), (h) =>
      h.textContent.trim(),
    );
  const catalogSections = ["梳理与判断", "构思与制作", "检查与改进"];
  assert(
    catalogSections.every((label) => headings().includes(label)),
    "Expected catalog sections",
  );
  const search = await element(
    "[data-expert-directory] header input[type=search]",
  );
  typeText(search, "返工");
  await waitUntil(
    () =>
      cardCount() === 1 &&
      directory.querySelector(cardFor("workflow-improvement")),
    "find by responsibilities",
  );
  assert(
    !headings().some((label) => catalogSections.includes(label)),
    "Search should flatten the catalog",
  );
  typeText(search, "绝不会存在的专家smoke");
  await waitUntil(
    () => cardCount() === 0 && directory.textContent.includes("没有匹配的专家"),
    "no matching expert",
  );
  typeText(search, "");
  await waitUntil(
    () => cardCount() === count && headings().includes(catalogSections[0]),
    "restore catalog",
  );
  const readProfile = async (role: (typeof templates)[number]) => {
    (await element(cardFor(role.id))).click();
    const profile = await element(dialog + ".expert-profile-body");
    assertFields();
    assert(
      profile.textContent.includes(role.name) &&
        !!role.summary &&
        profile.textContent.includes(role.summary),
      "Expected the catalog identity and responsibilities of " + role.name,
    );
    assert(
      !profile.querySelector("input, textarea") &&
        !document.querySelector(dialog + ".role-remove"),
      "Original content must remain protected: " + role.name,
    );
    const details = (await element(
      dialog + "details[data-expert-instructions]",
    )) as HTMLDetailsElement;
    if (!details.open) details.querySelector("summary")!.click();
    const text = await element(dialog + "[data-instruction-text]");
    assert(
      text.textContent === role.instructions &&
        role.instructions !== role.summary,
      "The displayed work instructions should be the actual instructions of " +
        role.name,
    );
  };
  const closeProfile = async () =>
    (await element(dialog + '[aria-label="关闭窗口"]')).click();
  const newTemplates = new Map([
    ["visual-design", "视觉设计专家"],
    ["creative-planning", "创意策划专家"],
    ["workflow-improvement", "流程优化专家"],
  ]);
  const nameSelector = 'input[id$="-name"]';
  const summarySelector = 'input[id$="-summary"]';
  const instructionsSelector = 'textarea[id$="-instructions"]';
  const valueAt = async (selector: string) =>
    ((await element(field(selector))) as HTMLInputElement | HTMLTextAreaElement)
      .value;
  for (const role of templates) {
    await readProfile(role);
    const expectedName = newTemplates.get(role.id);
    if (expectedName) {
      assert(
        role.name === expectedName,
        "Unexpected original identity: " + role.id,
      );
      await clone();
      assertFields();
      assert(
        (
          await element(field(`[data-expert-origin="${role.id}"]`))
        ).textContent.includes(expectedName) &&
          (await valueAt(summarySelector)) === role.summary &&
          (await valueAt(instructionsSelector)) === role.instructions,
        "Draft should inherit the correct catalog expert: " + role.id,
      );
      await chooseTool("Qwen Code");
      assert(
        (await element(toolSelect)).textContent.includes("Qwen Code"),
        "Draft CLI selection failed",
      );
      (await button(form, "取消")).click();
      await resolveDiscard("放弃修改");
      await element(dialog + '[data-action="clone-expert"]');
      assert(
        cardCount() === count,
        "Cancelled draft leaked into directory: " + role.id,
      );
      newTemplates.delete(role.id);
    }
    await closeProfile();
  }
  assert(
    newTemplates.size === 0,
    "Expected profiles missing: " + [...newTemplates.keys()].join(", "),
  );
  await readProfile(source);
  // Re-selecting an inherited choice is intentionally a no-op. Make a real
  // change first, then pin the same tool as the current group independently.
  const selectedTool = (label: string, inherited = false) =>
    find(() => {
      const option = document.querySelector<HTMLButtonElement>(toolSelect);
      return option &&
        !option.disabled &&
        option.dataset.inherited === String(inherited) &&
        option.getAttribute("aria-label")?.includes(label)
        ? option
        : null;
    }, "saved CLI " + label);
  await chooseTool("Qwen Code");
  await selectedTool("Qwen Code");
  await chooseTool("Codex");
  await selectedTool("Codex");
  (await element(dialog + '[aria-label="关闭窗口"]')).click();
  (await element(original)).click();
  await selectedTool("Codex");
  await clone();
  (await button(form, "取消")).click();
  await element(dialog + '[data-action="clone-expert"]');
  assert(
    !document.querySelector(confirmation.trim()),
    "Untouched copy should close directly",
  );
  await clone();
  await writeText('input[id$="-name"]', "放弃的草稿");
  (await button(form, "取消")).click();
  await resolveDiscard("继续编辑");
  assert(
    (await valueAt(nameSelector)) === "放弃的草稿",
    "Continuing an edit should retain the draft",
  );
  (await element(dialog + '[aria-label="关闭窗口"]')).click();
  await resolveDiscard("放弃修改");
  await element(dialog + '[data-action="clone-expert"]');
  assert(cardCount() === count, "Cancel should not create a role");
  await clone();
  assert(
    (
      await element(field(`[data-expert-origin="${sourceId}"]`))
    ).textContent.includes(source.name),
    "Copy should identify its source",
  );
  assertFields();
  assert(
    (await valueAt(summarySelector)) === source.summary,
    "The original responsibilities should be copied",
  );
  assert(
    (await valueAt(instructionsSelector)) === source.instructions,
    "The editable copy should contain the actual original instructions",
  );
  await selectedTool("Codex");
  await writeText(nameSelector, name);
  await writeText(summarySelector, " ");
  await find(
    () =>
      document.querySelector<HTMLButtonElement>(
        field('button[type="submit"]:disabled'),
      ),
    "empty responsibilities cannot be saved",
  );
  await writeText(summarySelector, summary);
  await writeText(instructionsSelector, duty);
  await chooseTool("inherit");
  await save("创建副本");
  const copy = await cardNamed(name);
  const id = copy.dataset.expertRole!;
  assert(
    cardCount() === count + 1 && copy.dataset.expertProfile === "copy",
    "Expected exactly one independent copy",
  );
  assert(
    copy.textContent.includes(source.name),
    "Directory should identify source after renaming",
  );
  assert(
    copy.textContent.includes(summary) && !copy.textContent.includes(duty),
    "Cards should show the independently saved responsibilities",
  );
  copy.click();
  await element(field(nameSelector));
  assertFields();
  assert(
    (await valueAt(nameSelector)) === name &&
      (await valueAt(summarySelector)) === summary &&
      (await valueAt(instructionsSelector)) === duty,
    "All three editable fields should persist independently",
  );
  await selectedTool("Codex", true);
  await chooseTool("Qwen Code");
  await selectedTool("Qwen Code");
  await chooseTool("Codex");
  await selectedTool("Codex");
  await save("保存修改");
  await readProfile(source);
  await selectedTool("Codex");
  await closeProfile();

  async function openNewExpert() {
    (await button("[data-expert-directory] header ", "新建专家")).click();
    await element('[role="menu"] [data-catalog-author]');
    (await element('[role="menu"] [data-catalog-manual]')).click();
    await element(field(nameSelector));
    assertFields();
    assert(
      !(await valueAt(nameSelector)) &&
        !(await valueAt(summarySelector)) &&
        !(await valueAt(instructionsSelector)),
      "An ordinary new expert starts with three empty editable fields",
    );
    assert(
      !document.querySelector(field("[data-expert-origin]")),
      "An ordinary expert has no template source",
    );
    assert(
      !!(await element(field(summarySelector))).getAttribute("placeholder") &&
        !!(await element(field(instructionsSelector))).getAttribute(
          "placeholder",
        ),
      "Empty responsibilities and instructions should have examples",
    );
  }
  await openNewExpert();
  (await button(form, "取消")).click();
  await waitForClosedEditor();
  await openNewExpert();
  await writeText(nameSelector, "取消的新专家草稿");
  (await element(dialog.trim())).dispatchEvent(
    new Event("cancel", { cancelable: true }),
  );
  await resolveDiscard("放弃修改");
  await waitForClosedEditor();
  assert(
    cardCount() === count + 1,
    "Cancelling an ordinary draft created a role",
  );

  await openNewExpert();
  await writeText(nameSelector, "待编辑的专家");
  await writeText(summarySelector, "初始职责");
  await writeText(instructionsSelector, "只用一条原始指令。");
  await save("创建专家");
  (await cardNamed("待编辑的专家")).click();
  await element(field(nameSelector));
  assertFields();
  await writeText(nameSelector, custom.name);
  await writeText(summarySelector, custom.summary);
  await writeText(instructionsSelector, custom.instructions);
  await chooseTool("Codex");
  await save("保存修改");
  const customCard = await cardNamed(custom.name);
  assert(
    cardCount() === count + 2 &&
      customCard.textContent.includes(custom.summary) &&
      !customCard.textContent.includes(custom.instructions),
    "Ordinary expert should show its saved summary",
  );
  const customId = customCard.dataset.expertRole!;
  const personalSection = customCard.closest("section");
  assert(
    personalSection &&
      personalSection !== directory &&
      personalSection.contains(await cardNamed(name)),
    "Independent copies and self-authored experts should share the personal section",
  );
  typeText(search, custom.summary);
  await waitUntil(
    () =>
      cardCount() === 1 &&
      directory.querySelector('[data-expert-profile="custom"]'),
    "find custom responsibilities",
  );
  typeText(search, "");
  await waitUntil(() => cardCount() === count + 2, "restore all experts");
  (await cardNamed(custom.name)).click();
  assert(
    (await valueAt(instructionsSelector)) === custom.instructions,
    "Own instructions should persist",
  );
  await writeText(instructionsSelector, "这个修改不会保存。");
  const editor = await element('dialog[open][role="dialog"]');
  const bounds = editor.getBoundingClientRect();
  const outside = {
    clientX: bounds.left - 1,
    clientY: bounds.top - 1,
    bubbles: true,
  };
  editor.dispatchEvent(new PointerEvent("pointerdown", outside));
  editor.dispatchEvent(new MouseEvent("click", outside));
  await resolveDiscard("放弃修改");
  (await cardNamed(custom.name)).click();
  assert(
    (await valueAt(instructionsSelector)) === custom.instructions,
    "Cancelled edit changed saved instructions",
  );
  await writeText(instructionsSelector, "准备撤回这个修改。");
  await writeText(instructionsSelector, custom.instructions);
  (await button(form, "取消")).click();
  await waitForClosedEditor();
  const navButtons = () =>
    Array.from(
      document.querySelectorAll<HTMLButtonElement>(
        'nav[aria-label="专家分类"] button',
      ),
    );
  const selectView = async (label: string) =>
    (
      await find(
        () =>
          navButtons().find((item) =>
            item.textContent.trim().startsWith(label),
          ) ?? null,
        label,
      )
    ).click();
  for (const [label, size] of [
    ["梳理与判断", 5],
    ["构思与制作", 6],
    ["检查与改进", 4],
  ] as const) {
    await selectView(label);
    await waitUntil(
      () =>
        cardCount() === size &&
        directory.querySelector(".catalog-header h1")?.textContent === label,
      label + " cards",
    );
    const selection = navButtons().find(
      (item) => item.getAttribute("aria-current") === "page",
    );
    assert(
      selection?.querySelector(".capability-nav-count")?.textContent ===
        String(size),
      label + " count",
    );
    assert(
      headings().length === 0 &&
        !directory.querySelector(
          '[data-expert-profile="copy"], [data-expert-profile="custom"]',
        ),
      "A category should have its own preset cards and a single title",
    );
  }
  typeText(search, "配色");
  await waitUntil(() => cardCount() === 0, "unmatched within review category");
  await selectView("构思与制作");
  await waitUntil(
    () =>
      cardCount() === 1 && directory.querySelector(cardFor("visual-design")),
    "search within creation category",
  );
  typeText(search, "");
  await selectView("自定义专家");
  await waitUntil(
    () =>
      cardCount() === 2 &&
      !directory.querySelector('[data-expert-profile="builtin"]'),
    "personal experts view",
  );
  assert(
    headings().length === 0,
    "Personal view should not repeat the navigation title",
  );
  await selectView("全部专家");
  await waitUntil(
    () => cardCount() === count + 2 && headings().includes("自定义专家"),
    "restore grouped catalog",
  );
  return { copyId: id, customId };
}
