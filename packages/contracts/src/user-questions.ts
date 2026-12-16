/** Structured questions emitted by the CLI; prose is never parsed into controls. */
export interface UserQuestion {
  id: string;
  title: string;
  options: Array<{
    label: string;
    description: string;
    recommended: boolean;
  }>;
  mode: "async" | "blocking";
  source: "message" | "request" | "handoff";
  status: "open" | "sent" | "cancelled";
  turnId: string;
  itemId: string;
  sourceKey: string;
  createdAt: string;
  native?: { promptId: string; questionId: string };
  answer?: {
    text: string;
    inputId: string;
    runId: string;
    /** Projected from the durable input receipt; delivery is not adoption. */
    delivery: "queued" | "delivered";
  };
}

export function messageQuestions(value: unknown): Array<{
  title: string;
  options: UserQuestion["options"];
}> {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const item = entry as Record<string, unknown>;
    if (typeof item.title !== "string" || !item.title.trim()) return [];
    const options = Array.isArray(item.options)
      ? [
          ...new Set(
            item.options.filter(
              (label): label is string =>
                typeof label === "string" && !!label.trim(),
            ),
          ),
        ].map((label) => ({ label, description: "", recommended: false }))
      : [];
    return [{ title: item.title, options }];
  });
}
