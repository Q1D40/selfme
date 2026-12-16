import {
  isPluginSkill,
  type CapabilityEntry,
  type CapabilitySectionDefinition,
} from "../../../packages/contracts/src/capabilities.ts";
export const capabilitySections: Record<string, CapabilitySectionDefinition> = {
  skills: {
    title: "技能",
    description: "为具体工作准备的方法与资源，任务需要时自动采用。",
    filters: ["全部技能", "已启用"],
    categories: [
      {
        id: "all",
        label: "全部技能",
        icon: "skills",
      },
      {
        id: "research",
        label: "研究与需求",
        icon: "search",
      },
      {
        id: "design",
        label: "设计与交互",
        icon: "app-window",
      },
      {
        id: "engineering",
        label: "工程开发",
        icon: "terminal",
      },
      {
        id: "quality",
        label: "体验与交付",
        icon: "check-circle",
      },
      {
        id: "content",
        label: "内容与数据",
        icon: "book",
      },
    ],
  },
  plugins: {
    title: "插件",
    description: "把相关方法、资源和工具装成完整的扩展包。",
    filters: ["全部插件", "已添加"],
    categories: [
      {
        id: "all",
        label: "全部插件",
        icon: "extension",
      },
      {
        id: "research",
        label: "产品研究",
        icon: "search",
      },
      {
        id: "design",
        label: "设计与网站",
        icon: "app-window",
      },
      {
        id: "engineering",
        label: "工程开发",
        icon: "terminal",
      },
      {
        id: "quality",
        label: "体验与验证",
        icon: "check-circle",
      },
      {
        id: "content",
        label: "文档与数据",
        icon: "book",
      },
    ],
  },
  connectors: {
    title: "连接器",
    description: "连接外部平台，在对话中使用已授权的资料和工具。",
    filters: ["全部连接器", "已连接"],
    categories: [
      {
        id: "all",
        label: "全部连接器",
        icon: "connector",
      },
      {
        id: "code",
        label: "代码与仓库",
        icon: "terminal",
      },
      {
        id: "knowledge",
        label: "文档与知识",
        icon: "book",
      },
    ],
  },
};

export function capabilityCategories(section: string) {
  return [
    ...(capabilitySections[section]?.categories ?? [
      { id: "all", label: "全部", icon: "grid" },
    ]),
    { id: "custom", label: "自定义", icon: "folder" },
  ];
}

const categoriesById: Record<string, string> = {
  "source-research": "research",
  "comparison-research": "research",
  "requirements-clarify": "research",
  "improvement-discovery": "research",
  "feature-explanation": "research",
  "interaction-design": "design",
  "visual-design": "design",
  "brand-mark-design": "design",
  "web-design": "design",
  accessibility: "design",
  "architecture-design": "engineering",
  "agent-runtime-design": "engineering",
  "agent-behavior-evaluation": "quality",
  "frontend-development": "engineering",
  "backend-development": "engineering",
  "desktop-development": "engineering",
  "mobile-development": "engineering",
  "api-integration": "engineering",
  "data-migration": "engineering",
  refactoring: "engineering",
  "product-experience": "quality",
  "interface-review": "quality",
  "bug-diagnosis": "quality",
  "test-design": "quality",
  "code-review": "quality",
  "performance-review": "quality",
  "security-review": "quality",
  "release-review": "quality",
  "local-delivery": "quality",
  "technical-writing": "content",
  "product-writing": "content",
  "office-documents": "content",
  "pdf-workflow": "content",
  "presentation-design": "content",
  "bid-response-review": "content",
  "spreadsheet-analysis": "content",
  "product-methods": "research",
  "design-studio": "design",
  "software-engineering": "engineering",
  "quality-delivery": "quality",
  documents: "content",
  "data-analysis": "content",
  github: "code",
  "tencent-docs": "knowledge",
};
export function capabilityCategory(entry: {
  id: string;
  category?: string;
  source?: unknown;
}) {
  return entry.source
    ? "custom"
    : entry.category || categoriesById[entry.id] || "all";
}

export function matchesCapabilityCategory(
  entry: CapabilityEntry,
  section: string,
  category: string,
) {
  if (entry.internal || entry.section !== section) return false;
  if (category === "all") return true;
  if (category === "custom")
    return Boolean(entry.source || entry.authoredInPlugin);
  if (isPluginSkill(entry)) return false;
  return capabilityCategory(entry) === category;
}
