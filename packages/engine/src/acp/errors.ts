import { diagnosticText } from "../../../contracts/src/diagnostic-text.ts";

type Value = Record<string, unknown>;
const record = (value: unknown): Value =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Value)
    : {};

export function safeNativeMessage(value: string) {
  return diagnosticText(value).slice(0, 2400);
}

export class AcpRequestError extends Error {
  readonly code?: number;
  readonly detail: string;
  constructor(
    readonly method: string,
    error: unknown,
    agentName: string,
  ) {
    const e = record(error),
      data = record(e.data);
    const nested = record(data.error);
    const detail =
      [
        typeof e.data === "string" ? e.data : data.details,
        data.message,
        nested.message,
      ].find((v): v is string => typeof v === "string" && !!v.trim()) ?? "";
    const title =
      typeof e.message === "string" ? e.message : `${agentName} 拒绝了请求。`;
    const clean = safeNativeMessage(detail);
    super(
      safeNativeMessage(title) +
        (clean && clean !== safeNativeMessage(title) ? "\n" + clean : ""),
    );
    this.name = "AcpRequestError";
    this.code = typeof e.code === "number" ? e.code : undefined;
    this.detail = clean;
  }
}
