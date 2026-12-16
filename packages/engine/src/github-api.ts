import { z } from "zod";

// Public identifier of the GitHub App registered by the SelfMe maintainer.
const clientId = "Iv23liyBdSzV9xbUAWFx";
const appId = 5938712;
const githubWeb = "https://github.com";
const apiOrigin = "https://api.github.com";
const namePart = z.string().regex(/^(?!\.{1,2}$)[a-z\d_.-]{1,100}$/i);
const repositoryName = z.string().refine((value) => {
  const parts = value.split("/");
  return (
    parts.length === 2 &&
    parts.every((part) => namePart.safeParse(part).success)
  );
});
const positive = z.number().int().positive();
const repository = z.object({
  id: positive,
  full_name: repositoryName,
  private: z.boolean(),
  stargazers_count: z.number().int().nonnegative().nullish(),
});
const installation = z.object({ id: positive, app_id: positive });
const device = z.object({
  device_code: z.string().min(1).max(256),
  user_code: z.string().regex(/^[A-Z0-9-]{4,32}$/i),
  expires_in: positive.max(3600),
  interval: positive.max(120),
});
const issued = z.object({
  access_token: z
    .string()
    .regex(/^ghu_[a-z\d]+$/i)
    .max(256),
  refresh_token: z
    .string()
    .regex(/^ghr_[a-z\d]+$/i)
    .max(256),
  expires_in: positive,
  refresh_token_expires_in: positive,
});
export const githubCredentials = z
  .object({
    accessToken: issued.shape.access_token,
    refreshToken: issued.shape.refresh_token,
    expiresAt: positive,
    refreshExpiresAt: positive,
  })
  .strict();
export type GitHubCredentials = z.infer<typeof githubCredentials>;
export type GitHubDevice = z.infer<typeof device>;
type RemoteRepository = z.infer<typeof repository>;

export const githubToolInput = z
  .object({
    operation: z.enum([
      "repositories",
      "repository",
      "issues",
      "issue",
      "pull_requests",
      "pull_request",
      "file",
    ]),
    repository: repositoryName.optional(),
    page: positive.max(1000).optional(),
    number: positive.optional(),
    path: z
      .string()
      .max(1000)
      .refine((value) =>
        value
          .split("/")
          .every(
            (part) =>
              part &&
              part !== "." &&
              part !== ".." &&
              !/[\\\x00-\x1f\x7f]/.test(part),
          ),
      )
      .optional(),
  })
  .strict();
type GitHubToolInput = z.infer<typeof githubToolInput>;

const account = z.object({ login: namePart });
const detail = repository.extend({
  description: z.string().nullable(),
  default_branch: z.string(),
  archived: z.boolean(),
});
const item = z.object({
  number: positive,
  title: z.string(),
  state: z.string(),
  user: z.object({ login: z.string().min(1).max(120) }).nullable(),
  updated_at: z.string(),
  body: z.string().nullable().optional(),
  pull_request: z.object({}).optional(),
  merged: z.boolean().optional(),
});
const file = z.object({
  type: z.literal("file"),
  path: z.string(),
  size: z.number().int().nonnegative(),
  encoding: z.literal("base64"),
  content: z.string(),
});
const expiredErrors = new Set([
  "bad_refresh_token",
  "incorrect_client_credentials",
  "expired_token",
  "bad_verification_code",
  "invalid_grant",
]);
const expiredText = "GitHub 授权已失效，请重新连接。";
const networkText = "无法连接 GitHub，请检查网络后重试。";
const malformedText = "GitHub 返回了无法识别的结果，请重试。";
const maxFileSize = 48 * 1024;

export class GitHubAuthorizationExpired extends Error {
  constructor() {
    super(expiredText);
  }
}

function readAs<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw Error(malformedText);
  return parsed.data;
}

function tokenError(input: unknown): string | undefined {
  return typeof input === "object" &&
    input &&
    "error" in input &&
    typeof input.error === "string"
    ? input.error
    : undefined;
}

function tokens(input: unknown, now: number): GitHubCredentials {
  const parsed = readAs(issued, input);
  return {
    accessToken: parsed.access_token,
    refreshToken: parsed.refresh_token,
    expiresAt: now + parsed.expires_in * 1000,
    refreshExpiresAt: now + parsed.refresh_token_expires_in * 1000,
  };
}

async function readJSON(response: Response): Promise<unknown> {
  if (!response.body) throw Error(malformedText);
  const reader = response.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 4 * 1024 * 1024) {
        await reader.cancel();
        throw Error("GitHub 返回的内容超过读取上限。");
      }
      parts.push(part.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return JSON.parse(Buffer.concat(parts).toString("utf8")) as unknown;
  } catch {
    throw Error(malformedText);
  }
}

export class GitHubAPI {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  private async request(url: string, init: RequestInit, signal: AbortSignal) {
    try {
      return await this.fetcher(url, {
        ...init,
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(12000)]),
      });
    } catch {
      signal.throwIfAborted();
      throw Error(networkText);
    }
  }

  private async oauth(
    route: string,
    values: Record<string, string>,
    signal: AbortSignal,
  ) {
    const response = await this.request(
      githubWeb + route,
      {
        method: "POST",
        headers: { Accept: "application/json" },
        body: new URLSearchParams({ client_id: clientId, ...values }),
      },
      signal,
    );
    const data = await readJSON(response);
    if (!response.ok && !tokenError(data)) throw Error(networkText);
    return data;
  }

  async device(signal: AbortSignal) {
    const data = await this.oauth(
      "/login/device/code",
      { scope: "offline_access" },
      signal,
    );
    if (tokenError(data)) throw Error("GitHub 暂未提供授权码，请重试。");
    return readAs(device, data);
  }

  async poll(code: string, now: () => number, signal: AbortSignal) {
    const data = await this.oauth(
      "/login/oauth/access_token",
      {
        grant_type: "urn:ietf:params:oauth:grant-type:device_code",
        device_code: code,
      },
      signal,
    );
    const error = tokenError(data);
    if (error === "authorization_pending" || error === "slow_down")
      return error;
    if (error === "access_denied") throw Error("GitHub 授权已取消。");
    if (error === "expired_token")
      throw Error("GitHub 授权码已过期，请重新连接。");
    if (error) throw Error("GitHub 未完成授权，请重试。");
    return tokens(data, now());
  }

  async refresh(refreshToken: string, now: () => number, signal: AbortSignal) {
    const data = await this.oauth(
      "/login/oauth/access_token",
      {
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      },
      signal,
    );
    const error = tokenError(data);
    if (error && expiredErrors.has(error))
      throw new GitHubAuthorizationExpired();
    if (error) throw Error("GitHub 暂未续期，请稍后重试。");
    return tokens(data, now());
  }

  private async get(route: string, accessToken: string, signal: AbortSignal) {
    const response = await this.request(
      apiOrigin + route,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${accessToken}`,
          "X-GitHub-Api-Version": "2026-03-10",
          "User-Agent": "SelfMe",
        },
      },
      signal,
    );
    if (!response.ok) {
      await response.body?.cancel();
      if (response.status === 401) throw new GitHubAuthorizationExpired();
      if (
        response.status === 429 ||
        response.headers.get("x-ratelimit-remaining") === "0"
      )
        throw Error("GitHub 请求次数暂时达到上限，请稍后重试。");
      if (response.status === 403 || response.status === 404)
        throw Error("GitHub 资料不可访问，请核对仓库权限或资料链接。");
      throw Error(networkText);
    }
    return {
      data: await readJSON(response),
      next: /\brel="next"/.test(response.headers.get("link") ?? ""),
    };
  }

  async account(token: string, signal: AbortSignal) {
    return readAs(account, (await this.get("/user", token, signal)).data).login;
  }

  private async pages<T>(
    route: string,
    schema: z.ZodType<T[]>,
    token: string,
    signal: AbortSignal,
  ) {
    const values: T[] = [];
    for (let page = 1; page <= 100; page++) {
      const { data, next } = await this.get(
        `${route}?per_page=100&page=${page}`,
        token,
        signal,
      );
      values.push(...readAs(schema, data));
      if (!next) return values;
    }
    throw Error("GitHub 仓库授权范围过大，请减少所选仓库后重试。");
  }

  async repositories(token: string, signal: AbortSignal) {
    const installs = await this.pages(
      "/user/installations",
      z
        .object({ installations: z.array(installation) })
        .transform((page) => page.installations),
      token,
      signal,
    );
    const repositories = new Map<string, RemoteRepository>();
    const ours = installs.filter((value) => value.app_id === appId);
    for (const install of ours) {
      const rows = await this.pages(
        `/user/installations/${install.id}/repositories`,
        z
          .object({ repositories: z.array(repository) })
          .transform((page) => page.repositories),
        token,
        signal,
      );
      for (const row of rows)
        repositories.set(row.full_name.toLowerCase(), row);
    }
    return [...repositories.values()].sort((a, b) =>
      a.full_name.localeCompare(b.full_name),
    );
  }

  async read(
    input: GitHubToolInput,
    name: string,
    token: string,
    signal: AbortSignal,
  ) {
    const route = `/repos/${name.split("/").map(encodeURIComponent).join("/")}`;
    const url = `${githubWeb}/${name}`;
    if (input.operation === "repository") {
      const row = readAs(detail, (await this.get(route, token, signal)).data);
      return {
        name,
        url,
        private: row.private,
        description: row.description,
        defaultBranch: row.default_branch,
        archived: row.archived,
        starCount: row.stargazers_count ?? null,
      };
    }
    if (input.operation === "file") {
      const resource = input.path
        ? `/contents/${input.path.split("/").map(encodeURIComponent).join("/")}`
        : "/readme";
      const value = readAs(
        file,
        (await this.get(route + resource, token, signal)).data,
      );
      if (value.size > maxFileSize)
        throw Error("GitHub 文件超过读取上限，请选择较小的文本文件。");
      const bytes = Buffer.from(value.content, "base64");
      if (bytes.length !== value.size) throw Error(malformedText);
      let text: string;
      try {
        text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
        if (text.includes("\0")) throw Error();
      } catch {
        throw Error("此文件无法作为 UTF-8 文本读取。");
      }
      return {
        repository: name,
        path: value.path,
        url: `${url}/blob/HEAD/${value.path.split("/").map(encodeURIComponent).join("/")}`,
        text,
      };
    }
    const pull =
      input.operation === "pull_requests" || input.operation === "pull_request";
    const collection = pull ? "pulls" : "issues";
    function present(row: z.infer<typeof item>, includeBody: boolean) {
      return {
        number: row.number,
        title: row.title,
        state: row.state,
        author: row.user?.login,
        updatedAt: row.updated_at,
        url: `${url}/${pull ? "pull" : "issues"}/${row.number}`,
        ...(includeBody
          ? {
              body: row.body?.slice(0, 24000) ?? "",
              truncated: (row.body?.length ?? 0) > 24000,
            }
          : {}),
        ...(typeof row.merged === "boolean" ? { merged: row.merged } : {}),
      };
    }
    if (input.operation === "issue" || input.operation === "pull_request") {
      if (!input.number) throw Error("请指定要读取的 GitHub 编号。");
      const result = readAs(
        item,
        (
          await this.get(
            `${route}/${collection}/${input.number}`,
            token,
            signal,
          )
        ).data,
      );
      if (!pull && result.pull_request)
        throw Error("这个编号属于拉取请求，请按拉取请求读取。");
      return present(result, true);
    }
    const page = input.page ?? 1;
    const result = await this.get(
      `${route}/${collection}?state=all&per_page=25&page=${page}`,
      token,
      signal,
    );
    return {
      repository: name,
      items: readAs(z.array(item), result.data)
        .filter((row) => pull || !row.pull_request)
        .map((row) => present(row, false)),
      nextPage: result.next ? page + 1 : null,
    };
  }
}
