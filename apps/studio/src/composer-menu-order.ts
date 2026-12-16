export function quickMentionMembers<T extends { roleId?: string }>(
  joined: readonly T[],
  recentExpertIds: readonly string[],
): T[] {
  const limit = 3;
  if (joined.length <= limit || !recentExpertIds.length)
    return joined.slice(0, limit);
  const recency = new Map(
    [...new Set(recentExpertIds)].map((id, index) => [id, index]),
  );
  const rank = (entry: T) => recency.get(entry.roleId ?? "") ?? recency.size;
  return [...joined].sort((a, b) => rank(a) - rank(b)).slice(0, limit);
}

type SearchChoice = {
  label: string;
  group: string;
  detail?: string;
  entry?: { id: string; keywords?: string };
};

const normalize = (text: string) =>
  text.normalize("NFKC").trim().toLocaleLowerCase().replace(/\s+/gu, " ");

export function searchComposerChoices<T extends SearchChoice>(
  choices: readonly T[],
  query: string,
  translate: (key: string) => string,
  prioritizeNames: boolean,
): T[] {
  const needle = normalize(query);
  const words = needle.split(" ");
  const matches: { choice: T; rank: number }[] = [];
  for (const choice of choices) {
    const label = normalize(choice.label);
    const labelMatch = words.every((word) => label.includes(word));
    if (!labelMatch) {
      const details = normalize(
        [
          label,
          choice.detail,
          choice.entry?.keywords,
          choice.entry?.id,
          translate(choice.group),
        ]
          .filter(Boolean)
          .join(" "),
      );
      if (!words.every((word) => details.includes(word))) continue;
    }
    let rank = 4;
    if (label === needle) rank = 0;
    else if (label.startsWith(needle)) rank = 1;
    else if (label.includes(needle)) rank = 2;
    else if (labelMatch) rank = 3;
    matches.push({ choice, rank });
  }
  if (prioritizeNames) matches.sort((a, b) => a.rank - b.rank);
  return matches.map(({ choice }) => choice);
}
