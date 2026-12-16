import { createHash } from "node:crypto";
import { open, realpath } from "node:fs/promises";
import path from "node:path";
import { fromBufferPromise } from "yauzl";
import { verifyWordPackage, wordPreviewFileLimit } from "./preview-archives.ts";
import type {
  WorkflowCheck,
  WorkflowEvidence,
} from "../../contracts/src/workbench-workflow.ts";

type Source = { evidence: WorkflowEvidence; data: Buffer; executable: boolean };
export async function workflowPath(cwd: string, filename: string) {
  if (!path.isAbsolute(cwd)) throw Error("请提供当前工作目录内的成果文件。");
  const root = await realpath(cwd);
  const resolved = await realpath(path.resolve(root, filename)).catch(() => {
    throw Error("无法找到工作流成果文件。");
  });
  const relative = path.relative(root, resolved);
  if (
    !relative ||
    relative === ".." ||
    relative.startsWith(".." + path.sep) ||
    path.isAbsolute(relative)
  )
    throw Error("请提供当前工作目录内的成果文件。");
  return { resolved, relative: relative.split(path.sep).join("/") };
}

// Releases and observed outputs can be much larger than reports. Hash without loading them into memory.
export async function workflowFingerprint(cwd: string, filename: string) {
  const { resolved, relative } = await workflowPath(cwd, filename);
  const handle = await open(resolved, "r");
  try {
    const before = await handle.stat({ bigint: true });
    if (!before.isFile()) throw Error("请选择项目内的普通文件。");
    const hash = createHash("sha256");
    for await (const part of handle.createReadStream({ autoClose: false }))
      hash.update(part);
    const after = await handle.stat({ bigint: true });
    if (
      after.size !== before.size ||
      after.mtimeNs !== before.mtimeNs ||
      after.ctimeNs !== before.ctimeNs
    )
      throw Error("文件在核验期间发生变化，请重试。");
    return {
      evidence: {
        path: relative,
        bytes: Number(after.size),
        digest: hash.digest("hex"),
      },
      identity: after.ino
        ? String(after.dev) + "/" + String(after.ino)
        : resolved,
    };
  } finally {
    await handle.close();
  }
}

export async function workflowFile(
  cwd: string,
  filename: string,
  limit = wordPreviewFileLimit,
): Promise<Source> {
  const { resolved, relative } = await workflowPath(cwd, filename);
  const handle = await open(resolved, "r");
  try {
    const info = await handle.stat();
    if (!info.isFile() || !info.size || info.size > limit)
      throw Error(`请提供非空且不超过 ${limit / 1024 ** 2} MB 的成果文件。`);
    // Read through the same descriptor and bound even a concurrently growing file.
    const data = Buffer.alloc(info.size);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) throw Error("文件在核验期间发生变化，请重试。");
      offset += bytesRead;
    }
    const after = await handle.stat();
    if (
      after.size !== info.size ||
      after.mtimeMs !== info.mtimeMs ||
      after.mode !== info.mode
    )
      throw Error("文件在核验期间发生变化，请重试。");
    return {
      data,
      executable: Boolean(info.mode & 0o100),
      evidence: {
        path: relative,
        bytes: data.length,
        digest: createHash("sha256").update(data).digest("hex"),
      },
    };
  } finally {
    await handle.close();
  }
}

export async function wordBody(data: Buffer) {
  await verifyWordPackage(data, data.length);
  const archive = await fromBufferPromise(data, { autoClose: false });
  try {
    for await (const entry of archive.eachEntry()) {
      if (entry.fileName !== "word/document.xml") continue;
      const stream = await archive.openReadStreamPromise(entry);
      const chunks: Buffer[] = [];
      for await (const chunk of stream) chunks.push(Buffer.from(chunk));
      const xml = Buffer.concat(chunks).toString("utf8");
      const lines = Array.from(
        xml.matchAll(/<w:p(?:\s[^>]*)?>([\s\S]*?)<\/w:p>/g),
        ([, paragraph]) =>
          Array.from(
            paragraph.matchAll(/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>/g),
            (m) => m[1],
          ).join(""),
      );
      const body = lines.join("\n").replace(
        /&(?:lt|gt|quot|apos|amp);/g,
        (entity) =>
          ({
            "&lt;": "<",
            "&gt;": ">",
            "&quot;": '"',
            "&apos;": "'",
            "&amp;": "&",
          })[entity]!,
      );
      if (body.trim()) return body;
    }
    throw Error("Word 正文为空或无法读回。");
  } finally {
    archive.close();
  }
}

// Keep the first physical line, including when a quoted cell spans several lines.
export function delimitedRows(
  csv: string,
  separator = ",",
): { line: number; cells: string[] }[] {
  const rows: { line: number; cells: string[] }[] = [];
  let row: string[] = [],
    cell = "",
    quoted = false;
  let line = 1,
    start = 1;
  function finish() {
    row.push(cell.trim());
    if (row.some(Boolean)) rows.push({ line: start, cells: row });
    row = [];
    cell = "";
  }
  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (char === '"') {
      if (quoted && csv[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = !quoted;
    } else if (!quoted && char === separator) {
      row.push(cell.trim());
      cell = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && csv[i + 1] === "\n") i++;
      line++;
      if (quoted) cell += "\n";
      else {
        finish();
        start = line;
      }
    } else cell += char;
  }
  if (quoted) throw Error("报价明细 CSV 的引号未闭合。");
  finish();
  return rows;
}
// Existing quote and delivery checks use the same parser without source positions.
export const cells = (csv: string) =>
  delimitedRows(csv).map((row) => row.cells);
export function decimal(raw: string, places: number) {
  const text = raw.trim();
  if (!/^-?(?:\d{1,15}|\d{1,3}(?:,\d{3}){1,4})(?:\.\d{1,6})?$/.test(text))
    throw Error("报价明细含缺失或无效的数值。");
  const [whole, fraction = ""] = text.replace(/[-,]/g, "").split(".");
  if (fraction.length > places && /[1-9]/.test(fraction.slice(places)))
    throw Error("报价明细的数值精度超出当前复算规则。");
  return (
    BigInt(whole + fraction.slice(0, places).padEnd(places, "0")) *
    (text.startsWith("-") ? -1n : 1n)
  );
}
function priceSchedule(data: Buffer) {
  const [head = [], ...rows] = cells(
    data.toString("utf8").replace(/^\uFEFF/, ""),
  );
  const columns = [
    ["项目", "item"],
    ["数量", "quantity"],
    ["单价", "unit price", "unit_price"],
    ["金额", "amount"],
  ].map((names) => {
    const matches = head.flatMap((name, i) =>
      names.includes(name.toLowerCase()) ? [i] : [],
    );
    if (matches.length !== 1)
      throw Error("报价明细 CSV 必须各含一列项目、数量、单价和金额。");
    return matches[0];
  });
  let total = 0n,
    count = 0,
    stated: bigint | undefined;
  for (const row of rows) {
    const [label, quantity, price, amount] = columns.map((i) => row[i] ?? "");
    if (/^(?:合计|总计|total|grand total)$/i.test(label)) {
      if (stated !== undefined) throw Error("报价表含多个总计行。");
      stated = decimal(amount, 2);
      continue;
    }
    if (!label || row.length !== head.length)
      throw Error("报价明细缺少项目或列数不一致。");
    const product = decimal(quantity, 6) * decimal(price, 6);
    const cents =
      (((product < 0n ? -product : product) + 5_000_000_000n) /
        10_000_000_000n) *
      (product < 0n ? -1n : 1n);
    if (cents !== decimal(amount, 2))
      throw Error("分项金额与数量和单价的复算结果不一致：" + label);
    total += cents;
    count++;
  }
  if (!count || (stated !== undefined && stated !== total))
    throw Error("报价明细为空，或总计与分项之和不一致。");
  return { total, count };
}
export function bidTotalAmounts(body: string) {
  return Array.from(
    body
      .normalize("NFKC")
      .matchAll(
        /(?:投标总报价|投标总价|总报价|报价总额|bid total|total bid price|tender total)\s*[:：为是]?\s*(?:人民币|CNY|RMB|USD)?\s*[¥￥$]?\s*(-?[\d,]+(?:\.\d+)?)(?![\d.])/gi,
      ),
    (match) => decimal(match[1], 2),
  );
}
function checkTotal(body: string, total: bigint) {
  const amounts = bidTotalAmounts(body);
  if (!amounts.length || amounts.some((amount) => amount !== total))
    throw Error("投标函中标明的总报价与分项合计不一致或无法识别。");
}
export async function verifyWorkflowEvidence(
  check: WorkflowCheck,
  cwd: string,
  filenames: string[],
  quote: string | undefined,
  priorTotals: string[],
  english: boolean,
) {
  if (
    check === "tender" ||
    check === "covered-quote" ||
    check === "bid-document"
  )
    throw Error(
      english ? "A linked tender scope is required." : "需要关联招标范围。",
    );
  if (check === "run")
    throw Error(
      english
        ? "A witnessed evaluation is required."
        : "需要实际运行的评测记录。",
    );
  if (check === "app-walkthrough")
    throw Error(
      english
        ? "An observed app startup and walkthrough are required."
        : "需要应用启动和实际操作的观测记录。",
    );
  if (check === "api-integration")
    throw Error(
      english
        ? "An observed HTTP and browser check is required."
        : "需要实际的接口请求与页面实测记录。",
    );
  if (check === "job-delivery")
    throw Error(
      english
        ? "The referenced experience and editable Word output must be verified."
        : "需要核对经历原话并读回可编辑 Word。",
    );
  if (check === "study-plan" || check === "study-retest")
    throw Error(
      english
        ? "Verify the study time and learning evidence."
        : "需要核对学习时间、练习和实际作答。",
    );
  if (check === "campaign-delivery" || check === "campaign-update")
    throw Error(
      english
        ? "Read back campaign drafts and their sources to complete this step."
        : "需要读回活动稿件、排期和使用的出处。",
    );
  if (check === "interview-report")
    throw Error(
      english
        ? "Verify the interview quotes before delivering the report."
        : "需要从访谈记录核对引文和人数。",
    );
  if (check === "business-report" || check === "business-update")
    throw Error(
      english
        ? "Reconcile the sales and cost records first."
        : "需要先从源表核对销售、退货和单位成本。",
    );
  if (check === "release-evidence" || check === "behavior-match")
    throw Error(
      english
        ? "This step requires release or behavior verification."
        : "这一步需要核对原件或新旧软件的实际输出。",
    );
  if (check !== "review" && !filenames.length)
    throw Error("此步骤需要可读回的成果文件。");
  const files: WorkflowEvidence[] = [];
  let csv: Buffer | undefined,
    letter: string | undefined,
    document: string | undefined;
  for (const filename of filenames) {
    if (check === "file" || check === "review") {
      const { evidence } = await workflowFingerprint(cwd, filename);
      if (!evidence.bytes)
        throw Error(
          english ? "The recorded file is empty." : "核对的成果文件为空。",
        );
      if (!files.some((f) => f.path === evidence.path)) files.push(evidence);
      continue;
    }
    const { evidence, data } = await workflowFile(cwd, filename);
    if (files.some((f) => f.path === evidence.path)) continue;
    files.push(evidence);
    const ext = path.extname(filename).toLowerCase();
    if (check === "quote" && ext === ".csv") {
      if (csv) throw Error("请指定一份报价明细 CSV 和一份投标函。");
      csv = data;
    }
    if ((check === "word" || check === "quote") && ext === ".docx") {
      if (document) throw Error("请指定一份要核验的 Word 正文。");
      document = await wordBody(data);
    }
    if (check === "quote" && [".md", ".txt"].includes(ext)) {
      if (letter) throw Error("请指定一份报价明细 CSV 和一份投标函。");
      letter = data.toString("utf8");
    }
  }
  if (check === "quote") {
    if (!csv || !(document ?? letter) || files.length !== 2)
      throw Error(
        "请提供报价明细 CSV 和含总报价的投标函（Word、Markdown 或文本）。",
      );
    const { total, count } = priceSchedule(csv);
    checkTotal((document ?? letter)!, total);
    const absolute = (total < 0n ? -total : total).toString().padStart(3, "0");
    const display =
      (total < 0n ? "-" : "") +
      absolute.slice(0, -2) +
      "." +
      absolute.slice(-2);
    return {
      files,
      quoteTotal: display,
      verified: english
        ? count + " lines reconciled; bid total " + display
        : "已逐行复算 " + count + " 项，投标函总报价一致 · " + display,
    };
  }
  if (check === "word") {
    if (
      !document ||
      !quote ||
      !document.replace(/\s+/g, "").includes(quote.replace(/\s+/g, ""))
    )
      throw Error("在 Word 正文中没有读到所引用的原文。");
    for (const total of priorTotals) checkTotal(document, decimal(total, 2));
  }
  return {
    files,
    verified:
      check === "review"
        ? english
          ? "Source and judgment recorded"
          : "已记录依据与专业判断"
        : check === "word"
          ? english
            ? "Word passage verified"
            : "已读回并核对 Word 正文"
          : english
            ? "File contents read back"
            : "已读回成果文件",
  };
}
