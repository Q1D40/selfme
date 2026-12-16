import { Markdown } from "./components.tsx";
import { useT } from "./localization.tsx";

export function SkillDocument({
  body,
  onOpenLink,
}: {
  body: string;
  onOpenLink?(href: string): void;
}) {
  const tr = useT();
  function localize(value: string) {
    // Keep Markdown structure, file links and anchors. Translate known prose from the file.
    const parts = /^(\s*(?:[：:]\s*)?)(.*?)(\s*)$/su.exec(value);
    return parts?.[2] ? parts[1] + tr(parts[2]) + parts[3] : value;
  }
  return (
    <div className="skill-document" data-skill-document>
      <Markdown
        text={body.trim()}
        onOpenLink={onOpenLink}
        imagesAsLinks
        localizeText={localize}
      />
    </div>
  );
}
