export interface FormField {
  name: string;
  title: string;
  description: string;
  type: "string" | "number" | "integer" | "boolean" | "array";
  required: boolean;
  options?: Array<{ value: unknown; label: string; description?: string }>;
  minimum?: number;
  maximum?: number;
  minLength?: number;
  maxLength?: number;
  format?: string;
}
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
function choices(schema: Record<string, unknown>): FormField["options"] {
  const titled = Array.isArray(schema.oneOf)
    ? schema.oneOf
    : Array.isArray(schema.anyOf)
      ? schema.anyOf
      : null;
  if (titled && titled.every((item) => object(item) && "const" in item))
    return titled.map((item) => ({
      value: item.const,
      label: String(item.title ?? item.const),
      ...(typeof item.description === "string" && item.description.trim()
        ? { description: item.description }
        : {}),
    }));
  if (Array.isArray(schema.enum))
    return schema.enum.map((value, i) => ({
      value,
      label: String(
        Array.isArray(schema.enumNames)
          ? (schema.enumNames[i] ?? value)
          : value,
      ),
    }));
  return undefined;
}
/** Only forms the UI can faithfully represent are accepted; no invisible required fields. */
export function formFields(
  schema: Record<string, unknown>,
): FormField[] | null {
  if (schema.type !== "object" || !object(schema.properties)) return null;
  const entries = Object.entries(schema.properties);
  if (entries.length > 40) return null;
  const fields: FormField[] = [];
  for (const [name, value] of entries) {
    if (
      !object(value) ||
      ["__proto__", "prototype", "constructor"].includes(name)
    )
      return null;
    const type = value.type;
    if (
      !["string", "number", "integer", "boolean", "array"].includes(
        String(type),
      )
    )
      return null;
    const options = choices(
      type === "array" && object(value.items) ? value.items : value,
    );
    if (type === "array" && !options) return null;
    fields.push({
      name,
      title: String(value.title ?? name),
      description: String(value.description ?? ""),
      type: type as FormField["type"],
      required:
        Array.isArray(schema.required) && schema.required.includes(name),
      options,
      minimum: typeof value.minimum === "number" ? value.minimum : undefined,
      maximum: typeof value.maximum === "number" ? value.maximum : undefined,
      minLength:
        typeof value.minLength === "number" ? value.minLength : undefined,
      maxLength:
        typeof value.maxLength === "number" ? value.maxLength : undefined,
      format: typeof value.format === "string" ? value.format : undefined,
    });
  }
  return fields;
}
