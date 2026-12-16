import { setTimeout as delay } from "node:timers/promises";
import { DomUtils, parseDocument } from "htmlparser2";
import { webResearchSchema } from "../../contracts/src/web-research.ts";
import { isSearchResultsURL, publicSearchURL } from "./browser-policy.ts";
import {
  requestPublic,
  publicWebURL,
  responseText,
  type PublicRequest,
} from "./public-http.ts";
import {
  bingLinks,
  parsePublicPage,
  pageRestricted,
  type PublicLink,
  type PublicPage,
} from "./public-page.ts";

export type PublicRender = (
  url: string,
  signal: AbortSignal,
) => Promise<PublicPage & { url: string; status: number }>;
type Lead = PublicLink & {
  source: "Mwmbl" | "Bing" | "Wikidata" | "Wikipedia" | "Publisher";
};
type Source = Lead["source"];
type Attempt = {
  source: Source;
  status: "matched" | "empty" | "unrelated" | "unavailable" | "limited";
  count: number;
};
type SearchState = {
  query: string;
  subject?: string;
  links: Lead[];
  tried: Set<string>;
  rejected: Set<string>;
};
const segmenter = new Intl.Segmenter(undefined, { granularity: "word" });
const common = new Set(
  "a an and are as at by can do does for from how i in is it of on or the to what when where which with 的 和 是 有 在 什么 如何 官网 官方 网站".split(
    " ",
  ),
);
function words(value: string) {
  return [...segmenter.segment(value.normalize("NFKC").toLowerCase())]
    .filter((x) => x.isWordLike && !common.has(x.segment))
    .map((x) => x.segment);
}

// A publisher may expose a sitemap without offering a server-rendered search form.
// Rank actual published paths. Limit index traversal to the most relevant branches.
async function publisherPaths(
  site: URL,
  terms: string,
  subject: string | undefined,
  request: PublicRequest,
  signal: AbortSignal,
) {
  const sameHost = (input: string) => {
    const url = publicWebURL(input);
    return url?.hostname === site.hostname ? url : undefined;
  };
  const robots = await request(new URL("/robots.txt", site), signal);
  if (robots.status !== 200 || !sameHost(robots.url)) return [];
  const advertised = [
    ...responseText(robots).matchAll(/^\s*Sitemap:\s*(https?:\/\/[^\s#]+)/gim),
  ]
    .flatMap((m) => sameHost(m[1]) ?? [])
    .slice(0, 2);
  const tokens = [...new Set(words(terms))];
  const topic = words(subject ?? "");
  const match = (a: string, b: string) =>
    a === b ||
    (Math.min(a.length, b.length) >= 4 && (a.startsWith(b) || b.startsWith(a)));
  const scored = (urls: URL[], index: boolean) =>
    urls
      .map((url) => {
        let path = url.pathname;
        try {
          path = decodeURIComponent(path);
        } catch {
          /* malformed escape in a published URL */
        }
        const parts = words(path.replace(/[_-]/g, " "));
        const relevant = (
          index ? tokens : tokens.filter((t) => !topic.includes(t))
        ).filter((t) => parts.some((p) => match(p, t))).length;
        const named = topic.filter((t) =>
          parts.some((p) => match(p, t)),
        ).length;
        return {
          url,
          relevant,
          named,
          score: relevant * 3 + named * (index ? 6 : 1),
        };
      })
      .filter((hit) => hit.relevant > 0 || (index && hit.score > 0))
      .sort((a, b) => b.score - a.score);
  const candidates: URL[] = [],
    visited = new Set<string>();
  const readMap = async (url: URL, depth: number) => {
    if (visited.has(url.href) || visited.size >= 4) return;
    visited.add(url.href);
    const res = await request(url, signal);
    if (res.status !== 200 || !sameHost(res.url)) return;
    const doc = parseDocument(responseText(res), { xmlMode: true });
    const root = DomUtils.findOne(
      (n) => n.name === "urlset" || n.name === "sitemapindex",
      doc.children,
      false,
    );
    if (!root) return;
    const entries = DomUtils.getChildren(root).filter(
      (e) => "name" in e && (e.name === "url" || e.name === "sitemap"),
    );
    const urls = entries.flatMap((entry) => {
      const loc =
        "children" in entry &&
        DomUtils.findOne((n) => n.name === "loc", entry.children, false);
      return (loc && sameHost(DomUtils.textContent(loc).trim())) || [];
    });
    if (root.name === "urlset") {
      for (const candidate of urls) candidates.push(candidate);
    } else if (depth === 0) {
      const ranked = scored(urls, true);
      const topical = ranked.filter((hit) => hit.named > 0);
      const hits = (topical.length ? topical : ranked).map((hit) => hit.url);
      for (const branch of (hits.length
        ? hits
        : urls.length <= 2
          ? urls
          : []
      ).slice(0, 2)) {
        await readMap(branch, depth + 1);
        if (scored(candidates, false).length >= 2) break;
      }
    }
  };
  for (const url of advertised) {
    await readMap(url, 0);
    if (scored(candidates, false).length >= 2) break;
  }
  return scored(candidates, false)
    .slice(0, 10)
    .map(({ url }) => ({
      url: url.href,
      title: url.pathname
        .split("/")
        .filter(Boolean)
        .pop()!
        .replace(/[-_]/g, " "),
    }));
}
function ranked(
  links: PublicLink[],
  query: string,
  subject: string | undefined,
  source: Source,
): Lead[] {
  const terms = [...new Set(words(query))];
  const named = subject ? words(subject) : [];
  const byURL = new Map<string, { score: number; link: Lead }>();
  for (const candidate of links) {
    const url = publicWebURL(candidate.url);
    if (!url || !candidate.title || isSearchResultsURL(url.href)) continue;
    const title = candidate.title.slice(0, 220);
    const snippet = candidate.snippet
      ?.replace(/\s+/g, " ")
      .trim()
      .slice(0, 450);
    const haystack = new Set(
      words([title, snippet, url.hostname, url.pathname].join(" ")),
    );
    const count = terms.filter((term) => haystack.has(term)).length;
    const specific = named.filter((term) => haystack.has(term)).length;
    // Discard unrelated transport results; the model still evaluates meaning on the original.
    const enoughTerms =
      terms.length > 0 &&
      count >= Math.min(3, Math.max(1, Math.ceil(terms.length / 2)));
    const namedMatch =
      named.length > 0 && specific >= Math.ceil(named.length * 0.7);
    if (!enoughTerms && !namedMatch) continue;
    const exact =
      subject &&
      title.localeCompare(subject, undefined, { sensitivity: "base" }) === 0;
    const score = count + specific * 2 + (exact ? 20 : 0);
    if (!byURL.has(url.href))
      byURL.set(url.href, {
        score,
        link: { url: url.href, title, snippet, source },
      });
  }
  return [...byURL.values()]
    .sort((a, b) => b.score - a.score)
    .map((row) => row.link)
    .slice(0, 16);
}

export class PublicResearch {
  private searches = new Map<string, SearchState>();
  private nextIndexRequest = 0;
  private controllers = new Set<AbortController>();
  private closed = false;
  constructor(
    private request: PublicRequest = requestPublic,
    private render?: PublicRender,
  ) {}

  async call(
    scope: string,
    active: () => boolean,
    input: unknown,
  ): Promise<Record<string, unknown>> {
    const args = webResearchSchema.parse(input);
    if (this.closed || !active()) throw Error("工作已停止。");
    const controller = new AbortController();
    const watch = setInterval(() => {
      if (!active()) controller.abort();
    }, 150);
    this.controllers.add(controller);
    const signal = AbortSignal.any([
      controller.signal,
      AbortSignal.timeout(30000),
    ]);
    try {
      let result: Record<string, unknown>;
      if (args.operation === "search") {
        if (
          [args.query, args.subject ?? ""].some(
            (value) =>
              /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{12,}|(?:api[_-]?key|password|access[_-]?token|client[_-]?secret)\s*[=:]\s*\S+)/i.test(
                value,
              ) ||
              (value.match(/https?:\/\/[^\s<>]+/gi) ?? []).some(
                (address) => !publicWebURL(address),
              ),
          )
        )
          throw Error("请仅使用可公开检索的关键词。");
        const state: SearchState = {
          query: args.query,
          subject: args.subject,
          links: [],
          tried: new Set(),
          rejected: new Set(),
        };
        const attempts = await this.discover(state, signal);
        signal.throwIfAborted();
        if (!active()) throw Error("工作已停止。");
        this.searches.delete(scope);
        this.searches.set(scope, state);
        if (this.searches.size > 64)
          this.searches.delete(this.searches.keys().next().value!);
        result = {
          sourceKind: "search-results",
          status: state.links.length ? "candidates" : "unverified",
          outboundLinks: state.links,
          attempts,
          guidance: state.links.length
            ? "Read the relevant original. If the publisher's overview omits the fact, search with site:hostname and the specific terms in its language."
            : "No relevant source was established. Refine the public keywords once or report the gap.",
        };
      } else {
        result = await this.read(
          args.url,
          args.findText,
          args.offset ?? 0,
          signal,
        );
        const state = this.searches.get(scope);
        const target = publicWebURL(args.url)?.href;
        if (
          result.sourceKind === "unavailable" &&
          state &&
          target &&
          state.links.some((link) => link.url === target)
        ) {
          state.rejected.add(target);
          const attempts = await this.discover(state, signal, true);
          result.alternatives = state.links.filter(
            (link) => !state.rejected.has(link.url),
          );
          result.attempts = attempts;
        }
      }
      signal.throwIfAborted();
      if (this.closed || !active()) throw Error("工作已停止。");
      return { ...result, readAt: new Date().toISOString() };
    } finally {
      clearInterval(watch);
      this.controllers.delete(controller);
    }
  }
  close() {
    this.closed = true;
    for (const controller of this.controllers) controller.abort();
    this.searches.clear();
  }

  private async index(
    query: string,
    signal: AbortSignal,
  ): Promise<PublicLink[]> {
    const wait = Math.max(0, this.nextIndexRequest - Date.now());
    if (wait > 2500) throw Error("limited");
    this.nextIndexRequest = Date.now() + wait + 1050;
    if (wait) await delay(wait, undefined, { signal });
    const url = new URL("https://api.mwmbl.org/api/v2/search/");
    url.searchParams.set("q", query);
    const response = await this.request(url, signal);
    if (response.status === 429) {
      const retry = response.headers?.["retry-after"];
      const wait =
        retry && /^\d+$/.test(retry)
          ? Number(retry) * 1000
          : Date.parse(retry ?? "") - Date.now();
      this.nextIndexRequest = Math.max(
        this.nextIndexRequest,
        Date.now() + Math.max(1000, Number.isFinite(wait) ? wait : 60000),
      );
      throw Error("limited");
    }
    if (response.status !== 200) throw Error("unavailable");
    const payload = JSON.parse(responseText(response));
    if (!Array.isArray(payload.results)) throw Error("unavailable");
    return payload.results
      .slice(0, 80)
      .flatMap((row: Record<string, unknown>) =>
        row && typeof row.url === "string" && typeof row.title === "string"
          ? [
              {
                url: row.url,
                title: row.title,
                snippet:
                  typeof row.content === "string" ? row.content : undefined,
              },
            ]
          : [],
      );
  }
  private async directory(
    name: string,
    signal: AbortSignal,
  ): Promise<PublicLink[]> {
    const lang = /\p{Script=Han}/u.test(name) ? "zh" : "en";
    const url = new URL("https://www.wikidata.org/w/api.php");
    url.search = new URLSearchParams({
      action: "wbsearchentities",
      format: "json",
      search: name,
      language: lang,
      uselang: lang,
      limit: "3",
    }).toString();
    const results = await this.request(url, signal);
    if (results.status !== 200) throw Error("unavailable");
    const entries: {
      id: string;
      label: string;
      description?: string;
      match?: { text?: string };
    }[] = JSON.parse(responseText(results)).search;
    const matches = (Array.isArray(entries) ? entries : []).filter(
      (row) => /^Q\d+$/.test(row.id) && typeof row.label === "string",
    );
    if (!matches.length) return [];
    url.search = new URLSearchParams({
      action: "wbgetentities",
      format: "json",
      ids: matches.map((r) => r.id).join("|"),
      props: "claims|sitelinks",
      sitefilter: lang + "wiki",
    }).toString();
    const details = await this.request(url, signal);
    if (details.status !== 200) throw Error("unavailable");
    const entities = JSON.parse(responseText(details)).entities ?? {};
    const links: PublicLink[] = [];
    for (const entry of matches) {
      const data = entities[entry.id];
      const title =
        entry.match?.text?.localeCompare(name, undefined, {
          sensitivity: "base",
        }) === 0
          ? name
          : entry.label;
      for (const claim of data?.claims?.P856 ?? []) {
        const website = claim?.mainsnak?.datavalue?.value;
        if (typeof website === "string" && claim.rank !== "deprecated")
          links.push({ url: website, title, snippet: entry.description });
      }
      const article = data?.sitelinks?.[lang + "wiki"]?.title;
      if (typeof article === "string")
        links.push({
          url:
            "https://" +
            lang +
            ".wikipedia.org/wiki/" +
            encodeURIComponent(article),
          title,
          snippet: entry.description,
        });
    }
    return links;
  }
  private async discover(
    state: SearchState,
    signal: AbortSignal,
    additional = false,
  ) {
    const attempts: Attempt[] = [];
    const restriction = /(?:^|\s)site:([^\s/]+)(?=\s|$)/i.exec(state.query);
    const site = restriction && publicWebURL("https://" + restriction[1]);
    if (restriction && !site) throw Error("仅支持不含登录凭据的公开网页。");
    const withinSite = (address: string) => {
      if (!site) return true;
      const host = publicWebURL(address)?.hostname;
      const domain = site.hostname.replace(/^www\./, "");
      return host === domain || !!host?.endsWith("." + domain);
    };
    const attempt = async (
      source: Source,
      load: (s: AbortSignal) => Promise<PublicLink[]>,
      key: string = source,
    ) => {
      if (state.tried.has(key)) return;
      state.tried.add(key);
      try {
        const raw = await load(
          AbortSignal.any([
            signal,
            AbortSignal.timeout(key === "Publisher-sitemap" ? 9000 : 5000),
          ]),
        );
        const allowed = raw.filter((lead) => withinSite(lead.url));
        const matches =
          source === "Publisher"
            ? allowed.map((lead) => ({ ...lead, source }))
            : ranked(allowed, state.query, state.subject, source);
        for (const link of matches)
          if (!state.links.some((existing) => existing.url === link.url))
            state.links.push(link);
        attempts.push({
          source,
          status: matches.length
            ? "matched"
            : raw.length
              ? "unrelated"
              : "empty",
          count: matches.length,
        });
      } catch (error) {
        signal.throwIfAborted();
        attempts.push({
          source,
          status:
            error instanceof Error && error.message === "limited"
              ? "limited"
              : "unavailable",
          count: 0,
        });
      }
    };
    if (site && restriction) {
      const terms = state.query.replace(restriction[0], " ").trim();
      if (terms)
        await attempt("Publisher", async (s) => {
          const home = await this.request(site, s);
          if (home.status !== 200 || !withinSite(home.url)) return [];
          const form = parsePublicPage(responseText(home), home.url).searchForm;
          if (!form) return [];
          const address = new URL(form.url);
          address.searchParams.set(form.param, terms);
          const results = await this.request(address, s);
          if (results.status !== 200 || !withinSite(results.url)) return [];
          const page = parsePublicPage(responseText(results), results.url);
          if (pageRestricted(page.title, page.text)) throw Error("limited");
          return page.links
            .slice(0, page.mainLinkCount ?? 0)
            .filter(
              (link) =>
                !isSearchResultsURL(link.url) &&
                new URL(link.url).pathname !== "/" &&
                !/\/(?:login|logout|account|basket|checkout)(?:\/|$)/i.test(
                  new URL(link.url).pathname,
                ),
            )
            .slice(0, 12);
        });
      if (terms && state.links.length < 2)
        await attempt(
          "Publisher",
          (s) => publisherPaths(site, terms, state.subject, this.request, s),
          "Publisher-sitemap",
        );
    }
    if (!additional && state.links.length >= 2) return attempts;
    await attempt("Mwmbl", (s) => this.index(state.query, s));
    if (!site && state.subject && (additional || state.links.length < 3))
      await attempt("Wikidata", (s) => this.directory(state.subject!, s));
    if (
      additional ||
      state.links.length < 2 ||
      state.links.every((l) => l.source === "Wikidata")
    )
      await attempt("Bing", async (s) => {
        const u = new URL(publicSearchURL(state.query));
        const response = await this.request(u, s);
        if (response.status !== 200) throw Error("unavailable");
        const html = responseText(response);
        const links = bingLinks(html, response.url);
        if (!links.length) {
          const page = parsePublicPage(html, response.url);
          if (pageRestricted(page.title, page.text)) throw Error("limited");
        }
        return links;
      });
    if (
      !site &&
      (additional || !state.links.length) &&
      state.subject &&
      state.subject !== state.query &&
      !attempts.some((a) => a.source === "Mwmbl" && a.status === "limited")
    )
      await attempt(
        "Mwmbl",
        (s) => this.index(state.subject!, s),
        "Mwmbl-subject",
      );
    if (
      !site &&
      !state.links.some((link) => !state.rejected.has(link.url)) &&
      !state.subject
    )
      await attempt("Wikipedia", async (s) => {
        const lang = /\p{Script=Han}/u.test(state.query) ? "zh" : "en";
        const api = new URL("https://" + lang + ".wikipedia.org/w/api.php");
        api.search = new URLSearchParams({
          action: "query",
          list: "search",
          srsearch: state.query,
          srlimit: "5",
          format: "json",
        }).toString();
        const r = await this.request(api, s);
        if (r.status !== 200) throw Error("unavailable");
        const rows = JSON.parse(responseText(r)).query?.search;
        if (!Array.isArray(rows)) throw Error("unavailable");
        return rows.flatMap((row) =>
          typeof row?.title === "string"
            ? [
                {
                  title: row.title,
                  url: api.origin + "/wiki/" + encodeURIComponent(row.title),
                  snippet:
                    typeof row.snippet === "string"
                      ? parsePublicPage(row.snippet, api.href).text
                      : "",
                },
              ]
            : [],
        );
      });
    return attempts;
  }
  private async read(
    address: string,
    find: string | undefined,
    offset: number,
    signal: AbortSignal,
  ) {
    const url = publicWebURL(address);
    if (!url) throw Error("仅支持不含登录凭据的公开网页。");
    const failed = (
      status: string,
      httpStatus?: number,
    ): Record<string, unknown> => ({
      sourceKind: "unavailable",
      status,
      url: url.href,
      httpStatus,
    });
    let response;
    try {
      response = await this.request(
        url,
        AbortSignal.any([signal, AbortSignal.timeout(9000)]),
      );
    } catch {
      signal.throwIfAborted();
      return failed("unreachable");
    }
    if (response.status < 200 || response.status >= 300)
      return failed(
        [401, 403, 429].includes(response.status)
          ? "restricted"
          : "unavailable",
        response.status,
      );
    const html = /html/i.test(response.type);
    if (
      !html &&
      !/^(?:text\/|application\/(?:[\w.+-]+\+)?(?:json|xml)\b)/i.test(
        response.type,
      )
    )
      return failed("unsupported_format", response.status);
    const value = responseText(response);
    let page: PublicPage = html
      ? parsePublicPage(value, response.url)
      : { text: value, title: "", links: [] };
    let finalURL = response.url,
      httpStatus = response.status;
    let transport = "http";
    if (pageRestricted(page.title, page.text))
      return failed("restricted", response.status);
    if (
      page.scripted &&
      (!page.text.trim() ||
        (page.emptyAppRoot && page.text.length < 900) ||
        (page.text.length < 160 &&
          /^(?:loading|please wait|加载中|正在加载|请稍候)(?:[.\s…!！]|$)/i.test(
            page.text.trim(),
          )) ||
        (page.text.length < 900 &&
          /enable javascript|javascript (?:is )?(?:required|disabled)|请开启.{0,8}javascript/i.test(
            page.text,
          )))
    ) {
      if (!this.render) return failed("requires_rendering", response.status);
      try {
        const rendered = await this.render(response.url, signal);
        if (
          pageRestricted(rendered.title, rendered.text) ||
          [401, 403, 429].includes(rendered.status)
        )
          return failed("restricted", rendered.status);
        if (rendered.status < 200 || rendered.status >= 300)
          return failed("unavailable", rendered.status);
        page = rendered;
        finalURL = rendered.url;
        httpStatus = rendered.status;
        transport = "rendered";
      } catch {
        signal.throwIfAborted();
        return failed("requires_rendering", response.status);
      }
    }
    if (!page.text.trim())
      return failed("no_readable_content", response.status);
    const match = find
      ? page.text.toLowerCase().indexOf(find.toLowerCase(), offset)
      : -1;
    const start =
      match >= 0
        ? Math.max(offset, match - 400)
        : Math.min(offset, page.text.length);
    let siteSearchURL: string | undefined;
    if (find && match < 0 && page.searchForm && !isSearchResultsURL(finalURL)) {
      const entry = new URL(page.searchForm.url);
      entry.searchParams.set(page.searchForm.param, find);
      siteSearchURL = entry.href;
    }
    return {
      sourceKind: isSearchResultsURL(finalURL) ? "search-results" : "page",
      status: "read",
      transport,
      url: finalURL,
      httpStatus,
      title: page.title,
      snapshot: page.text.slice(start, start + 12000),
      offset: start,
      totalLength: page.text.length,
      ...(find ? { matchFound: match >= 0 } : {}),
      ...(siteSearchURL && { siteSearchURL }),
      outboundLinks: page.links.slice(0, 100),
    };
  }
}
