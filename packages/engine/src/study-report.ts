import type {
  StudyExcerpt,
  StudyGrade,
  StudyReceipt,
} from "../../contracts/src/study-workflow.ts";

const escape = (value: string | number) =>
  String(value).replace(
    /[&<>"']/gu,
    (char) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        char
      ]!,
  );
export function studyReport(proof: StudyReceipt) {
  const locale = proof.language;
  const en = locale === "en";
  const t = (zh: string, english: string) => (en ? english : zh);
  const minute = (value: number) => t(value + " 分钟", value + " min");
  const dayName = (day: number) => t(`第 ${day} 天`, `Day ${day}`);
  const topicNames = new Map(
    proof.topics.map((topic) => [topic.id, topic.name]),
  );
  const topicName = (id: string) => escape(topicNames.get(id) ?? id);
  const questions = new Map(
    proof.questions.map((question) => [question.id, question]),
  );
  const days = new Map(
    proof.schedule.map((entry) => [entry.day, entry.blocks]),
  );
  const availability = new Map(
    proof.availability.exceptions?.map((item) => [item.day, item.minutes]),
  );
  const adjustment = proof.adjustment;
  const dayDates =
    proof.availability.start &&
    new Date(proof.availability.start + "T00:00:00Z").getTime();
  const dates =
    dayDates === undefined
      ? undefined
      : new Intl.DateTimeFormat(locale, {
          dateStyle: "medium",
          timeZone: "UTC",
        });
  const label = (source: StudyExcerpt) =>
    [
      source.source,
      source.sheet,
      source.column
        ? source.column + source.at
        : source.unit === "paragraph"
          ? t(`第 ${source.at} 段`, `Paragraph ${source.at}`)
          : t(`第 ${source.at} 行`, `Line ${source.at}`),
    ]
      .filter((part): part is string => !!part)
      .map(escape)
      .join(" / ");
  const quote = (source: StudyExcerpt) =>
    `<blockquote>${escape(source.quote)}<cite>${label(source)}</cite></blockquote>`;
  const grades: Record<StudyGrade, string> = {
    match: t("答案一致", "Answer matches"),
    miss: t("需要补练", "Review needed"),
    review: t("待核对", "Review the answer"),
  };
  const activity = {
    learn: t("学习", "Study"),
    practice: t("练习", "Practice"),
    review: t("复习", "Review"),
    retest: t("复测", "Retest"),
  };
  const attemptHTML = proof.attempts.length
    ? `<section aria-labelledby="retests"><h2 id="retests">${t("复测记录", "Retest results")}</h2>
    <ul class="retests">${proof.attempts
      .map(
        (
          attempt,
        ) => `<li><strong>${dayName(attempt.day)} · ${topicName(questions.get(attempt.question)!.topic)}</strong>
      <p>${escape(attempt.question)} · ${t("你的作答", "Your answer")} <strong>${escape(attempt.answer)}</strong> · <span class="${attempt.grade}">${grades[attempt.grade]}</span></p>
      ${quote(attempt.source)}</li>`,
      )
      .join("")}</ul></section>`
    : "";
  const adaptation = adjustment
    ? `<section class="notice" aria-labelledby="replan"><h2 id="replan">${t("复测后调整", "After the retest")}</h2>
    <p>${t(`保留第 1–${adjustment.day} 天的安排。`, `Days 1–${adjustment.day} retain their original schedule.`)}</p>
    ${
      adjustment.additions.length
        ? `<ul>${adjustment.additions
            .map(
              (item) => `<li>
      <a href="#day-${item.day}">${dayName(item.day)}</a> ${t(`为${topicName(item.topic)}安排 ${minute(item.minutes)}补练`, `${minute(item.minutes)} to review ${topicName(item.topic)}`)}
      ${item.from ? `<small>${t(`（从${topicName(item.from)}的常规复习中调出）`, `(from the existing ${topicName(item.from)} review)`)}</small>` : ""}
    </li>`,
            )
            .join("")}</ul>`
        : ""
    }
    ${adjustment.deferred.length ? `<p>${t("剩余时段没有合适的余量，以下知识点待安排补练。", "The remaining sessions have no room for these reviews.")} ${adjustment.deferred.map(topicName).join("、")}</p>` : ""}
    </section>`
    : "";
  const timeline = Array.from(
    { length: Math.ceil(proof.availability.days / 7) },
    (_, index) => {
      const from = index * 7 + 1;
      const to = Math.min(proof.availability.days, from + 6);
      const group = Array.from({ length: to - from + 1 }, (_, i) => {
        const day = from + i;
        const blocks = days.get(day) ?? [];
        const cap = availability.get(day) ?? proof.availability.minutes;
        const total = blocks.reduce((sum, block) => sum + block.minutes, 0);
        const date =
          dates?.format(Number(dayDates) + (day - 1) * 86_400_000) ?? "";
        return `<li id="day-${day}" data-study-day="${day}" data-minutes="${total}" data-available="${cap}">
        <div class="day"><strong>${dayName(day)}</strong> ${date && `<small>${escape(date)}</small>`}
          <small>${cap ? t(`${total} / ${cap} 分钟`, `${total} / ${cap} min`) : t("休息日", "Rest day")}</small></div>
        ${
          blocks.length
            ? `<ul class="blocks">${blocks
                .map(
                  (block) => `<li>
          <strong>${topicName(block.topic)} <small>${activity[block.activity]} · ${minute(block.minutes)}</small></strong>
          <p>${escape(block.detail)}</p>
          ${block.questions?.map((id) => `<a class="question-link" href="#question-${id}">${escape(id)}</a>`).join(" ") ?? ""}
        </li>`,
                )
                .join("")}</ul>`
            : `<p class="free">${cap ? t("留作机动", "Open for flexible study") : t("当天不安排学习", "No study scheduled")}</p>`
        }
        </li>`;
      }).join("");
      const next = Math.min(
        proof.availability.days,
        adjustment ? adjustment.day + 1 : 1,
      );
      const open = next >= from && next <= to;
      return `<details class="week"${open ? " open" : ""}><summary><strong>${t(`第 ${index + 1} 周`, `Week ${index + 1}`)}</strong>
      <span>${t(`第 ${from}–${to} 天`, `Days ${from}–${to}`)}</span></summary><ol>${group}</ol></details>`;
    },
  ).join("");
  const focus = proof.topics
    .map(
      (
        topic,
      ) => `<article class="focus"><h3>${escape(topic.name)}</h3><p>${escape(topic.focus)}</p>
    ${topic.evidence.length ? `<details><summary>${t("查看错题依据", "View source notes")}</summary>${topic.evidence.map(quote).join("")}</details>` : ""}</article>`,
    )
    .join("");
  const practice = proof.questions.length
    ? `<section aria-labelledby="practice"><h2 id="practice">${t("练习与题解", "Practice and solutions")}</h2>
    ${proof.questions
      .map((question) => {
        const answer = question.answer;
        const solution =
          answer.kind === "computed"
            ? `<p data-study-answer="${question.id}">${escape(answer.calculation)} ${answer.calculation.includes("÷") ? "=" : "→"} <strong>${escape(answer.value)}</strong></p>`
            : answer.kind === "reference"
              ? quote(answer.source)
              : `<p>${t("待对照参考答案或人工核对。", "Compare with a reference answer or review it yourself.")}</p>`;
        return `<article class="exercise" id="question-${question.id}"><h3>${escape(question.id)} <small>${topicName(question.topic)}</small></h3>
        ${quote(question.problem)}
        <details><summary>${t("查看答案与题解", "Show answer and reasoning")}</summary>
        ${solution}${question.explanation ? `<p>${escape(question.explanation)}</p>` : ""}
        ${question.initial ? `<p><span class="${question.initial.grade}">${grades[question.initial.grade]}</span></p>${quote(question.initial.excerpt)}` : ""}
        </details></article>`;
      })
      .join("")}</section>`
    : "";

  return `<!doctype html>
  <html lang="${locale}"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${escape(proof.title)}</title>
  <style>
    :root{color-scheme:light dark;--ink:#1e302b;--muted:#4f655d;--paper:#f6f8f6;--surface:#fff;--line:#dae5de;--accent:#17664d;--soft:#e9f4ee;--warn:#963e24}
    @media(prefers-color-scheme:dark){:root{--ink:#e3eee8;--muted:#adc0b5;--paper:#14211c;--surface:#1c2d24;--line:#35483d;--accent:#8bd5b2;--soft:#243f32;--warn:#ffbc9f}}
    *{box-sizing:border-box}body{margin:0;padding:clamp(16px,3.5vw,38px);background:var(--paper);color:var(--ink);font:15px/1.56 system-ui,sans-serif;overflow-wrap:anywhere}
    main{max-width:760px;margin:auto}header,section{margin-bottom:28px}h1{font-size:clamp(24px,4vw,34px);line-height:1.2;margin:0 0 8px}h2{margin:0 0 12px;font-size:19px}
    h3{font-size:15px;margin:0 0 6px}p{margin:5px 0}a{color:var(--accent);text-underline-offset:3px}small,cite,.meta,summary span{color:var(--muted)}
    nav{display:flex;flex-wrap:wrap;gap:6px 14px;margin:12px 0 0}section.notice{padding:14px 16px;background:var(--soft);border-radius:12px}
    .notice p{margin:0}.notice ul,.retests{padding-inline-start:22px;margin-bottom:0}
    .week,.focus,.exercise{background:var(--surface);border:1px solid var(--line);border-radius:10px;margin-bottom:9px;padding:12px 14px}
    .week>summary{display:flex;gap:12px;cursor:pointer}.week>summary:after{content:"+";margin-left:auto;color:var(--muted)}
    .week[open]>summary:after{content:"−"}.week ol,.blocks{list-style:none;margin:0;padding:0}.week ol>li{padding:12px 0;border-top:1px solid var(--line);scroll-margin-top:12px}
    .week ol>li:first-child{margin-top:12px}.week ol>li:last-child{padding-bottom:0}.week li:target,.exercise:target{outline:2px solid var(--accent);outline-offset:2px;border-radius:5px}
    .day{display:flex;gap:6px 10px;align-items:baseline;flex-wrap:wrap}.day small:last-child{margin-left:auto;font-variant-numeric:tabular-nums}
    .blocks{padding-inline-start:12px;border-inline-start:2px solid var(--line);margin-top:7px}.blocks li+li{margin-top:8px}.blocks strong small{margin-left:5px;font-weight:400}
    .free{color:var(--muted)}.question-link{font-size:13px;margin-inline-end:5px}
    blockquote{margin:7px 0;padding-inline-start:10px;border-inline-start:2px solid var(--line)}cite{display:block;font:12px/1.6 system-ui,sans-serif;margin-top:2px}
    details summary{cursor:pointer}.focus details,.exercise details{margin-top:8px}.retests li+li{margin-top:12px}.miss{color:var(--warn)}.match{color:var(--accent)}
  </style>
  <main><header><h1>${escape(proof.title)}</h1><p class="meta">${t(
    `${proof.availability.days} 天 · 每天最多 ${proof.availability.minutes} 分钟`,
    `${proof.availability.days} days · ${proof.availability.minutes} min per day by default`,
  )}</p>
    <nav><a href="#schedule">${t("每日安排", "Daily schedule")}</a><a href="#focus">${t("复习重点", "Priority topics")}</a>
    ${practice ? `<a href="#practice">${t("练习与题解", "Practice and solutions")}</a>` : ""}
    ${attemptHTML ? `<a href="#retests">${t("复测记录", "Retest results")}</a>` : ""}</nav></header>
  ${adaptation}
  <section aria-labelledby="schedule"><h2 id="schedule">${t("每日安排", "Daily schedule")}</h2>${timeline}</section>
  <section aria-labelledby="focus"><h2 id="focus">${t("复习重点", "Priority topics")}</h2>${focus}</section>
  ${practice}${attemptHTML}</main></html>\n`;
}
