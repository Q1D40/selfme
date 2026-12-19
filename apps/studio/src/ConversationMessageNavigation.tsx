import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from "react";
import type { UserInput } from "../../../packages/contracts/src/contracts.ts";
import { inputBody, excerptText } from "./message-actions.ts";
import {
  followReading,
  markStep,
  messageTime,
  navigationStatus,
  replyExcerpt,
  readingOwners,
  type NavigationEntry,
} from "./message-navigation.ts";
import type { MentionRole } from "./role-mentions.tsx";
import { useLocale, useT } from "./localization.tsx";
import "./conversation-message-navigation.css";

type Pane = RefObject<HTMLDivElement | null>;
type Props = {
  entries: NavigationEntry[];
  scrollRef: Pane;
  contentRef: Pane;
  onLocate(input: UserInput): boolean;
  bookmarks?: readonly string[];
  onBookmark(inputId: string, bookmarked: boolean): void;
  saving: boolean;
  displayExpert(role: MentionRole): string;
};

function useReadingLayout(scrollRef: Pane, contentRef: Pane) {
  const [layout, setLayout] = useState({ width: 0, height: 0, top: 0 });
  const [visible, setVisible] = useState<ReadonlySet<string>>(() => new Set());

  useLayoutEffect(() => {
    const scroll = scrollRef.current,
      content = contentRef.current;
    if (!scroll || !content) return;
    const measure = () => {
      const height = scroll.clientHeight,
        top = scroll.offsetTop;
      // Ignore the response spacer, which is a sibling of the transcript.
      const width =
        height && content.offsetHeight >= height * 3 ? scroll.clientWidth : 0;
      setLayout((old) =>
        old.width === width && old.height === height && old.top === top
          ? old
          : { width, height, top },
      );
    };
    const size = new ResizeObserver(measure);
    size.observe(scroll);
    size.observe(content);
    measure();

    // Observe actual blocks rather than inferring the turn from a fixed line.
    // A response can fill the entire viewport while its prompt is offscreen.
    let owners = new Map<HTMLElement, string>();
    const inView = new Set<HTMLElement>();
    function publish() {
      const ids = new Set<string>();
      for (const node of inView) {
        const id = owners.get(node);
        if (id) ids.add(id);
      }
      setVisible((old) =>
        old.size === ids.size && [...ids].every((id) => old.has(id))
          ? old
          : ids,
      );
    }
    const observer = new IntersectionObserver(
      (changes) => {
        for (const change of changes) {
          const node = change.target as HTMLElement;
          if (
            owners.has(node) &&
            change.isIntersecting &&
            change.intersectionRect.height > 0
          )
            inView.add(node);
          else inView.delete(node);
        }
        publish();
      },
      { root: scroll, threshold: Number.EPSILON },
    );

    // Only the membership and ownership of top-level blocks matter here.
    // Streaming text and expanded disclosures need no reindexing.
    const blocks = new MutationObserver(index);
    function index() {
      const children = Array.from(content!.children).filter(
        (node): node is HTMLElement => node instanceof HTMLElement,
      );
      const next = readingOwners(children);
      for (const node of owners.keys()) {
        if (next.has(node)) continue;
        observer.unobserve(node);
        inView.delete(node);
      }
      for (const node of next.keys()) {
        if (!owners.has(node)) observer.observe(node);
      }
      owners = next;
      blocks.disconnect();
      blocks.observe(content!, { childList: true });
      for (const node of children) {
        blocks.observe(node, {
          attributes: true,
          attributeFilter: ["data-navigation-input", "data-navigation-run"],
        });
      }
      publish();
    }
    index();
    return () => {
      size.disconnect();
      observer.disconnect();
      blocks.disconnect();
    };
  }, [scrollRef, contentRef]);
  return { ...layout, visible };
}

function BookmarkIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 24 24"
      aria-hidden="true"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinejoin="round"
      fill={filled ? "currentColor" : "none"}
    >
      <path d="M5.3 5.2A2.2 2.2 0 0 1 7.5 3h9a2.2 2.2 0 0 1 2.2 2.2v15.5L12 16.4l-6.7 4.3z" />
    </svg>
  );
}

function Preview({
  entry,
  top,
  height,
  width,
  marked,
  saving,
  onBookmark,
  displayExpert,
  id,
}: Pick<Props, "saving" | "onBookmark" | "displayExpert"> & {
  id: string;
  entry: NavigationEntry;
  top: number;
  height: number;
  width: number;
  marked: boolean;
}) {
  const tr = useT(),
    locale = useLocale();
  const panel = useRef<HTMLDivElement>(null);
  const { input, reply } = entry;
  const excerpt = reply?.text && replyExcerpt(reply.text);
  const label = marked ? tr("移除书签") : tr("添加书签");
  useLayoutEffect(() => {
    const card = panel.current;
    if (!card) return;
    const place = () => {
      card.style.top =
        Math.max(
          8,
          Math.min(top - card.offsetHeight / 2, height - card.offsetHeight - 8),
        ) + "px";
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(card);
    return () => observer.disconnect();
  }, [top, height, input.id]);
  return (
    <div
      className="message-navigation-preview"
      role="dialog"
      aria-label={tr("消息预览")}
      id={id}
      ref={panel}
      style={{ maxWidth: Math.max(0, width - 64), maxHeight: height - 16 }}
    >
      <div className="navigation-exchange">
        <div className="navigation-question" dir="auto">
          {excerptText(inputBody(input), 300) || tr("附件")}
        </div>
        {excerpt ? (
          <div className="navigation-reply" dir="auto">
            {reply?.expert && <strong>{displayExpert(reply.expert)} · </strong>}
            {excerpt}
          </div>
        ) : (
          <div className="navigation-status">{tr(navigationStatus(entry))}</div>
        )}
      </div>
      <footer>
        <time dateTime={input.createdAt}>
          {messageTime(input.createdAt, locale)}
        </time>
        <button
          className="navigation-bookmark"
          type="button"
          aria-label={label}
          aria-pressed={marked}
          aria-disabled={saving}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => {
            if (!saving) onBookmark(input.id, !marked);
          }}
        >
          <BookmarkIcon filled={marked} />
        </button>
      </footer>
    </div>
  );
}

export function ConversationMessageNavigation(props: Props) {
  const layout = useReadingLayout(props.scrollRef, props.contentRef);
  // Only mount the scrolling rail after the transcript itself is measurable.
  if (!layout.width || layout.height < 100) return null;
  return <Rail {...props} layout={layout} />;
}

const overscan = 5;

function Rail({
  entries,
  bookmarks,
  layout,
  onLocate,
  ...props
}: Props & { layout: ReturnType<typeof useReadingLayout> }) {
  const tr = useT();
  const dialogId = useId();
  const root = useRef<HTMLDivElement>(null);
  const rail = useRef<HTMLDivElement>(null);
  const [filtered, setFiltered] = useState(false);
  const [offset, setOffset] = useState(0);
  const [active, setActive] = useState("");
  const [preview, setPreview] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const waiting = useRef("");
  const focusAfterScroll = useRef<number | null>(null);
  const pointer = useRef<{ x: number; y: number } | null>(null);

  const marked = new Set(bookmarks);
  const capacity = Math.max(1, Math.floor((layout.height - 64) / markStep));
  const hasFilter =
    marked.size > 0 &&
    entries.length > capacity &&
    entries.some(({ input }) => marked.has(input.id));
  const selected = filtered && hasFilter;
  const messages = selected
    ? entries.filter(({ input }) => marked.has(input.id))
    : entries;
  const height = Math.min(capacity, messages.length) * markStep;
  const y = Math.round(
    (layout.height - Math.min(capacity, entries.length) * markStep) / 2,
  );
  const reading = ({ input }: NavigationEntry) => layout.visible.has(input.id);
  const firstRead = messages.findIndex(reading);
  const lastRead = messages.findLastIndex(reading);
  const peak = active
    ? messages.findIndex(({ input }) => input.id === active)
    : -1;
  const first = Math.floor(offset / markStep);
  const start = Math.max(0, first - overscan);
  const end = Math.min(messages.length, first + capacity + overscan + 1);
  const last =
    Math.min(Math.ceil((offset + height) / markStep), messages.length) - 1;
  const tabStop = [peak, firstRead, lastRead, first].find(
    (index) => index >= first && index <= last,
  );
  const showing =
    peak >= 0 && preview === active && peak >= first && peak <= last;
  const trackTop = useRef(0);

  function scrollTo(top: number) {
    if (!rail.current) return;
    rail.current.scrollTop = top;
    trackTop.current = rail.current.scrollTop;
    setOffset(trackTop.current);
  }
  function cancel() {
    clearTimeout(timer.current);
    waiting.current = "";
  }
  function hide() {
    cancel();
    setActive("");
    setPreview("");
  }
  function show(id: string, immediately = false) {
    if (waiting.current === id && !immediately) return;
    cancel();
    setActive(id);
    if (immediately || preview) setPreview(id);
    else {
      waiting.current = id;
      timer.current = setTimeout(() => {
        waiting.current = "";
        setPreview(id);
      }, 140);
    }
  }
  function focusMark(index: number) {
    if (!rail.current || !messages[index]) return;
    focusAfterScroll.current = index;
    scrollTo(
      followReading(index, messages.length, capacity, rail.current.scrollTop),
    );
    show(messages[index].input.id, true);
    focusRenderedMark();
  }
  function focusRenderedMark() {
    const index = focusAfterScroll.current;
    if (index === null) return;
    const button = rail.current?.querySelector<HTMLButtonElement>(
      '[data-index="' + index + '"]',
    );
    if (button) {
      focusAfterScroll.current = null;
      button.focus({ preventScroll: true });
    }
  }
  useLayoutEffect(focusRenderedMark);
  useEffect(() => () => clearTimeout(timer.current), []);
  useLayoutEffect(() => {
    if (filtered && !hasFilter) setFiltered(false);
    if (active && peak === -1) {
      pointer.current = null;
      hide();
    }
  }, [hasFilter, filtered, peak, active]);

  // Wheel browsing changes only the rail. New snapshots, including replies and
  // bookmark changes, must not pull it back to the reading position.
  useLayoutEffect(() => {
    if (!rail.current) return;
    const focused = root.current?.querySelector(":focus-visible");
    const top = rail.current.scrollTop;
    if (focused && peak >= 0)
      scrollTo(followReading(peak, messages.length, capacity, top));
    else if (selected) scrollTo(0);
    else if (firstRead >= 0)
      scrollTo(
        followReading(firstRead, messages.length, capacity, top, lastRead),
      );
  }, [firstRead, lastRead, capacity, selected]);

  function changeFilter() {
    hide();
    setFiltered(!selected);
  }
  function locate(input: UserInput) {
    if (!onLocate(input)) return;
    hide();
    setFiltered(false);
    // Also cover a click on the current turn after independent wheel scrolling.
    scrollTo(
      followReading(
        entries.findIndex((row) => row.input.id === input.id),
        entries.length,
        capacity,
        trackTop.current,
      ),
    );
  }
  function move(event: KeyboardEvent, index: number) {
    const destination = {
      Home: 0,
      End: messages.length - 1,
      ArrowUp: index - 1,
      ArrowDown: index + 1,
    }[event.key];
    if (destination !== undefined) {
      event.preventDefault();
      focusMark(Math.min(messages.length - 1, Math.max(0, destination)));
    } else if (event.key === "ArrowRight" && showing) {
      event.preventDefault();
      root.current
        ?.querySelector<HTMLButtonElement>(".navigation-bookmark")
        ?.focus({ preventScroll: true });
    }
  }

  useEffect(() => {
    if (!active && !selected) return;
    const escape = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      if (root.current?.contains(document.activeElement) && peak >= 0)
        focusMark(peak);
      hide();
      setFiltered(false);
    };
    const outside = (e: Event) => {
      if (!root.current?.contains(e.target as Node)) {
        hide();
        setFiltered(false);
      }
    };
    document.addEventListener("keydown", escape, true);
    document.addEventListener("pointerdown", outside, true);
    return () => {
      document.removeEventListener("keydown", escape, true);
      document.removeEventListener("pointerdown", outside, true);
    };
  }, [active, selected, peak]);

  return (
    <div
      className="conversation-message-navigation"
      ref={root}
      style={{ top: layout.top, height: layout.height }}
      data-browsing={selected || undefined}
      data-exploring={peak >= 0 || undefined}
      onBlur={(e) => {
        if (
          !e.currentTarget.contains(e.relatedTarget) &&
          !e.currentTarget.matches(":hover")
        ) {
          hide();
          setFiltered(false);
        }
      }}
      onPointerEnter={() => {
        if (preview) cancel();
      }}
      onPointerLeave={() => {
        pointer.current = null;
        cancel();
        if (!root.current?.querySelector(":focus-visible"))
          timer.current = setTimeout(hide, 150);
      }}
      onKeyDown={(e) => {
        if (
          e.key === "ArrowLeft" &&
          showing &&
          !rail.current?.contains(e.target as Node)
        ) {
          e.preventDefault();
          focusMark(peak);
        }
      }}
    >
      {hasFilter && (
        <button
          className="navigation-filter"
          type="button"
          style={{ top: y - 31 }}
          aria-label={tr("只看书签")}
          data-tooltip={tr("只看书签")}
          aria-pressed={selected}
          onPointerEnter={hide}
          onClick={changeFilter}
        >
          <BookmarkIcon filled={selected} />
        </button>
      )}
      {!selected &&
        firstRead >= 0 &&
        (lastRead < first || firstRead > last) && (
          <span
            className="navigation-position"
            data-above={lastRead < first}
            aria-label={
              lastRead < first ? tr("阅读位置在上方") : tr("阅读位置在下方")
            }
            style={{ top: lastRead < first ? y - 8 : y + height + 3 }}
          />
        )}
      <div
        className="message-navigation-track"
        ref={rail}
        role="toolbar"
        aria-label={tr("消息定位")}
        aria-orientation="vertical"
        data-before={offset > 0 || undefined}
        data-after={offset + height < messages.length * markStep || undefined}
        style={{ top: y, height }}
        onPointerLeave={() => {
          pointer.current = null;
        }}
        onScroll={({ currentTarget }) => {
          if (currentTarget.scrollTop === trackTop.current) return;
          trackTop.current = currentTarget.scrollTop;
          setOffset(currentTarget.scrollTop);
          hide();
          // Native trackpad inertia can continue well after the last pointermove.
          const point = pointer.current;
          if (point)
            timer.current = setTimeout(() => {
              const mark = document
                .elementFromPoint(point.x, point.y)
                ?.closest<HTMLButtonElement>(".message-navigation-marker");
              if (mark?.dataset.id && rail.current?.contains(mark))
                show(mark.dataset.id, true);
            }, 120);
        }}
        onPointerMove={(event) => {
          if (event.pointerType === "touch") return;
          const previous = pointer.current;
          const { clientX: x, clientY: y } = event;
          if (previous?.x === x && previous.y === y) return;
          pointer.current = { x, y };
          const button = (event.target as Element).closest<HTMLButtonElement>(
            ".message-navigation-marker",
          );
          if (!button?.dataset.id) return;
          // Travelling diagonally toward the card should not switch turns.
          if (
            previous &&
            showing &&
            x > previous.x &&
            Math.abs(y - previous.y) <= (x - previous.x) * 2
          )
            return;
          show(button.dataset.id);
        }}
      >
        <div
          style={{ height: messages.length * markStep, position: "relative" }}
        >
          {messages.slice(start, end).map(({ input }, local) => {
            const index = local + start;
            const distance = Math.abs(peak - index);
            return (
              <button
                type="button"
                key={input.id}
                className="message-navigation-marker"
                tabIndex={index === tabStop ? 0 : -1}
                style={{ top: index * markStep, height: markStep }}
                data-id={input.id}
                data-index={index}
                data-distance={peak >= 0 && distance < 4 ? distance : undefined}
                data-bookmarked={marked.has(input.id) || undefined}
                data-in-view={layout.visible.has(input.id) || undefined}
                aria-current={index === firstRead || undefined}
                aria-label={tr(
                  "定位消息：{0}",
                  excerptText(inputBody(input).replace(/\s+/gu, " "), 90) ||
                    tr("附件"),
                )}
                aria-controls={showing && peak === index ? dialogId : undefined}
                onKeyDown={(event) => move(event, index)}
                onFocus={(event) => {
                  if (event.currentTarget.matches(":focus-visible"))
                    show(input.id, true);
                }}
                onClick={() => locate(input)}
              >
                <span />
              </button>
            );
          })}
        </div>
      </div>
      {showing && (
        <Preview
          id={dialogId}
          entry={messages[peak]}
          top={y + (peak + 0.5) * markStep - offset}
          height={layout.height}
          width={layout.width}
          onBookmark={props.onBookmark}
          saving={props.saving}
          displayExpert={props.displayExpert}
          marked={marked.has(active)}
        />
      )}
    </div>
  );
}
