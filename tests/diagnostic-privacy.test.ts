import assert from "node:assert/strict";
import test from "node:test";
import { PassThrough } from "node:stream";
import { once } from "node:events";
import { handleCoreStderr } from "../apps/desktop/src/core-diagnostics.ts";
import { diagnosticText } from "../packages/contracts/src/diagnostic-text.ts";
import { presentError } from "../packages/contracts/src/error-presentation.ts";

const marker = "fixture-private-value";

test("diagnostics hide complete credentials in headers, CLI flags and structured errors", () => {
  const lines = [
    "HTTP 401 Unauthorized",
    "Authorization: Token " + marker,
    'Proxy-Authorization: Digest username="' +
      marker +
      '", nonce="' +
      marker +
      '"',
    "authorization: Bearer " + marker,
    "set-cookie: foo=" + marker + "; Path=/",
    JSON.stringify({ Cookie: "sid=" + marker, requestId: "req-12" }),
    JSON.stringify({ "Set-Cookie": 'user="' + marker + '"', status: 401 }),
    JSON.stringify({ apiKey: 'a"b' + marker, requestId: "req-14" }),
    "MY_API_KEY=" + marker,
    "tool --api-key " + marker + " --quiet",
    'tool --access-token "a b ' + marker + '" --debug',
    "tool --client-secret='" + marker + "' --verbose",
    "tool --token\t" + marker,
    "Authorization=Bearer " + marker,
    'api_key="cut off ' + marker,
    "Request ID: req-15",
  ].join("\r\n");
  const result = diagnosticText(lines);
  assert.ok(!result.includes(marker));
  for (const n of [
    "HTTP 401",
    "req-12",
    "req-14",
    "req-15",
    "--quiet",
    "--debug",
    "--verbose",
  ])
    assert.ok(result.includes(n), n);
  assert.equal(diagnosticText(result), result);
  for (const locale of ["zh-CN", "en"] as const) {
    const view = presentError(lines, locale);
    assert.ok(!JSON.stringify(view).includes(marker));
    assert.match(view.detail ?? "", /req-15/);
  }
});

test("ordinary diagnostics keep token counts, command options and the request ID", () => {
  const text =
    "tools --token-limit 4096 --keychain enabled\nmissing field input_tokens_details\nRequest ID: D-42";
  assert.equal(diagnosticText(text), text);
});

test("packaged hosts drain child diagnostics without relaying private output", async () => {
  const input = new PassThrough();
  const reports: string[] = [];
  handleCoreStderr(input, true, (line) => reports.push(line));
  const end = once(input, "end");
  input.end(marker + "\nprivate output with no predictable format\n");
  await end;
  assert.deepEqual(reports, []);
});

test("development diagnostics filter split credentials, retain UTF-8 and skip oversized lines", async () => {
  const input = new PassThrough();
  const reports: string[] = [];
  handleCoreStderr(input, false, (line) => reports.push(line));
  const end = once(input, "end");
  for (const byte of Buffer.from(
    "诊断\r\nAuthorization: Token " + marker + "\n",
  )) {
    input.write(Buffer.of(byte));
  }
  input.write("x".repeat(9000));
  input.end(marker + "\nRequest ID: 72\n--api-key " + marker);
  await end;
  assert.deepEqual(reports, [
    "诊断",
    "Authorization: [REDACTED]",
    "[oversized diagnostic omitted]",
    "Request ID: 72",
    "--api-key [REDACTED]",
  ]);
});
