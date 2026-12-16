import type { CapabilityState } from "../../contracts/src/capabilities.ts";
import { capabilityCatalog } from "../../contracts/src/capability-catalog.ts";

export const legacyPluginAliases: Record<string, string> = {
  "product-improvement": "quality-delivery",
  "web-delivery": "design-studio",
  research: "product-methods",
};
const legacyOwners: Record<string, string | null> = {
  "product-experience": "product-improvement",
  "interface-review": "product-improvement",
  "web-design": "web-delivery",
  "source-research": "research",
  "comparison-research": "research",
  "requirements-clarify": "product-methods",
  "improvement-discovery": "product-methods",
  "feature-explanation": "product-methods",
  "interaction-design": "design-studio",
  "visual-design": "design-studio",
  accessibility: "design-studio",
  "architecture-design": "software-engineering",
  "frontend-development": "software-engineering",
  "backend-development": "software-engineering",
  "desktop-development": "software-engineering",
  "mobile-development": "software-engineering",
  "api-integration": "software-engineering",
  "data-migration": "software-engineering",
  "bug-diagnosis": "software-engineering",
  refactoring: "software-engineering",
  "test-design": "quality-delivery",
  "code-review": "quality-delivery",
  "performance-review": "quality-delivery",
  "security-review": "quality-delivery",
  "technical-writing": "documents",
  "product-writing": "documents",
  "office-documents": "documents",
  "pdf-workflow": "documents",
  "spreadsheet-analysis": "documents",
  "presentation-design": "documents",
  "release-review": "quality-delivery",
  "local-delivery": "quality-delivery",
};
/** Preserve effective per-skill choices when the earlier eight packages become six. */
export function migrateCapabilityState(state: CapabilityState): boolean {
  if (state.catalogVersion === 2) return false;
  const installed = new Set(state.installed),
    disabled = new Set(state.disabled);
  const origins: Record<string, string[]> = {
    "product-methods": ["product-methods", "research"],
    "design-studio": ["design-studio", "web-delivery"],
    "quality-delivery": ["quality-delivery", "product-improvement"],
    "software-engineering": ["software-engineering"],
    documents: ["documents"],
    "data-analysis": ["documents"],
  };
  const nextInstalled = new Set(
    state.installed.filter((id) => state.custom.some((e) => e.id === id)),
  );
  const nextDisabled = new Set(
    [...disabled].filter((id) => !legacyPluginAliases[id]),
  );
  for (const e of capabilityCatalog.filter((e) => e.section === "plugins")) {
    const sources = origins[e.id] || [e.id];
    if (sources.some((id) => installed.has(id))) nextInstalled.add(e.id);
    if (sources.some((id) => installed.has(id) && !disabled.has(id)))
      nextDisabled.delete(e.id);
    else if (sources.some((id) => disabled.has(id))) nextDisabled.add(e.id);
  }
  for (const [id, owner] of Object.entries(legacyOwners)) {
    if (owner && (!installed.has(owner) || disabled.has(owner)))
      nextDisabled.add(id);
  }
  state.installed = [...nextInstalled];
  state.disabled = [...nextDisabled];
  state.catalogVersion = 2;
  state.revision++;
  return true;
}
