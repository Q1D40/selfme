export function isSelfMeApplication(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const name =
    value
      .normalize("NFKC")
      .trim()
      .replace(/[\\/]+$/, "")
      .split(/[\\/]/)
      .at(-1) ?? "";
  return /^(?:ai\.selfme\.desktop(?:\.dev)?|selfme(?:[- ]?dev)?(?:\.app|\.exe)?)$/i.test(
    name,
  );
}
