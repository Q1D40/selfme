import { useLayoutEffect, useState, type ReactNode } from "react";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";

export const disclosures = new Map<string, boolean>();
export function ActivityDisclosure({
  storageKey,
  className = "activity-disclosure",
  label,
  spinner = false,
  expandedLabel,
  children,
  serviceState,
  revealRequest,
  origin,
  meta,
  icon,
}: {
  storageKey: string;
  className?: string;
  label: string;
  spinner?: boolean;
  expandedLabel?: string;
  children: (open: boolean) => ReactNode;
  serviceState?: string;
  revealRequest?: number;
  origin?: string;
  meta?: ReactNode;
  icon?: DesignIconName;
}) {
  const [open, setOpen] = useState(
    () => revealRequest !== undefined || (disclosures.get(storageKey) ?? false),
  );
  useLayoutEffect(() => {
    if (revealRequest !== undefined) disclosures.set(storageKey, true);
    setOpen(disclosures.get(storageKey) ?? false);
  }, [storageKey, revealRequest]);
  return (
    <details
      className={className}
      data-service-state={serviceState}
      open={open}
      onToggle={(event) => {
        const next = event.currentTarget.open;
        disclosures.set(storageKey, next);
        setOpen(next);
      }}
    >
      <summary
        id={`activity-summary-${encodeURIComponent(storageKey)}`}
        data-reading-anchor
      >
        <DesignIcon name="chevron-right" />
        {spinner ? (
          <span
            className="ui-spinner activity-summary-spinner"
            aria-hidden="true"
          />
        ) : icon ? (
          <DesignIcon name={icon} />
        ) : null}
        {origin && <span className="activity-origin">{origin}</span>}
        <span className="activity-summary-label">
          {open && expandedLabel ? expandedLabel : label}
        </span>
        {meta && <span className="activity-summary-meta">{meta}</span>}
      </summary>
      {children(open)}
    </details>
  );
}
