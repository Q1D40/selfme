import { randomBytes } from "node:crypto";
import { createServer } from "node:http";
import {
  auth,
  type OAuthClientProvider,
  type OAuthDiscoveryState,
} from "@modelcontextprotocol/sdk/client/auth.js";
import type {
  OAuthClientInformationMixed,
  OAuthClientMetadata,
  OAuthTokens,
} from "@modelcontextprotocol/sdk/shared/auth.js";
import type { AddressInfo } from "node:net";
import type { FetchLike } from "@modelcontextprotocol/sdk/shared/transport.js";

export type ConnectorSecret =
  | { kind: "token"; token: string }
  | {
      kind: "oauth";
      redirect: string;
      tokens?: OAuthTokens;
      client?: OAuthClientInformationMixed;
      discovery?: OAuthDiscoveryState;
    };

export function secretToken(secret: ConnectorSecret) {
  return secret.kind === "token" ? secret.token : secret.tokens?.access_token;
}

const loopback = (host: string) =>
  host === "127.0.0.1" || host === "localhost" || host === "[::1]";
export function secureEndpoint(url: URL) {
  return (
    url.protocol === "https:" ||
    (url.protocol === "http:" && loopback(url.hostname))
  );
}

function restrictedFetch(signal: AbortSignal): FetchLike {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!secureEndpoint(url) || url.username || url.password)
      throw Error("授权服务需要 HTTPS 或本机回调地址。");
    return fetch(input, {
      ...init,
      redirect: "error",
      signal: AbortSignal.any([
        signal,
        AbortSignal.timeout(15000),
        ...(init?.signal ? [init.signal] : []),
      ]),
    });
  };
}

type OAuthSecret = Extract<ConnectorSecret, { kind: "oauth" }>;
function oauthProvider(
  secret: OAuthSecret,
  state: string,
  redirect: (url: URL) => void,
) {
  let verifier = "";
  const provider: OAuthClientProvider = {
    redirectUrl: secret.redirect,
    clientMetadata: {
      client_name: "SelfMe",
      redirect_uris: [secret.redirect],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    } satisfies OAuthClientMetadata,
    state: () => state,
    clientInformation: () => secret.client,
    saveClientInformation: (client) => {
      secret.client = client;
    },
    tokens: () => secret.tokens,
    saveTokens: (tokens) => {
      secret.tokens = {
        ...tokens,
        refresh_token: tokens.refresh_token ?? secret.tokens?.refresh_token,
      };
    },
    discoveryState: () => secret.discovery,
    saveDiscoveryState: (discovery) => {
      secret.discovery = discovery;
    },
    redirectToAuthorization: (url) => {
      if (!secureEndpoint(url) || url.username || url.password)
        throw Error("授权服务需要 HTTPS 或本机回调地址。");
      redirect(url);
    },
    saveCodeVerifier: (value) => {
      verifier = value;
    },
    codeVerifier: () => verifier,
    invalidateCredentials(scope) {
      if (scope === "all" || scope === "tokens") delete secret.tokens;
      if (scope === "all" || scope === "client") delete secret.client;
      if (scope === "all" || scope === "discovery") delete secret.discovery;
      if (scope === "all" || scope === "verifier") verifier = "";
    },
  };
  return provider;
}

export async function refreshConnectorToken(
  secret: OAuthSecret,
  address: string,
  signal: AbortSignal,
) {
  if (!secret.tokens?.refresh_token) return false;
  const provider = oauthProvider(secret, "", () => {
    throw Error("请重新授权此连接器。");
  });
  const result = await auth(provider, {
    serverUrl: address,
    fetchFn: restrictedFetch(signal),
  }).catch(() => null);
  return result === "AUTHORIZED" && !!secret.tokens?.access_token;
}

export async function beginConnectorAuthorization(
  address: string,
  cancelled: AbortSignal,
) {
  if (!secureEndpoint(new URL(address)))
    throw Error("授权服务需要 HTTPS 或本机回调地址。");
  const secret: OAuthSecret = { kind: "oauth", redirect: "" };
  const state = randomBytes(32).toString("hex");
  const controller = new AbortController();
  const signal = AbortSignal.any([
    cancelled,
    controller.signal,
    AbortSignal.timeout(180000),
  ]);
  let authorizationUrl: string | undefined;
  let receivedResponse = false;
  let resolveCode!: (code: string) => void;
  let rejectCode!: (error: Error) => void;
  const code = new Promise<string>((resolve, reject) => {
    resolveCode = resolve;
    rejectCode = reject;
  });
  void code.catch(() => {});
  const server = createServer((request, response) => {
    if (
      !secret.redirect ||
      !authorizationUrl ||
      request.method !== "GET" ||
      receivedResponse ||
      signal.aborted ||
      request.headers.host !== new URL(secret.redirect).host
    ) {
      response.writeHead(400).end();
      return;
    }
    let received: URL;
    try {
      received = new URL(request.url ?? "/", secret.redirect);
    } catch {
      response.writeHead(400).end();
      return;
    }
    if (
      received.origin !== new URL(secret.redirect).origin ||
      received.pathname !== "/callback" ||
      received.searchParams.getAll("state").length !== 1 ||
      received.searchParams.get("state") !== state
    ) {
      response.writeHead(400).end();
      return;
    }
    const [granted, extraCode] = received.searchParams.getAll("code");
    const issuer = received.searchParams.get("iss");
    const metadata = secret.discovery?.authorizationServerMetadata;
    const serverIssuer =
      metadata?.issuer ?? secret.discovery?.authorizationServerUrl;
    const requiresIssuer =
      metadata &&
      "authorization_response_iss_parameter_supported" in metadata &&
      metadata.authorization_response_iss_parameter_supported === true;
    const failure =
      received.searchParams.has("error") ||
      !granted ||
      extraCode !== undefined ||
      received.searchParams.getAll("iss").length > 1 ||
      ((issuer || requiresIssuer) && issuer !== serverIssuer);
    receivedResponse = true;
    response
      .writeHead(failure ? 400 : 200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      })
      .end(
        failure
          ? "授权未完成，请返回 SelfMe。"
          : "已收到授权结果，可以返回 SelfMe。",
      );
    server.close();
    if (failure) rejectCode(Error("此连接器的授权未完成。"));
    else resolveCode(granted);
  });
  const stop = () => {
    rejectCode(Error("授权已取消或超时。"));
    server.close();
    server.closeAllConnections();
  };
  signal.addEventListener("abort", stop, { once: true });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  secret.redirect = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
  if (signal.aborted) {
    stop();
    signal.throwIfAborted();
  }
  const provider = oauthProvider(secret, state, (url) => {
    authorizationUrl = url.href;
  });
  return {
    secret,
    provider,
    signal,
    url: () => authorizationUrl,
    async complete() {
      const authorizationCode = await code;
      signal.throwIfAborted();
      const result = await auth(provider, {
        serverUrl: address,
        authorizationCode,
        fetchFn: restrictedFetch(signal),
      }).catch(() => null);
      if (result !== "AUTHORIZED" || !secret.tokens?.access_token)
        throw Error("无法完成此 MCP 服务的授权。");
    },
    close() {
      controller.abort();
    },
  };
}
