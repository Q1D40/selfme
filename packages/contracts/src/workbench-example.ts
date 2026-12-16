import { translateAppText } from "./localization.ts";
import type { AppLocale } from "./language.ts";

type Example = {
  exampleTask: string;
  sampleMaterials?: readonly { label: string }[];
};

const placeholder =
  /[\[【<]\s*(?:请?(?:在此处?)?(?:粘贴|填写|插入|替换|上传)|paste\b|insert\b|replace\b|your (?:text|url|file)\b)[^>\]】\n]{0,48}[\]】>]/i;
const needsLink =
  /(?:这个|下列|下[面方](?:的|这个)?|以下(?:的)?|所给的?)(?:网址|网页|链接|URL)|(?:打开|访问|浏览)(?:以下|下[面方])?(?:地址|网址|链接)\s*[:：]?\s*$|\b(?:this|the following) (?:url|link|web page)\b|\b(?:link|url) below\b/i;
const needsFile =
  /(?:根据|按照?|查看|核对|检查|读取|分析|打开|使用|整理|从|见|参照|对照|在|用)(?:我|所)?(?:提供的?|上传的?|这份|这张|这组|示例)?(?:附件|随附|附上|附带)(?!数|大小)|附件(?:里|中|的|包含|是)|(?:随附|附上|附带)的(?:文件|表格|资料|材料|合同|图片|文档)/u;
const needsFileEn =
  /\battached (?:file|document|sheet|spreadsheet|image|report|csv|pdf|table|photo|resume|data|notes|workbook)s?\b|\b(?:review|read|use|see|from|summarize) (?:the )?attachments?\b/i;
const namedInput =
  /(?:读取|根据|分析|导入|打开|核对|从|\b(?:open|read|analy[sz]e|import|from|using)\s+)\s*[「“"'\x60]?([\p{L}\p{N}_ .-]+\.(?:xlsx?|csv|tsv|pdf|docx?|pptx?|json|md|txt|png|jpe?g|webp))(?![\w.])/iu;
const dependsOnText =
  /(?:下[面方边]|以下|如下|这[段份篇])(?:的|这)?(?:一?[段份张组篇条些个])?(?:[\p{Script=Han}]{0,6}?(?:记录|纪要|原文|文字|笔记|对话|材料|资料|内容|文本|清单|数据|表格|片段|邮件|文章|反馈|简报|留言|稿子|代码|说法|话)|(?=[：:]))/u;
const dependsOnTextEn =
  /\b(?:the following (?:meeting )?(?:notes?|text|transcript|recording|data|table|list|content|email|article|passage)|(?:notes?|transcript|passage|data|text|table|email) (?:given |shown )?below)\b/i;

function includesWebAddress(text: string) {
  for (const [raw] of text.matchAll(/https?:\/\/[^\s<>"'，。；、）】]+/giu)) {
    try {
      const url = new URL(raw);
      if (url.hostname && !url.username && !url.password) return true;
    } catch {
      /* A later link may still supply the address. */
    }
  }
  return false;
}

// The author decides what the task needs. Check explicit missing references in
// the brief only. Quoted data may itself discuss missing files or ask questions.
export function workbenchExampleIssue({
  exampleTask,
  sampleMaterials = [],
}: Example): string | undefined {
  const task = exampleTask.trim();
  if (!task) return;
  const [brief, ...lines] = task.split(/\r?\n/);
  if (
    placeholder.test(brief) ||
    lines.some((line) => placeholder.exec(line)?.[0] === line.trim())
  )
    return "请把占位内容换成试用时可以直接使用的示例。";
  const hasUrl = includesWebAddress(task);
  if (!hasUrl && needsLink.test(brief))
    return "请在示例任务中补上要访问的网址。";
  const named = namedInput
    .exec(brief)?.[1]
    .trim()
    .normalize("NFC")
    .toLowerCase();
  if (
    named &&
    !hasUrl &&
    !sampleMaterials.some(({ label }) => {
      const filename = label.normalize("NFC").toLowerCase();
      if (!named.endsWith(filename)) return false;
      const prefix = named.slice(0, -filename.length);
      return !prefix || /(?:\s|[\p{Script=Han}])$/u.test(prefix);
    })
  )
    return "请添加示例中提到的文件，或修改任务里的文件名。";
  if (sampleMaterials.length) return;
  if (needsFile.test(brief) || needsFileEn.test(brief))
    return "示例提到了附件，请添加对应文件，或把材料直接写进任务并改掉附件说明。";
  if (hasUrl || lines.some((line) => line.trim())) return;
  const source = dependsOnText.exec(brief) ?? dependsOnTextEn.exec(brief);
  if (!source) return;
  // Inline quotations or a source after a colon are valid. Do not mistake a
  // question about the expected output for the underlying source.
  const tail = brief.slice(source.index + source[0].length);
  if (/[“「『"][^”」』"]+[”」』"]/u.test(brief)) return;
  if (/^\s*[:：]\s*\S/u.test(tail)) return;
  const inline = /[:：]\s*(.+)/u.exec(tail)?.[1];
  if (
    inline &&
    !/(?:什么|哪些|哪几|如何|谁|[?？]$|^(?:how|what|who|when|which)\b)/iu.test(
      inline,
    )
  )
    return;
  return "示例里提到了原文，请另起一段补上原文，或添加示例文件。";
}

export function workbenchExampleText(
  example: Example,
  locale: AppLocale,
): string {
  if (workbenchExampleIssue(example)) return "";
  return (
    example.exampleTask.trim() ||
    (example.sampleMaterials?.length
      ? translateAppText("请按工作台的要求处理示例材料。", locale)
      : "")
  );
}
