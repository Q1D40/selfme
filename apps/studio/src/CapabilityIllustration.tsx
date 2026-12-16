import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";

const illustrations = {
  research: (
    <>
      <path
        d="M5.75 4.75a2 2 0 0 1 2-2h9.55a2 2 0 0 1 1.41.59l5.5 5.5c.38.38.59.89.59 1.42v2.19a9.23 9.23 0 0 0-11.4 10.65H7.75a2 2 0 0 1-2-2V4.75Z"
        fill="currentColor"
        fillOpacity=".23"
        stroke="none"
      />
      <path d="M12.36 23.1H7.75a2 2 0 0 1-2-2V4.75a2 2 0 0 1 2-2h9.55a2 2 0 0 1 1.41.59l5.5 5.5c.38.38.59.89.59 1.42v1.45M17.45 3.15v5.2a1.5 1.5 0 0 0 1.5 1.5h5.38M10 11.3h5.6M10 15.1h3.75" />
      <circle
        cx="21.65"
        cy="20.65"
        r="5.45"
        fill="currentColor"
        fillOpacity=".16"
        strokeWidth="2.35"
      />
      <path d="m25.85 24.85 3.38 3.38" strokeWidth="2.75" />
    </>
  ),
  comparison: (
    <>
      <rect
        x="3.25"
        y="5"
        width="11"
        height="22"
        rx="3"
        fill="currentColor"
        fillOpacity=".2"
      />
      <rect
        x="17.75"
        y="5"
        width="11"
        height="22"
        rx="3"
        fill="currentColor"
        fillOpacity=".09"
      />
      <path d="M6.5 10h4.5m-4.5 5h4.5m-4.5 5h3M21 10h4.5M21 15h3m-3 5h4.5" />
    </>
  ),
  discussion: (
    <>
      <path
        d="M14 17.5a9 9 0 0 0 9.35 7.75l4.9 2.6-1-5.1a7.6 7.6 0 0 0 1.75-4.7 8 8 0 0 0-6.75-7.7"
        fill="currentColor"
        fillOpacity=".26"
      />
      <path
        d="M22 11.5c0 4.5-4.1 8-9.1 8H8.8l-5 3 1.25-5.25A7.4 7.4 0 0 1 3 11.5c0-4.5 4.25-8 9.5-8S22 7 22 11.5Z"
        fill="currentColor"
        fillOpacity=".13"
      />
      <path d="M8 11.5h9" strokeDasharray="0 4.5" strokeWidth="2.75" />
    </>
  ),
  discovery: (
    <>
      <path
        d="M14 3.5c1.1 6.7 4.3 9.9 11 11-6.7 1.1-9.9 4.3-11 11-1.1-6.7-4.3-9.9-11-11 6.7-1.1 9.9-4.3 11-11Z"
        fill="currentColor"
        fillOpacity=".32"
      />
      <path
        d="M25.1 20.8c.6 2.85 1.6 3.85 4.45 4.45-2.85.6-3.85 1.6-4.45 4.45-.6-2.85-1.6-3.85-4.45-4.45 2.85-.6 3.85-1.6 4.45-4.45Z"
        fill="currentColor"
        stroke="none"
      />
    </>
  ),
  outline: (
    <>
      <rect
        x="3.5"
        y="5"
        width="25"
        height="22"
        rx="3.5"
        fill="currentColor"
        fillOpacity=".14"
      />
      <path d="M9 10.5h1m-1 5.5h1m-1 5.5h1" strokeWidth="2.7" />
      <path d="M14 10.5h9m-9 5.5h7m-7 5.5h9" />
    </>
  ),
  interaction: (
    <>
      <path
        d="M14.5 25H6.75A3.75 3.75 0 0 1 3 21.25V8.75A3.75 3.75 0 0 1 6.75 5h18.5A3.75 3.75 0 0 1 29 8.75v6"
        fill="currentColor"
        fillOpacity=".16"
      />
      <path d="M3.5 11h25" />
      <path
        d="m16 14.5 13.15 6.6-5.7 1.8-2.4 5.35L16 14.5Z"
        fill="currentColor"
        stroke="none"
      />
    </>
  ),
  components: (
    <>
      <rect
        x="4.25"
        y="4.25"
        width="10"
        height="10"
        rx="2.4"
        fill="currentColor"
        fillOpacity=".4"
      />
      <rect
        x="18"
        y="4.25"
        width="9.75"
        height="10"
        rx="2.4"
        fill="currentColor"
        fillOpacity=".14"
      />
      <rect
        x="4.25"
        y="18"
        width="10"
        height="9.75"
        rx="2.4"
        fill="currentColor"
        fillOpacity=".14"
      />
      <rect
        x="18"
        y="18"
        width="9.75"
        height="9.75"
        rx="2.4"
        fill="currentColor"
        fillOpacity=".72"
      />
    </>
  ),
  responsiveWeb: (
    <>
      <rect
        x="2.55"
        y="4.75"
        width="25.4"
        height="20.25"
        rx="3.7"
        fill="currentColor"
        fillOpacity=".13"
        stroke="none"
      />
      <path
        d="M2.55 8.45a3.7 3.7 0 0 1 3.7-3.7h18a3.7 3.7 0 0 1 3.7 3.7v2.55H2.55V8.45Z"
        fill="currentColor"
        fillOpacity=".28"
        stroke="none"
      />
      <path d="M16.2 25H6.25a3.7 3.7 0 0 1-3.7-3.7V8.45a3.7 3.7 0 0 1 3.7-3.7h18a3.7 3.7 0 0 1 3.7 3.7v2.55H3.05" />
      <circle cx="7.2" cy="8.05" r=".95" fill="currentColor" stroke="none" />
      <circle cx="10.2" cy="8.05" r=".95" fill="currentColor" stroke="none" />
      <rect
        x="6.85"
        y="14.35"
        width="8.2"
        height="6.45"
        rx="1.25"
        fill="currentColor"
        fillOpacity=".68"
        stroke="none"
      />
      <rect
        x="19.15"
        y="13.55"
        width="11.2"
        height="16"
        rx="2.85"
        fill="currentColor"
        stroke="none"
      />
      <rect
        x="21.12"
        y="15.51"
        width="7.27"
        height="9.15"
        rx="1.2"
        fill="var(--color-surface)"
        fillOpacity=".81"
        stroke="none"
      />
      <path
        d="M23.25 27.1h3"
        stroke="var(--color-surface)"
        strokeOpacity=".94"
        strokeWidth="1.25"
      />
    </>
  ),
  accessibility: (
    <>
      <circle cx="16" cy="16" r="12" fill="currentColor" fillOpacity=".09" />
      <circle cx="16" cy="9.65" r="2.35" fill="currentColor" stroke="none" />
      <path
        d="m8.8 13.64 7.2 1.4 7.2-1.4M16 15.1v4.3m0 0-3.7 5.15M16 19.4l3.7 5.15"
        strokeWidth="2"
      />
    </>
  ),
  architecture: (
    <>
      <path d="M16 11v5.5M7.5 21v-4.5h17V21" />
      <rect
        x="11"
        y="3.5"
        width="10"
        height="8"
        rx="2"
        fill="currentColor"
        fillOpacity=".57"
      />
      <rect
        x="3"
        y="20.5"
        width="9"
        height="8"
        rx="2"
        fill="currentColor"
        fillOpacity=".18"
      />
      <rect
        x="20"
        y="20.5"
        width="9"
        height="8"
        rx="2"
        fill="currentColor"
        fillOpacity=".18"
      />
    </>
  ),
  editor: (
    <>
      <rect
        x="3.25"
        y="5.25"
        width="25.5"
        height="21.5"
        rx="4"
        fill="currentColor"
        fillOpacity=".14"
      />
      <path d="M3.7 11.1h24.6" />
      <path
        d="m11.4 15-3.55 3.25 3.55 3.25m9.2-6.5 3.55 3.25-3.55 3.25m-3.5-7.2-2.2 7.9"
        strokeWidth="1.9"
      />
    </>
  ),
  server: (
    <>
      <rect
        x="4.5"
        y="5"
        width="23"
        height="9.25"
        rx="2.8"
        fill="currentColor"
        fillOpacity=".28"
      />
      <rect
        x="4.5"
        y="17.75"
        width="23"
        height="9.25"
        rx="2.8"
        fill="currentColor"
        fillOpacity=".13"
      />
      <path d="M10 9.63h.01m-.01 12.74h.01" strokeWidth="3" />
      <path d="M15 9.63h7M15 22.37h7" />
    </>
  ),
  desktop: (
    <>
      <rect
        x="3.25"
        y="5"
        width="25.5"
        height="18"
        rx="3.3"
        fill="currentColor"
        fillOpacity=".19"
      />
      <path d="M4 19h24M16 23v5m-5.5 0h11" />
      <path d="m10 15 5-5m-1 6 4-4" strokeOpacity=".65" />
    </>
  ),
  phone: (
    <>
      <rect
        x="8.25"
        y="2.75"
        width="15.5"
        height="26.5"
        rx="4.2"
        fill="currentColor"
        fillOpacity=".22"
      />
      <path d="M12.75 6.5h6.5m-5.25 19h4" />
      <rect
        x="12"
        y="10.15"
        width="8"
        height="10.7"
        rx="1.6"
        fill="currentColor"
        fillOpacity=".38"
        stroke="none"
      />
    </>
  ),
  integration: (
    <>
      <path
        d="M5 5.25h9v9.5H5a2 2 0 0 1-2-2v-5.5a2 2 0 0 1 2-2Z"
        fill="currentColor"
        fillOpacity=".24"
      />
      <path
        d="M27 17.25h-9v9.5h9a2 2 0 0 0 2-2v-5.5a2 2 0 0 0-2-2Z"
        fill="currentColor"
        fillOpacity=".24"
      />
      <path
        d="M14 10h7m-2.75-2.75L21 10l-2.75 2.75M18 22h-7m2.75-2.75L11 22l2.75 2.75"
        strokeWidth="2"
      />
    </>
  ),
  storage: (
    <>
      <path
        d="M5.5 8.5v15c0 2.65 4.7 4.8 10.5 4.8s10.5-2.15 10.5-4.8v-15"
        fill="currentColor"
        fillOpacity=".16"
      />
      <ellipse
        cx="16"
        cy="8.5"
        rx="10.5"
        ry="4.75"
        fill="currentColor"
        fillOpacity=".23"
      />
      <path d="M5.5 16c0 2.65 4.7 4.8 10.5 4.8s10.5-2.15 10.5-4.8" />
    </>
  ),
  refactoring: (
    <>
      <path d="M8.25 9.5v13a4.25 4.25 0 0 0 4.25 4.25h7.75M8.25 19h5.5a10 10 0 0 0 10-10" />
      <circle cx="8.25" cy="6.5" r="3" fill="currentColor" fillOpacity=".46" />
      <circle cx="23.75" cy="6.5" r="3" fill="currentColor" fillOpacity=".46" />
      <circle
        cx="23.25"
        cy="26.75"
        r="3"
        fill="currentColor"
        fillOpacity=".46"
      />
    </>
  ),
  experience: (
    <>
      <path
        d="M2.75 16s4.85-8.4 13.25-8.4S29.25 16 29.25 16 24.4 24.4 16 24.4 2.75 16 2.75 16Z"
        fill="currentColor"
        fillOpacity=".17"
      />
      <circle cx="16" cy="16" r="4" fill="currentColor" fillOpacity=".55" />
    </>
  ),
  diagnosis: (
    <>
      <circle
        cx="13.5"
        cy="13.25"
        r="8.75"
        fill="currentColor"
        fillOpacity=".2"
        strokeWidth="2"
      />
      <path d="m20 19.5 7.5 7.25" strokeWidth="3.1" />
      <path d="M13.5 9.15v4.45m0 3.5v.01" strokeWidth="2.15" />
    </>
  ),
  checklist: (
    <>
      <path
        d="M11 6.75H8A2.75 2.75 0 0 0 5.25 9.5v15.75A2.75 2.75 0 0 0 8 28h16a2.75 2.75 0 0 0 2.75-2.75V9.5A2.75 2.75 0 0 0 24 6.75h-3"
        fill="currentColor"
        fillOpacity=".13"
      />
      <rect
        x="11"
        y="3.5"
        width="10"
        height="6.5"
        rx="1.9"
        fill="currentColor"
        fillOpacity=".4"
      />
      <path d="m9.15 15.4 1.6 1.6 2.75-2.75m-4.35 7.65 1.6 1.6 2.75-2.75m3.75-5h4.65m-4.65 6.5h4.65" />
    </>
  ),
  performance: (
    <>
      <path
        d="M6.2 24.25A12.75 12.75 0 1 1 25.8 24.25Z"
        fill="currentColor"
        fillOpacity=".2"
      />
      <path
        d="M6.75 16.75h1.5m15.5 0h1.5M16 8.15v1.5m0 9.9 5.05-7.5"
        strokeWidth="2"
      />
      <circle cx="16" cy="19.55" r="2.3" fill="currentColor" stroke="none" />
    </>
  ),
  security: (
    <>
      <path
        d="m16 3.5 10.75 4v6.95c0 6.4-4.65 10.95-10.75 14.05-6.1-3.1-10.75-7.65-10.75-14.05V7.5L16 3.5Z"
        fill="currentColor"
        fillOpacity=".22"
      />
      <rect
        x="11.75"
        y="14.3"
        width="8.5"
        height="6.75"
        rx="1.65"
        fill="currentColor"
        fillOpacity=".46"
      />
      <path d="M13.75 14.3v-2.2a2.25 2.25 0 0 1 4.5 0v2.2" />
    </>
  ),
  delivery: (
    <>
      <path
        d="m16 3.5 11 6.25v12.5L16 28.5l-11-6.25V9.75L16 3.5Z"
        fill="currentColor"
        fillOpacity=".14"
      />
      <path
        d="m16 16 11-6.25v12.5L16 28.5V16Z"
        fill="currentColor"
        fillOpacity=".24"
        stroke="none"
      />
      <path d="m5 9.75 11 6.25 11-6.25M16 16v12.5M10.4 6.67l11.2 6.16" />
    </>
  ),
  documents: (
    <>
      <path
        d="M11 4h11.1L27 8.9v13.35A2.75 2.75 0 0 1 24.25 25h-1.5V12L18 7.25h-7V4Z"
        fill="currentColor"
        fillOpacity=".23"
      />
      <path
        d="M7.5 8.75h10l4.5 4.5v12a2.75 2.75 0 0 1-2.75 2.75H7.5a2.75 2.75 0 0 1-2.75-2.75V11.5A2.75 2.75 0 0 1 7.5 8.75Z"
        fill="currentColor"
        fillOpacity=".13"
      />
      <path d="M17 9.25v4.5h4.5M9.25 18h7.25m-7.25 4.5h8.5" />
    </>
  ),
  writing: (
    <>
      <path
        d="M25 17.25v7.5a3 3 0 0 1-3 3H7.75a3 3 0 0 1-3-3V7.25a3 3 0 0 1 3-3h10"
        fill="currentColor"
        fillOpacity=".15"
      />
      <path d="M9 12h6m-6 9h5" />
      <path
        d="m15.25 17.75 1.05-4.1L26 4a2.1 2.1 0 0 1 3 3l-9.65 9.7-4.1 1.05Z"
        fill="currentColor"
        fillOpacity=".5"
      />
      <path d="m23.85 6.15 3 3" />
    </>
  ),
  presentation: (
    <>
      <rect
        x="4"
        y="5"
        width="24"
        height="18"
        rx="2.4"
        fill="currentColor"
        fillOpacity=".14"
      />
      <path d="M16 23v5m-5.5 0h11" />
      <path
        d="M13.75 9a4.75 4.75 0 1 0 4.75 4.75h-4.75V9Z"
        fill="currentColor"
        fillOpacity=".48"
        stroke="none"
      />
      <path
        d="M15.25 8.75v3.5h3.5a3.5 3.5 0 0 0-3.5-3.5Z"
        fill="currentColor"
        stroke="none"
      />
      <path d="M22.25 12h2m-2 4.5h2" />
    </>
  ),
  table: (
    <>
      <rect
        x="3.5"
        y="5.25"
        width="25"
        height="21.5"
        rx="3.3"
        fill="currentColor"
        fillOpacity=".1"
      />
      <path d="M4 11h24m-15.75 0v15m7.5-15v15M4 18.5h24" />
      <path
        d="M4.25 8.55a2.55 2.55 0 0 1 2.55-2.55h18.4a2.55 2.55 0 0 1 2.55 2.55V11H4.25V8.55Z"
        fill="currentColor"
        fillOpacity=".4"
        stroke="none"
      />
    </>
  ),
  filter: (
    <>
      <path
        d="M4.5 6h23a1 1 0 0 1 .77 1.64l-9.52 11.35v5.6l-5.5 2.16v-7.76L3.73 7.64A1 1 0 0 1 4.5 6Z"
        fill="currentColor"
        fillOpacity=".18"
      />
      <path d="M7.9 10h16.2" strokeWidth="2.1" />
    </>
  ),
  chart: (
    <>
      <path d="M4 5.5v20a2 2 0 0 0 2 2h22" />
      <rect
        x="8.25"
        y="17"
        width="4.75"
        height="7.2"
        rx="1.3"
        fill="currentColor"
        fillOpacity=".44"
        stroke="none"
      />
      <rect
        x="15.25"
        y="12.25"
        width="4.75"
        height="11.95"
        rx="1.3"
        fill="currentColor"
        fillOpacity=".67"
        stroke="none"
      />
      <rect
        x="22.25"
        y="6.5"
        width="4.75"
        height="17.7"
        rx="1.3"
        fill="currentColor"
        stroke="none"
      />
    </>
  ),
};

const illustrationById = new Map<string, keyof typeof illustrations>([
  ["source-research", "research"],
  ["comparison-research", "comparison"],
  ["requirements-clarify", "discussion"],
  ["improvement-discovery", "discovery"],
  ["feature-explanation", "outline"],
  ["workbench-design", "architecture"],
  ["interaction-design", "interaction"],
  ["visual-design", "components"],
  ["brand-mark-design", "components"],
  ["web-design", "responsiveWeb"],
  ["accessibility", "accessibility"],
  ["architecture-design", "architecture"],
  ["frontend-development", "editor"],
  ["backend-development", "server"],
  ["desktop-development", "desktop"],
  ["mobile-development", "phone"],
  ["api-integration", "integration"],
  ["data-migration", "storage"],
  ["refactoring", "refactoring"],
  ["product-experience", "experience"],
  ["interface-review", "interaction"],
  ["bug-diagnosis", "diagnosis"],
  ["test-design", "checklist"],
  ["code-review", "editor"],
  ["performance-review", "performance"],
  ["security-review", "security"],
  ["release-review", "delivery"],
  ["local-delivery", "delivery"],
  ["skill-authoring", "editor"],
  ["technical-writing", "writing"],
  ["product-writing", "writing"],
  ["office-documents", "documents"],
  ["pdf-workflow", "documents"],
  ["presentation-design", "presentation"],
  ["bid-response-review", "checklist"],
  ["spreadsheet-analysis", "table"],
  ["data-cleaning", "filter"],
  ["data-query", "storage"],
  ["data-visualization", "chart"],
  ["data-validation", "checklist"],
  ["product-methods", "comparison"],
  ["design-studio", "responsiveWeb"],
  ["software-engineering", "editor"],
  ["quality-delivery", "checklist"],
  ["documents", "documents"],
  ["data-analysis", "chart"],
]);

export function CapabilityIllustration({
  id,
  fallback,
}: {
  id: string;
  fallback: DesignIconName;
}) {
  const illustration = illustrationById.get(id);
  if (!illustration) return <DesignIcon name={fallback} />;
  return (
    <svg
      className="ui-icon"
      viewBox="0 0 32 32"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.75"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {illustrations[illustration]}
    </svg>
  );
}
