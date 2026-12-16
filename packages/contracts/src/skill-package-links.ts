// Relative Markdown links stay usable when a bundled method brings referenced files into its own folder.
export function rewriteSkillLinks(
  content: string,
  replace: (target: string) => string,
) {
  let fence = "";
  return content
    .split("\n")
    .map((line) => {
      const mark = line.match(/^\s{0,3}(`{3,}|~{3,})/)?.[1];
      if (mark) {
        if (!fence) fence = mark;
        else if (mark[0] === fence[0] && mark.length >= fence.length)
          fence = "";
        return line;
      }
      return fence
        ? line
        : line.replace(
            /(\]\()(?:<([^>]+)>|([^\s()]+))([^\n)]*\))/g,
            (
              whole,
              prefix: string,
              angled: string | undefined,
              unquoted: string | undefined,
              suffix: string,
            ) => {
              const destination = angled ?? unquoted!;
              const [file, ...fragment] = destination.split("#");
              if (!file || /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(file))
                return whole;
              let decoded: string;
              try {
                decoded = decodeURIComponent(file);
              } catch {
                return whole;
              }
              const target = replace(decoded);
              if (target === decoded) return whole;
              const updated = [
                target.split("/").map(encodeURIComponent).join("/"),
                ...fragment,
              ].join("#");
              return prefix + (angled ? "<" + updated + ">" : updated) + suffix;
            },
          );
    })
    .join("\n");
}

export function skillPackageLinks(content: string) {
  const links: string[] = [];
  rewriteSkillLinks(content, (link) => {
    links.push(link);
    return link;
  });
  return links;
}

export function resolveSkillLink(source: string, href: string) {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(href)) return;
  let name: string;
  try {
    name = decodeURIComponent(href.split("#")[0]);
  } catch {
    return;
  }
  const parts = source.split("/").slice(0, -1);
  for (const part of name.split("/")) {
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return parts.join("/");
}
