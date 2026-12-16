import { parseDocument } from "yaml";
import { creationForms, type CreationContent } from "./creation-drafts.ts";

type SkillDefinition = Extract<CreationContent, { kind: "skill" }>;

export function splitSkillFile(source: string): {
  header?: string;
  body: string;
} {
  const match = source.match(/^---\r?\n([\s\S]+?)\r?\n---[ \t]*(?:\r?\n|$)/u);
  return match
    ? { header: match[1], body: source.slice(match[0].length) }
    : { body: source };
}

export function skillFilePurpose(source: string) {
  const { header } = splitSkillFile(source);
  if (!header) return "";
  const document = parseDocument(header);
  const description: unknown = document.get("description");
  return !document.errors.length && typeof description === "string"
    ? description.trim().replace(/\s+/gu, " ").slice(0, 1000)
    : "";
}

/** Serialize the complete file shown in the catalogue editor and written on save. */
export function capabilitySkillFile(
  skill: Pick<SkillDefinition, "slug" | "name" | "summary" | "instructions">,
  header?: string,
  directory = "",
): string {
  const folder = directory.split("/").at(-1);
  const identity = creationForms.skill.shape.slug.safeParse(folder);
  const slug = identity.success ? identity.data : skill.slug;
  const displayName = skill.name.trim();
  const document = parseDocument(header ?? "name: skill");
  document.set("name", slug);
  document.set("description", skill.summary.trim());
  if (displayName !== slug)
    document.setIn(["metadata", "selfme-display-name"], displayName);
  else if (document.hasIn(["metadata", "selfme-display-name"]))
    document.deleteIn(["metadata", "selfme-display-name"]);
  return `---\n${document.toString()}---\n\n${skill.instructions.trim()}\n`;
}
