import { parseDocument, DomUtils } from "htmlparser2";
import { publicWebURL } from "./public-http.ts";

export type PublicLink = { title: string; url: string; snippet?: string };
export type PublicPage = {
  title: string;
  text: string;
  links: PublicLink[];
  scripted?: boolean;
  emptyAppRoot?: boolean;
  mainLinkCount?: number;
  searchForm?: { url: string; param: string };
};
const block =
  /^(p|div|main|article|section|aside|header|footer|nav|h[1-6]|br|hr|table|tr|li|dt|dd|pre|blockquote)$/;

export function parsePublicPage(html: string, address: string): PublicPage {
  const doc = parseDocument(html);
  const tags = DomUtils.findAll(() => true, doc.children);
  const title = DomUtils.textContent(
    tags.find((n) => n.name === "title") ?? [],
  ).trim();
  const scripted = tags.some((n) => n.name === "script");
  // Publishers often render collapsed answers from their public FAQPage data.
  // Read only named questions and accepted answers, never an application's private state.
  const faq: string[] = [];
  for (const tag of tags.filter(
    (n) =>
      n.name === "script" &&
      n.attribs.type?.toLowerCase() === "application/ld+json",
  )) {
    try {
      const data = JSON.parse(DomUtils.textContent(tag));
      const objects = Array.isArray(data) ? data : [data];
      for (const object of objects.flatMap((o) =>
        Array.isArray(o?.["@graph"]) ? [o, ...o["@graph"]] : [o],
      )) {
        if (![object?.["@type"]].flat().includes("FAQPage")) continue;
        for (const question of [object.mainEntity ?? []].flat().slice(0, 100)) {
          if (
            typeof question?.name !== "string" ||
            typeof question.acceptedAnswer?.text !== "string"
          )
            continue;
          const markup = question.acceptedAnswer.text.replace(
            /<(?:br\b[^>]*|\/(?:p|li|div|tr))>/gi,
            " ",
          );
          const answer = DomUtils.textContent(parseDocument(markup))
            .replace(/\s+/g, " ")
            .trim();
          if (answer) faq.push(question.name.trim() + "\n" + answer);
        }
      }
    } catch {
      /* Malformed optional metadata does not invalidate the page body. */
    }
  }
  for (const node of tags) {
    if (
      [
        "head",
        "title",
        "script",
        "style",
        "template",
        "noscript",
        "iframe",
        "svg",
      ].includes(node.name) ||
      Object.hasOwn(node.attribs, "hidden") ||
      node.attribs["aria-hidden"] === "true"
    )
      DomUtils.removeElement(node);
  }
  const body = DomUtils.findOne((n) => n.name === "body", doc.children) ?? doc;
  const main = DomUtils.findOne(
    (n) => n.name === "main" || n.attribs.role === "main",
    body.children,
  );
  const root =
    main && DomUtils.textContent(main).trim().length >= 90 ? main : body;
  const text: string[] = [];
  type Child = (typeof doc.children)[number];
  function collect(node: Child) {
    if (node.type === "text") {
      text.push(node.data);
      return;
    }
    if (!("children" in node)) return;
    const boundary = "name" in node && block.test(node.name);
    if (boundary) text.push("\n");
    if ("name" in node && node.name === "td") text.push(" ");
    for (const child of node.children) collect(child);
    if (boundary) text.push("\n");
  }
  for (const child of root.children) collect(child);
  const base =
    publicWebURL(
      tags.find((n) => n.name === "base")?.attribs.href ?? "",
      address,
    )?.href ?? address;
  const links: PublicLink[] = [];
  const seen = new Set<string>();
  const anchors = (n: typeof body) =>
    DomUtils.findAll((el) => el.name === "a" && !!el.attribs.href, n.children);
  let mainLinkCount = 0;
  for (const section of main ? [main, body] : [body]) {
    for (const el of anchors(section)) {
      const label = (
        DomUtils.textContent(el) ||
        el.attribs["aria-label"] ||
        el.attribs.title ||
        ""
      )
        .replace(/\s+/g, " ")
        .trim();
      if (!label || el.attribs.href.startsWith("#")) continue;
      const url = publicWebURL(el.attribs.href, base);
      if (url && !seen.has(url.href)) {
        links.push({ url: url.href, title: label.slice(0, 180) });
        seen.add(url.href);
      }
      if (links.length >= 180) break;
    }
    if (section === main) mainLinkCount = links.length;
    if (links.length >= 180) break;
  }
  // Only advertise an actual public same-origin GET search form. Never submit account or hidden fields.
  let searchForm: PublicPage["searchForm"];
  for (const form of tags.filter(
    (el) =>
      el.name === "form" &&
      (!el.attribs.method || el.attribs.method.toLowerCase() === "get"),
  )) {
    const action = publicWebURL(form.attribs.action || address, base);
    if (!action || action.origin !== new URL(address).origin) continue;
    const field = DomUtils.findOne(
      (el) =>
        el.name === "input" &&
        !!el.attribs.name &&
        (el.attribs.type === "search" ||
          (/^(?:q|s|query|search|keyword)$/i.test(el.attribs.name) &&
            /search|搜索|检索/i.test(
              [action.pathname, form.attribs.role, el.attribs.placeholder].join(
                " ",
              ),
            ))),
      form.children,
    );
    if (field) {
      searchForm = { url: action.href, param: field.attribs.name };
      break;
    }
  }
  const bodyText = text
    .join("")
    .split(/\n+/)
    .map((s) => s.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
  return {
    title,
    scripted,
    mainLinkCount,
    emptyAppRoot:
      scripted &&
      tags.some(
        (el) =>
          (["root", "app", "__next"].includes(el.attribs.id) ||
            el.name === "app-root" ||
            el.name === "main") &&
          !DomUtils.textContent(el).trim(),
      ),
    links,
    searchForm,
    text:
      !faq.length || pageRestricted(title, bodyText)
        ? bodyText
        : [
            bodyText,
            ...new Set(
              faq.filter(
                (entry) =>
                  !bodyText.includes(entry.slice(entry.indexOf("\n") + 1)),
              ),
            ),
          ]
            .filter(Boolean)
            .join("\n"),
  };
}

export function bingLinks(html: string, address: string): PublicLink[] {
  const doc = parseDocument(html);
  const rows = DomUtils.findAll(
    (n) =>
      (n.name === "li" &&
        (n.attribs.class ?? "").split(/\s+/).includes("b_algo")) ||
      n.name === "article",
    doc.children,
  );
  const results: PublicLink[] = [];
  for (const row of rows.slice(0, 24)) {
    const heading = DomUtils.findOne((n) => n.name === "h2", row.children);
    const a =
      heading &&
      DomUtils.findOne(
        (n) => n.name === "a" && !!n.attribs.href,
        heading.children,
      );
    if (!a) continue;
    let url = publicWebURL(a.attribs.href, address);
    if (url && /(^|\.)bing\.com$/i.test(url.hostname)) {
      const encoded = url.searchParams.get("u");
      url =
        url.pathname === "/ck/a" && encoded?.startsWith("a1")
          ? publicWebURL(
              Buffer.from(encoded.slice(2), "base64url").toString("utf8"),
            )
          : undefined;
    }
    if (url)
      results.push({
        url: url.href,
        title: DomUtils.textContent(a).trim(),
        snippet: DomUtils.textContent(
          DomUtils.findOne((n) => n.name === "p", row.children) ?? [],
        ).trim(),
      });
  }
  return results;
}

export function pageRestricted(title: string, text: string) {
  const lines = text.trim().split(/\n+/).filter(Boolean);
  const login = /^(?:登录|登陆|登入|请登录|log in|login|sign in)$/i;
  if (
    lines.length > 0 &&
    lines.length <= 4 &&
    lines.some((line) => login.test(line.trim())) &&
    lines.every(
      (line) =>
        login.test(line.trim()) ||
        /版权|copyright|©|all rights reserved/i.test(line),
    )
  )
    return true;
  return (
    /^(?:captcha|access denied|just a moment|verify (?:you are|you're) human|security verification|安全验证|访问被拒绝|人机验证)(?:\s*[.!…|–-].*|\s*)$/i.test(
      title.trim(),
    ) ||
    (text.length < 2800 &&
      /verify (?:that )?you are human|complete the (?:following )?(?:challenge|security (?:check|verification))|unusual traffic from your computer network|请完成(?:安全|人机)验证|请先登录后(?:查看|访问)|sign in to (?:continue|view this (?:page|content))/i.test(
        text,
      ))
  );
}
