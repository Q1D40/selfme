/** A plugin may draft new skills inline. After publishing, skillRefs points to
 * the same catalogue entries as a plugin that picked those skills by hand. */
export type PluginLayout = {
  skills: string[];
  skillRefs?: string[];
  skillKeys?: string[];
  skillSources?: (string | null)[];
  skillAssets?: string[][];
  authoredSkills?: string[];
  resources?: string[];
};

export function linkedPlugin<T extends PluginLayout>(
  manifest: T,
  seed: string,
  existing?: ReadonlyMap<string, string>,
) {
  const created = new Map<string, string>();
  const keep: number[] = [];
  for (const [i, directory] of manifest.skills.entries()) {
    if (
      existing
        ? existing.has(directory)
        : manifest.authoredSkills?.includes(directory)
    )
      created.set(
        directory,
        existing?.get(directory) ?? `custom-${seed}-skill-${i}`,
      );
    else keep.push(i);
  }
  if (!created.size) return { manifest, created };
  const {
    skills,
    skillKeys,
    skillAssets,
    skillSources,
    authoredSkills,
    skillRefs,
    ...fields
  } = manifest;
  const result = {
    ...fields,
    skills: keep.map((i) => skills[i]),
    skillRefs: [...created.values(), ...(skillRefs ?? [])],
    ...(keep.length && {
      skillKeys: keep.map((i) => skillKeys?.[i] ?? String(i)),
      ...(skillSources && { skillSources: keep.map((i) => skillSources[i]) }),
      ...(skillAssets && { skillAssets: keep.map((i) => skillAssets[i]) }),
      authoredSkills: [],
    }),
  };
  return { manifest: result, created };
}
