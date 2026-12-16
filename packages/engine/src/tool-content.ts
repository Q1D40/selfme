/** Preserve actual image results when bridging SelfMe tools into native MCP clients. */
export function mcpToolContent(
  input: unknown,
): Array<
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string }
> {
  if (!Array.isArray(input)) return [];
  return input.flatMap<
    | { type: "text"; text: string }
    | { type: "image"; data: string; mimeType: string }
  >((item) => {
    if (!item || typeof item !== "object") return [];
    const value = item as Record<string, unknown>;
    if (value.type === "inputImage" && typeof value.imageUrl === "string") {
      const image =
        /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(
          value.imageUrl,
        );
      if (image && image[2]!.length <= 6 * 1024 * 1024)
        return [
          { type: "image" as const, mimeType: image[1]!, data: image[2]! },
        ];
      return [
        {
          type: "text" as const,
          text: "图像结果无法传递；请使用页面结构或已保存的截图文件核对。",
        },
      ];
    }
    return [
      {
        type: "text" as const,
        text: typeof value.text === "string" ? value.text : "",
      },
    ];
  });
}

/** Same structured host results for all native MCP adapters, including failures. */
export function mcpToolResult(input: unknown, success: unknown) {
  const content = mcpToolContent(input);
  const first = content.find((item) => item.type === "text");
  let structuredContent: Record<string, unknown> | undefined;
  if (first?.type === "text") {
    try {
      const value = JSON.parse(first.text);
      if (value && typeof value === "object" && !Array.isArray(value))
        structuredContent = value;
    } catch {
      /* Plain host messages remain readable. */
    }
    if (success === false && !structuredContent) {
      structuredContent = {
        ok: false,
        error: { code: "tool_failed", message: first.text },
        message: first.text,
      };
      first.text = JSON.stringify(structuredContent);
    }
  }
  return {
    content,
    ...(structuredContent ? { structuredContent } : {}),
    isError: success === false,
  };
}
