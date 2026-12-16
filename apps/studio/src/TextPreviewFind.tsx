import { useEffect, useRef, useState } from "react";
import { DesignIcon } from "./DesignIcon.tsx";
import { useT } from "./localization.tsx";

function findRanges(article: HTMLElement, selector: string, query: string) {
  const pattern = new RegExp(
    query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    "giu",
  );
  const ranges: Range[] = [];
  for (const block of article.querySelectorAll(selector)) {
    const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const nodes: { node: Text; start: number; end: number }[] = [];
    let text = "";
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      if (!node.length) continue;
      const start = text.length;
      text += node.data;
      nodes.push({ node, start, end: text.length });
    }
    let from = 0;
    for (const result of text.matchAll(pattern)) {
      const start = result.index;
      const end = start + result[0].length;
      while (nodes[from] && nodes[from].end <= start) from++;
      let to = from;
      while (nodes[to] && nodes[to].end < end) to++;
      if (!nodes[from] || !nodes[to]) continue;
      const range = new Range();
      range.setStart(nodes[from].node, start - nodes[from].start);
      range.setEnd(nodes[to].node, end - nodes[to].start);
      ranges.push(range);
      if (ranges.length >= 500) return ranges;
    }
  }
  return ranges;
}

export function TextPreviewFind({
  root,
  revision,
}: {
  root: string;
  revision: string;
}) {
  const tr = useT();
  const toolbar = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const hits = useRef<Range[]>([]);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [count, setCount] = useState(0);
  const [position, setPosition] = useState(0);

  useEffect(() => {
    if (open) input.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    const panel = toolbar.current?.closest(".selfme-preview-panel");
    const keyboard = (event: Event) => {
      if (
        !(event instanceof KeyboardEvent) ||
        !(event.metaKey || event.ctrlKey) ||
        event.key.toLowerCase() !== "f"
      )
        return;
      event.preventDefault();
      setOpen(true);
      input.current?.focus({ preventScroll: true });
    };
    panel?.addEventListener("keydown", keyboard);
    return () => panel?.removeEventListener("keydown", keyboard);
  }, []);

  useEffect(() => {
    hits.current = [];
    const container = toolbar.current?.closest<HTMLElement>(".preview-article");
    if (open && container && query.trim()) {
      hits.current = findRanges(container, root, query.trim());
      CSS.highlights?.set(
        "selfme-preview-find",
        new Highlight(...hits.current),
      );
    }
    setCount(hits.current.length);
    setPosition(0);
    return () => {
      CSS.highlights?.delete("selfme-preview-find");
      CSS.highlights?.delete("selfme-preview-active-hit");
    };
  }, [root, revision, open, query]);

  function move(by: number) {
    if (!hits.current.length) return;
    const next = (position + by + hits.current.length) % hits.current.length;
    const range = hits.current[next];
    CSS.highlights?.set("selfme-preview-active-hit", new Highlight(range));
    range.startContainer.parentElement?.scrollIntoView({
      block: "center",
      inline: "nearest",
    });
    setPosition(next);
  }
  function close() {
    setOpen(false);
    requestAnimationFrame(() => toggle.current?.focus({ preventScroll: true }));
  }
  return (
    <div className="resource-text-find" data-open={open} ref={toolbar}>
      {open ? (
        <>
          <label className="resource-find-field">
            <DesignIcon name="search" />
            <input
              ref={input}
              type="search"
              aria-label={tr("在文件中查找")}
              placeholder={tr("查找文字")}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  move(event.shiftKey ? -1 : 1);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  event.stopPropagation();
                  close();
                }
              }}
            />
          </label>
          <small role="status">
            {query.trim()
              ? count
                ? `${position + 1} / ${count}${count === 500 ? "+" : ""}`
                : tr("未找到匹配内容")
              : ""}
          </small>
          <button
            type="button"
            className="ui-icon-button"
            aria-label={tr("上一处")}
            disabled={!count}
            onClick={() => move(-1)}
          >
            <DesignIcon name="chevron-up" />
          </button>
          <button
            type="button"
            className="ui-icon-button"
            aria-label={tr("下一处")}
            disabled={!count}
            onClick={() => move(1)}
          >
            <DesignIcon name="chevron-down" />
          </button>
          <button
            type="button"
            className="ui-icon-button"
            aria-label={tr("关闭查找")}
            onClick={close}
          >
            <DesignIcon name="x" />
          </button>
        </>
      ) : (
        <button
          ref={toggle}
          type="button"
          className="ui-icon-button"
          aria-label={tr("在文件中查找")}
          data-tooltip={tr("在文件中查找")}
          onClick={() => setOpen(true)}
        >
          <DesignIcon name="search" />
        </button>
      )}
    </div>
  );
}
