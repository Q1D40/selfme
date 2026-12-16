import {
  expertCardSummary,
  isCustomExpert,
  roleNameAliases,
  type AgentRole,
  type BuiltinExpertId,
} from "../../../packages/contracts/src/agent-roles.ts";
import { translateAppText } from "../../../packages/contracts/src/localization.ts";
import type { DesignIconName } from "./DesignIcon.tsx";

const builtinSections = [
  {
    id: "assessment",
    title: "梳理与判断",
    icon: "search",
    members: [
      "materials",
      "research",
      "requirements",
      "analysis",
      "evaluation",
    ],
  },
  {
    id: "creation",
    title: "构思与制作",
    icon: "map-layout",
    members: [
      "creative-planning",
      "interaction",
      "visual-design",
      "architecture",
      "implementation",
      "documentation",
    ],
  },
  {
    id: "review",
    title: "检查与改进",
    icon: "check-circle",
    members: ["diagnosis", "review", "verification", "workflow-improvement"],
  },
] as const satisfies readonly {
  id: string;
  title: string;
  icon: DesignIconName;
  members: readonly BuiltinExpertId[];
}[];

export const expertDirectoryCategories = [
  { id: "all", title: "全部专家", icon: "experts" },
  ...builtinSections,
  { id: "custom", title: "自定义专家", icon: "edit" },
] as const;

export type ExpertDirectoryCategory =
  (typeof expertDirectoryCategories)[number]["id"];
type DirectorySection = { title?: string; roles: readonly AgentRole[] };

const normalize = (text: string) => text.normalize("NFKC").toLowerCase();

export function expertDirectoryGroups(roles: readonly AgentRole[]) {
  const byBuiltin = new Map(roles.map((role) => [role.builtin, role]));
  return expertDirectoryCategories.map((category) => ({
    id: category.id,
    title: category.title,
    icon: category.icon,
    roles:
      "members" in category
        ? category.members
            .map((id) => byBuiltin.get(id))
            .filter((role) => role !== undefined)
        : category.id === "custom"
          ? roles.filter(isCustomExpert)
          : roles,
  }));
}

export function expertDirectorySections(
  roles: readonly AgentRole[],
  query: string,
  category: ExpertDirectoryCategory = "all",
): DirectorySection[] {
  const needle = normalize(query.trim());
  const groups = expertDirectoryGroups(roles);
  if (category === "all" && !needle) {
    return groups
      .filter((group) => group.id !== "all" && group.roles.length)
      .map(({ title, roles }) => ({ title, roles }));
  }

  const visible = groups.find((group) => group.id === category)?.roles ?? [];
  const matches = needle
    ? visible.filter((role) => {
        const summary = expertCardSummary(role);
        const terms = [...roleNameAliases(role), role.id, summary];
        if (role.builtin) terms.push(translateAppText(summary, "en"));
        return terms.some((term) => normalize(term).includes(needle));
      })
    : visible;
  return matches.length ? [{ roles: matches }] : [];
}
