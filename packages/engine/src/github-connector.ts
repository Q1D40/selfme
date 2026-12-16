import { setTimeout as delay } from "node:timers/promises";
import type {
  GitHubBrowserPage,
  GitHubConnectionView,
  GitHubConnectorAction,
} from "../../contracts/src/github-connector.ts";
import {
  GitHubAPI,
  GitHubAuthorizationExpired,
  githubCredentials,
  githubToolInput,
  type GitHubCredentials,
  type GitHubDevice,
} from "./github-api.ts";

import type { ConnectorCredentialStorage } from "./connector-credentials.ts";

type Repositories = Awaited<ReturnType<GitHubAPI["repositories"]>>;
const empty = () => ({ repositoryCount: 0, repositories: [] });

export class GitHubConnector {
  private state: GitHubConnectionView = { status: "disconnected", ...empty() };
  private credentials: GitHubCredentials | undefined;
  private session = new AbortController();
  private attempt: AbortController | undefined;
  private initial: Promise<void> | undefined;
  private polling: Promise<void> | undefined;
  private checking: Promise<Repositories> | undefined;
  private renewal: Promise<GitHubCredentials> | undefined;
  private storageWork = Promise.resolve();
  private closed = false;
  private readonly api: GitHubAPI;
  private readonly now: () => number;
  private readonly wait: (ms: number, signal: AbortSignal) => Promise<void>;

  constructor(
    private readonly storage: ConnectorCredentialStorage,
    private readonly changed: (availabilityChanged: boolean) => void,
    options: {
      fetch?: typeof fetch;
      now?: () => number;
      wait?: (ms: number, signal: AbortSignal) => Promise<void>;
    } = {},
  ) {
    this.api = new GitHubAPI(options.fetch);
    this.now = options.now ?? Date.now;
    this.wait =
      options.wait ??
      ((ms, signal) => delay(ms, undefined, { signal, ref: false }));
  }

  view(): GitHubConnectionView {
    return this.state;
  }

  private show(view: GitHubConnectionView) {
    if (this.closed || JSON.stringify(view) === JSON.stringify(this.state))
      return;
    const availabilityChanged =
      (this.state.status === "connected") !== (view.status === "connected");
    this.state = view;
    this.changed(availabilityChanged);
  }

  private persist(value: GitHubCredentials | null, signal?: AbortSignal) {
    const request = this.storageWork
      .catch(() => {})
      .then(async () => {
        signal?.throwIfAborted();
        if (value) await this.storage.write(JSON.stringify(value));
        else await this.storage.clear();
      });
    this.storageWork = request;
    return request;
  }

  restore() {
    return (this.initial ??= this.load(this.session.signal));
  }

  private async load(signal: AbortSignal) {
    try {
      const value = await this.storage.read();
      signal.throwIfAborted();
      if (!value) return;
      this.credentials = githubCredentials.parse(JSON.parse(value));
      this.show({ status: "checking", ...empty() });
      await this.scope();
    } catch {
      if (
        !signal.aborted &&
        !this.credentials &&
        this.state.status !== "reauthorize"
      )
        this.show({
          status: "unavailable",
          ...empty(),
          error: "无法读取此设备保存的 GitHub 授权。",
        });
    }
  }

  async command(
    action: GitHubConnectorAction,
  ): Promise<GitHubBrowserPage | undefined> {
    if (this.closed) throw Error("运行核心正在退出。");
    if (action === "disconnect" || action === "cancel") {
      if (action === "disconnect" || this.attempt) await this.disconnect();
      return;
    }
    await this.restore();
    if (action === "authorize") {
      if (this.attempt && this.state.status === "authorizing")
        return "authorize";
      return;
    }
    if (action === "repositories") {
      if (!this.credentials) throw Error("请先连接 GitHub。");
      return this.state.repositoryCount ? "manage" : "install";
    }
    if (this.credentials) {
      await this.scope().catch(() => {});
      return;
    }
    if (action === "connect") await this.begin();
  }

  private async begin() {
    if (this.attempt || this.closed) return;
    const attempt = new AbortController();
    const signal = AbortSignal.any([attempt.signal, this.session.signal]);
    this.attempt = attempt;
    this.show({ status: "checking", ...empty() });
    function expiresAt(device: GitHubDevice, now: number) {
      return now + device.expires_in * 1000;
    }
    try {
      const device = await this.api.device(signal);
      signal.throwIfAborted();
      this.show({ status: "authorizing", code: device.user_code, ...empty() });
      this.polling = this.waitForAuthorization(
        device,
        expiresAt(device, this.now()),
        signal,
      )
        .catch((error: unknown) => {
          if (
            !signal.aborted &&
            !this.credentials &&
            this.state.status !== "reauthorize"
          )
            this.show({
              status: "disconnected",
              ...empty(),
              error:
                error instanceof Error
                  ? error.message
                  : "GitHub 未完成授权，请重试。",
            });
        })
        .finally(() => {
          if (this.attempt === attempt) this.attempt = undefined;
        });
    } catch (error) {
      if (this.attempt === attempt) this.attempt = undefined;
      if (!signal.aborted)
        this.show({
          status: "disconnected",
          ...empty(),
          error:
            error instanceof Error
              ? error.message
              : "GitHub 未完成授权，请重试。",
        });
    }
  }

  private async waitForAuthorization(
    device: GitHubDevice,
    expiresAt: number,
    signal: AbortSignal,
  ) {
    let interval = device.interval * 1000;
    for (;;) {
      await this.wait(
        Math.min(interval, Math.max(0, expiresAt - this.now())),
        signal,
      );
      signal.throwIfAborted();
      if (this.now() >= expiresAt)
        throw Error("GitHub 授权码已过期，请重新连接。");
      const result = await this.api.poll(device.device_code, this.now, signal);
      signal.throwIfAborted();
      if (result === "authorization_pending") continue;
      if (result === "slow_down") {
        interval += 5000;
        continue;
      }
      await this.persist(result, signal);
      signal.throwIfAborted();
      this.credentials = result;
      this.attempt = undefined;
      this.show({ status: "checking", ...empty() });
      await this.scope();
      return;
    }
  }

  private async disconnect() {
    this.session.abort();
    this.attempt?.abort();
    this.attempt = undefined;
    this.session = new AbortController();
    this.checking = undefined;
    this.renewal = undefined;
    this.credentials = undefined;
    this.show({ status: "disconnected", ...empty() });
    try {
      await this.persist(null);
    } catch {
      if (!this.attempt && !this.credentials)
        this.show({
          status: "unavailable",
          ...empty(),
          error: "无法清除此设备保存的 GitHub 授权，请重试断开。",
        });
    }
  }

  private async expire(signal: AbortSignal) {
    if (signal.aborted) return;
    this.credentials = undefined;
    this.show({ status: "reauthorize", ...empty() });
    await this.persist(null, signal).catch(() => {});
  }

  private async accessToken(
    signal: AbortSignal,
    rejectedToken?: string,
  ): Promise<string> {
    signal.throwIfAborted();
    const current = this.credentials;
    if (!current) throw new GitHubAuthorizationExpired();
    if (
      current.expiresAt > this.now() + 30000 &&
      rejectedToken !== current.accessToken
    )
      return current.accessToken;
    if (current.refreshExpiresAt <= this.now())
      throw new GitHubAuthorizationExpired();
    const renewal = (this.renewal ??= (async () => {
      const value = await this.api.refresh(
        current.refreshToken,
        this.now,
        signal,
      );
      signal.throwIfAborted();
      // Keep the rotated receipt usable in memory even if the OS vault cannot be written.
      this.credentials = value;
      await this.persist(value, signal);
      signal.throwIfAborted();
      return value;
    })());
    try {
      return (await renewal).accessToken;
    } finally {
      if (this.renewal === renewal) this.renewal = undefined;
    }
  }

  private async authenticated<T>(
    signal: AbortSignal,
    call: (token: string) => Promise<T>,
  ): Promise<T> {
    try {
      const token = await this.accessToken(signal);
      try {
        return await call(token);
      } catch (error) {
        if (!(error instanceof GitHubAuthorizationExpired)) throw error;
      }
      return await call(await this.accessToken(signal, token));
    } catch (error) {
      if (error instanceof GitHubAuthorizationExpired)
        await this.expire(signal);
      throw error;
    }
  }

  private scope(): Promise<Repositories> {
    if (this.checking) return this.checking;
    const signal = this.session.signal;
    const checking = this.authenticated(signal, async (token) => {
      const login = this.state.login ?? (await this.api.account(token, signal));
      if (!this.state.login && !signal.aborted)
        this.show({ ...this.state, login });
      const rows = await this.api.repositories(token, signal);
      signal.throwIfAborted();
      this.show({
        status: rows.length ? "connected" : "select-repositories",
        login,
        repositoryCount: rows.length,
        repositories: rows
          .slice(0, 24)
          .map(({ full_name, private: hidden }) => ({
            name: full_name,
            private: hidden,
          })),
      });
      return rows;
    })
      .catch((error: unknown) => {
        if (!signal.aborted && this.credentials)
          this.show({
            ...this.state,
            status: "unavailable",
            error:
              error instanceof Error
                ? error.message
                : "无法连接 GitHub，请检查网络后重试。",
          });
        throw error;
      })
      .finally(() => {
        if (this.checking === checking) this.checking = undefined;
      });
    return (this.checking = checking);
  }

  async read(args: unknown) {
    if (!this.credentials || this.closed)
      throw Error("请先在连接器中连接 GitHub。");
    const parsed = githubToolInput.safeParse(args);
    if (!parsed.success)
      throw Error("GitHub 读取参数无效，请按操作指定仓库、编号或文件路径。");
    const input = parsed.data,
      signal = this.session.signal;
    const rows = await this.scope();
    signal.throwIfAborted();
    if (input.operation === "repositories") {
      const page = input.page ?? 1,
        start = (page - 1) * 25;
      return {
        repositoryCount: rows.length,
        repositories: rows
          .slice(start, start + 25)
          .map(({ full_name, private: hidden, stargazers_count }) => ({
            name: full_name,
            private: hidden,
            url: `https://github.com/${full_name}`,
            starCount: stargazers_count ?? null,
          })),
        nextPage: rows.length > start + 25 ? page + 1 : null,
      };
    }
    const target = rows.find(
      (repo) =>
        repo.full_name.toLowerCase() === input.repository?.toLowerCase(),
    );
    if (!target) throw Error("这个仓库未在 GitHub 中授予 SelfMe 访问权限。");
    const result = await this.authenticated(signal, (token) =>
      this.api.read(input, target.full_name, token, signal),
    );
    signal.throwIfAborted();
    return result;
  }

  async close() {
    this.closed = true;
    this.session.abort();
    this.attempt?.abort();
    await Promise.allSettled([
      this.initial,
      this.polling,
      this.checking,
      this.renewal,
      this.storageWork,
    ]);
  }
}
