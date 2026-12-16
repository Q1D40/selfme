import assert from "node:assert/strict";
import test from "node:test";
import { PublicResearch } from "../packages/engine/src/public-research.ts";
import {
  canDialPublic,
  publicWebURL,
  responseText,
  type PublicRequest,
} from "../packages/engine/src/public-http.ts";
import { parsePublicPage } from "../packages/engine/src/public-page.ts";
import { isSelfMeExecutionActivity } from "../packages/contracts/src/tool-identity.ts";

const ok = () => true;
function page(
  url: URL,
  value: unknown,
  type = "application/json",
  status = 200,
) {
  return {
    url: url.href,
    type,
    status,
    data: Buffer.from(
      typeof value === "string" ? value : JSON.stringify(value),
    ),
  };
}
const root = "https://publisher.example.org",
  article = root + "/article";
const articleText =
  "Field measurements are taken in daylight, weather permitting.";
const rows = ["/article", "/conditions", "/methods"].map((path) => ({
  url: root + path,
  title: "Field measurements",
  content: "Conditions for taking field measurements.",
}));

test("public search returns leads, then reads the original without creating a browser", async () => {
  const requests: string[] = [];
  const load: PublicRequest = async (url) => {
    requests.push(url.href);
    if (url.hostname === "api.mwmbl.org") return page(url, { results: rows });
    assert.equal(url.href, article);
    return page(
      url,
      "<html><title>Notice</title><body><main><p>" +
        articleText +
        '</p><a href="/contact">Contact</a></main><script>bad()</script></body></html>',
      "text/html",
    );
  };
  const engine = new PublicResearch(load, () =>
    assert.fail("A textual original should not start any renderer"),
  );
  const s = await engine.call("one", ok, {
    operation: "search",
    query: "Field measurements",
  });
  assert.equal(s.sourceKind, "search-results");
  assert.equal(s.status, "candidates");
  assert.equal((s.outboundLinks as (typeof rows)[]).length, 3);
  const result = await engine.call("one", ok, {
    operation: "read",
    url: article,
    findText: "daylight",
  });
  assert.equal(result.sourceKind, "page");
  assert.equal(result.transport, "http");
  assert.equal(result.matchFound, true);
  assert.match(String(result.snapshot), /weather permitting/);
  assert.doesNotMatch(String(result.snapshot), /bad\(\)/);
  assert.deepEqual(result.outboundLinks, [
    { url: root + "/contact", title: "Contact" },
  ]);
  assert.equal(requests.length, 2);
});
test("empty, off-topic and rate-limited indexes do not certify a source, and no subject is required", async () => {
  const requests: string[] = [];
  const engine = new PublicResearch(async (url) => {
    requests.push(url.hostname);
    if (url.hostname === "api.mwmbl.org")
      return {
        ...page(url, "", "text/plain", 429),
        headers: { "retry-after": "150" },
      };
    if (url.hostname === "www.bing.com")
      return page(
        url,
        '<li class="b_algo"><h2><a href="https://bank.example.org/">Credit cards</a></h2><p>Compare APRs</p></li>',
        "text/html",
      );
    return page(url, { query: { search: [] } });
  });
  const search = () =>
    engine.call("one", ok, { operation: "search", query: "Museum hours" });
  const first = await search();
  assert.equal(first.status, "unverified");
  assert.deepEqual(first.outboundLinks, []);
  assert.deepEqual(first.attempts, [
    { source: "Mwmbl", status: "limited", count: 0 },
    { source: "Bing", status: "unrelated", count: 0 },
    { source: "Wikipedia", status: "empty", count: 0 },
  ]);
  await search();
  assert.equal(requests.filter((s) => s === "api.mwmbl.org").length, 1);
});
test("the institution directory recognizes a localized alias and keeps its stated website ahead of a related list", async () => {
  const engine = new PublicResearch(async (url) => {
    if (url.hostname === "api.mwmbl.org") return page(url, { results: [] });
    if (url.searchParams.get("action") === "wbsearchentities")
      return page(url, {
        search: [
          { id: "Q1", label: "山川博物館", match: { text: "山川博物馆" } },
          { id: "Q2", label: "山川博物馆列表" },
        ],
      });
    return page(url, {
      entities: {
        Q1: {
          claims: { P856: [{ mainsnak: { datavalue: { value: root } } }] },
          sitelinks: { zhwiki: { title: "山川博物馆" } },
        },
        Q2: { sitelinks: { zhwiki: { title: "山川博物馆列表" } } },
      },
    });
  });
  const result = await engine.call("one", ok, {
    operation: "search",
    query: "山川博物馆 开放时间",
    subject: "山川博物馆",
  });
  assert.equal((result.outboundLinks as { url: string }[])[0].url, root + "/");
});
test("access restrictions trigger independent leads only in the same conversation", async () => {
  const engine = new PublicResearch(
    async (url) => {
      if (url.hostname === "api.mwmbl.org") return page(url, { results: rows });
      if (url.hostname === "www.bing.com")
        return page(
          url,
          '<li class="b_algo"><h2><a href="https://other.example.org/notice">Field measurements</a></h2></li>',
          "text/html",
        );
      return page(
        url,
        "<title>Just a moment...</title>Please complete the following challenge to continue",
        "text/html",
      );
    },
    () => assert.fail("An access challenge must not be rendered or retried"),
  );
  const read = { operation: "read", url: article };
  await engine.call("one", ok, {
    operation: "search",
    query: "Field measurements",
  });
  assert.equal((await engine.call("two", ok, read)).alternatives, undefined);
  const result = await engine.call("one", ok, read);
  assert.equal(result.status, "restricted");
  assert.equal(result.sourceKind, "unavailable");
  const urls = (result.alternatives as { url: string }[]).map((l) => l.url);
  assert.ok(urls.includes("https://other.example.org/notice"));
  assert.ok(!urls.includes(article));
});
test("a missing phrase offers only the publisher's actual public GET search; search pages remain leads", async () => {
  const engine = new PublicResearch(async (url) =>
    page(
      url,
      '<title>Publisher</title><p>Our visitor guide.</p><form action="/search" method="get"><input type="search" name="q"><input type="hidden" name="private" value="opaque"></form>',
      "text/html",
    ),
  );
  const result = await engine.call("r", ok, {
    operation: "read",
    url: article,
    findText: "last entry",
  });
  assert.equal(result.matchFound, false);
  assert.equal(result.siteSearchURL, root + "/search?q=last+entry");
  const leads = await engine.call("r", ok, {
    operation: "read",
    url: result.siteSearchURL,
    findText: "gallery",
  });
  assert.equal(leads.sourceKind, "search-results");
  assert.equal(leads.siteSearchURL, undefined);
  assert.equal(
    parsePublicPage(
      '<form action="https://elsewhere.example.org/search"><input name="q" type="search"></form>',
      article,
    ).searchForm,
    undefined,
  );
});
test("scripted originals use the supplied renderer and keep its final address and status", async () => {
  const engine = new PublicResearch(
    async (url) =>
      page(
        url,
        '<title>Public page</title><body><div>Loading…</div><script src="/app.js"></script></body>',
        "text/html",
      ),
    async () => ({
      url: article,
      title: "Original",
      status: 203,
      text: articleText,
      links: [],
    }),
  );
  const answer = await engine.call("r", ok, { operation: "read", url: root });
  assert.equal(answer.transport, "rendered");
  assert.equal(answer.httpStatus, 203);
  assert.equal(answer.url, article);
});
test("credentials, non-public destinations, inactive work and closed runtimes make no request", async () => {
  const engine = new PublicResearch(async () =>
    assert.fail("must not send a request"),
  );
  for (const url of [
    "file:///tmp/test",
    "https://127.0.0.1/",
    "http://[::ffff:127.0.0.1]",
    "https://10.0.0.1/",
    "https://example.org:8080/",
    "https://a:b@example.org/",
    "https://e.example.org/?access_token=example",
    "https://box.local./",
  ])
    await assert.rejects(engine.call("one", ok, { operation: "read", url }));
  await assert.rejects(
    engine.call("one", ok, {
      operation: "search",
      query: "config password=example",
    }),
  );
  await assert.rejects(
    engine.call("one", () => false, { operation: "read", url: article }),
  );
  engine.close();
  await assert.rejects(
    engine.call("one", ok, { operation: "read", url: article }),
  );
  const https = new URL(article);
  assert.equal(canDialPublic(https, "127.0.0.1"), false);
  assert.equal(canDialPublic(https, "fc00::123"), false);
  assert.equal(canDialPublic(https, "198.18.0.1"), true);
  assert.equal(publicWebURL("https://198.18.0.1/"), undefined);
  assert.equal(
    canDialPublic(new URL("http://publisher.example.org"), "198.18.0.1"),
    false,
  );
  assert.equal(
    responseText({
      url: article,
      type: "text/html;charset=gbk",
      data: Buffer.from([0xb2, 0xe2, 0xca, 0xd4]),
      status: 200,
    }),
    "测试",
  );
});
test("a site restriction uses the publisher's own search and only returns same-domain content links", async () => {
  const requests: string[] = [];
  const engine = new PublicResearch(async (url) => {
    requests.push(url.href);
    if (url.pathname === "/")
      return page(
        url,
        '<form action="/search"><input type="search" name="q"></form>',
        "text/html",
      );
    assert.equal(url.searchParams.get("q"), '"entry time"');
    return page(
      url,
      '<nav><a href="/irrelevant">Menu</a></nav><main><a href="/visiting">Guide</a><a href="https://elsewhere.example.org/ads">Ad</a><a href="/rules">Rules</a></main>',
      "text/html",
    );
  });
  const result = await engine.call("site", ok, {
    operation: "search",
    query: 'site:publisher.example.org "entry time"',
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(
    (result.outboundLinks as { url: string }[]).map((l) => l.url),
    [root + "/visiting", root + "/rules"],
  );
});
test("a successful login shell cannot serve as an original", async () => {
  const engine = new PublicResearch(async (url) =>
    page(url, "<main>登录<p>场馆版权所有</p></main>", "text/html"),
  );
  const result = await engine.call("login", ok, {
    operation: "read",
    url: article,
  });
  assert.equal(result.status, "restricted");
  assert.equal(result.snapshot, undefined);
});
test("only completed original read receipts can support claims", () => {
  const receipt = (sourceKind: string, status: string) => ({
    source: "selfme.web",
    tool: "selfme_web",
    status: "completed",
    contentItems: [
      {
        text: JSON.stringify({
          sourceKind,
          status,
          httpStatus: 200,
          snapshot: articleText,
        }),
      },
    ],
  });
  assert.ok(isSelfMeExecutionActivity(receipt("page", "read")));
  assert.ok(
    !isSelfMeExecutionActivity(receipt("search-results", "candidates")),
  );
  assert.ok(!isSelfMeExecutionActivity(receipt("unavailable", "restricted")));
});

test("publisher FAQ answers include collapsed billing conditions and leave private app data and sign-in walls alone", async () => {
  const faq = JSON.stringify({
    "@graph": [
      {
        "@type": "FAQPage",
        mainEntity: [
          {
            name: "How many seats?",
            acceptedAnswer: {
              text: "<ul><li>Up to 30 users: increments of 5</li><li>Up to 100: increments of 10</li></ul>",
            },
          },
        ],
      },
    ],
  });
  const scripts =
    '<script type="application/ld+json">' +
    faq +
    '</script><script>window.config={unpublished:"internal value"}</script>';
  const research = new PublicResearch(async (url) =>
    page(
      url,
      "<title>Pricing</title>" +
        scripts +
        (url.pathname === "/login"
          ? "<main>Log in</main>"
          : "<main>Public plans and prices</main>"),
      "text/html",
    ),
  );
  try {
    const read = await research.call("faq", ok, {
      operation: "read",
      url: root + "/pricing",
      findText: "increments of 5",
    });
    assert.equal(read.matchFound, true);
    assert.match(String(read.snapshot), /of 5 Up to 100/);
    assert.doesNotMatch(String(read.snapshot), /internal value/);
    assert.equal(
      (
        await research.call("faq", ok, {
          operation: "read",
          url: root + "/login",
        })
      ).status,
      "restricted",
    );
  } finally {
    research.close();
  }
});

test("scoped discovery follows a relevant advertised sitemap branch and returns article leads, never citations from an index", async () => {
  const hits: string[] = [];
  const load: PublicRequest = async (url) => {
    hits.push(url.href);
    if (url.pathname === "/")
      return page(url, "<main>Help Center</main>", "text/html");
    if (url.pathname === "/robots.txt")
      return page(
        url,
        "Sitemap: " + root + "/maps.xml\nSitemap: http://127.0.0.1/private",
        "text/plain",
      );
    if (url.pathname === "/maps.xml")
      return page(
        url,
        "<sitemapindex>" +
          ["/other.xml", "/boards.xml"]
            .map((p) => "<sitemap><loc>" + root + p + "</loc></sitemap>")
            .join("") +
          "</sitemapindex>",
        "application/xml",
      );
    if (url.pathname === "/boards.xml")
      return page(
        url,
        "<urlset>" +
          [
            "/unrelated",
            "/boards/exporting-data",
            "/boards/export-comments",
            "https://elsewhere.example.org/exports",
          ]
            .map(
              (p) =>
                "<url><loc>" +
                (p.startsWith("/") ? root + p : p) +
                "</loc></url>",
            )
            .join("") +
          "</urlset>",
        "application/xml",
      );
    throw Error("Unexpected request: " + url.href);
  };
  const research = new PublicResearch(load);
  try {
    const result = await research.call("scope", ok, {
      operation: "search",
      query: "site:publisher.example.org Boards export data comments",
      subject: "Boards",
    });
    assert.equal(result.sourceKind, "search-results");
    assert.deepEqual(
      new Set((result.outboundLinks as { url: string }[]).map((r) => r.url)),
      new Set([
        root + "/boards/exporting-data",
        root + "/boards/export-comments",
      ]),
    );
    assert.deepEqual(
      hits.map((s) => new URL(s).pathname),
      ["/", "/robots.txt", "/maps.xml", "/boards.xml"],
    );
  } finally {
    research.close();
  }
});
