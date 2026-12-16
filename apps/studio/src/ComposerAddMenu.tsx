import {
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
  type RefObject,
} from "react";
import { DesignIcon, type DesignIconName } from "./DesignIcon.tsx";
import { RoleAvatar } from "./ConversationExperts.tsx";
import {
  quickMentionMembers,
  searchComposerChoices,
} from "./composer-menu-order.ts";
import { useT } from "./localization.tsx";
import "./composer-add-menu.css";

export type ComposerAddSection =
  | "content"
  | "experts"
  | "workbenches"
  | "skills"
  | "plugins"
  | "connectors"
  | "tools";
export type ComposerAddEntry = {
  id: string;
  roleId?: string;
  section: ComposerAddSection;
  label: string;
  detail?: string;
  icon?: DesignIconName;
  image?: string;
  keywords?: string;
  status?: string;
  disabled?: boolean;
  selected?: boolean;
  anotherExpert?: { id: string; name: string };
};

type Category = Exclude<ComposerAddSection, "tools"> | "members";
const categories: Record<
  Category,
  { label: string; icon: DesignIconName; empty: string }
> = {
  content: {
    label: "引用已有内容",
    icon: "link",
    empty: "当前还没有可引用的内容",
  },
  members: { label: "对话成员", icon: "experts", empty: "没有匹配结果" },
  experts: { label: "添加专家", icon: "experts", empty: "暂无可添加的专家" },
  workbenches: { label: "工作台", icon: "workbench", empty: "暂无可用工作台" },
  skills: { label: "技能", icon: "skills", empty: "暂无可用技能" },
  plugins: { label: "插件", icon: "extension", empty: "暂无可用插件" },
  connectors: { label: "连接器", icon: "connector", empty: "暂无可用连接器" },
};

type Item<Entry> = {
  key: string;
  label: string;
  icon: DesignIconName;
  group: string;
  detail?: string;
  category?: Category;
  action?: "files" | "folder";
  anotherExpertId?: string;
  entry?: Entry;
};

const margin = 10;
const popupWidth = 328;
export type ComposerMenuOrigin = "add" | "workbench";

export type ComposerAddMenuHandle = {
  toggleWorkbenches: (origin: HTMLButtonElement) => void;
  handleComposerKey: (event: KeyboardEvent<HTMLTextAreaElement>) => boolean;
};

export function ComposerAddMenu<Entry extends ComposerAddEntry>({
  id,
  entries,
  onPick,
  onFiles,
  onFolder,
  onClearWorkbench,
  onOpenChange,
  assistantEntry,
  recentExpertIds = [],
  mentionQuery,
  ambiguousMemberIds,
  onDismissMention,
  onAddExperts,
  onAddAnotherExpert,
  menuRef,
  editorRef,
  disabled,
}: {
  id: string;
  entries: readonly Entry[];
  onPick: (entry: Entry) => void;
  onFiles: () => void;
  onFolder: () => void;
  onClearWorkbench?: () => void;
  onOpenChange?: (origin: ComposerMenuOrigin | null) => void;
  assistantEntry?: Entry;
  recentExpertIds?: readonly string[];
  mentionQuery?: string | null;
  ambiguousMemberIds?: readonly string[];
  onDismissMention?: () => void;
  onAddExperts: (roleIds: string[]) => boolean | Promise<boolean>;
  onAddAnotherExpert: (expertId: string) => Promise<boolean>;
  menuRef?: Ref<ComposerAddMenuHandle>;
  editorRef?: RefObject<HTMLTextAreaElement | null>;
  disabled?: boolean;
}) {
  const tr = useT();
  const resultsId = id + "-results";
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [opener, setOpener] = useState<HTMLButtonElement | null>(null);
  const directWorkbench = !!opener && opener !== trigger.current;
  const plusOpen = !!opener && !directWorkbench;
  const mentioning = mentionQuery != null;
  const open = !!opener || mentioning;
  const [checked, setChecked] = useState<readonly string[]>([]);
  const [adding, setAdding] = useState(false);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const [category, setCategory] = useState<Category>();
  const [query, setQuery] = useState("");
  const [activeKey, setActiveKey] = useState("");
  const [position, setPosition] = useState({
    left: margin,
    bottom: margin,
    maxHeight: 430,
  });
  const inlineSearch = mentioning && !category;
  const chooseMember = mentioning && !!ambiguousMemberIds?.length;
  const filter = inlineSearch ? mentionQuery : query;
  const searching = !!filter.trim();
  const onOpenChangeRef = useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;

  function editor() {
    return (
      editorRef?.current ??
      root.current?.closest(".composer")?.querySelector("textarea")
    );
  }
  function close(restoreFocus = false) {
    if (mentioning) onDismissMention?.();
    if (opener) {
      setOpener(null);
      onOpenChangeRef.current?.(null);
    }
    if (restoreFocus)
      (mentioning ? editor() : opener)?.focus({ preventScroll: true });
  }
  function show(initial?: Category, origin = trigger.current) {
    if (disabled || !origin) return;
    if (mentioning) onDismissMention?.();
    setCategory(initial);
    setActiveKey("");
    setQuery("");
    setChecked([]);
    setOpener(origin);
    onOpenChangeRef.current?.(origin === trigger.current ? "add" : "workbench");
  }
  function browse(next?: Category) {
    setCategory(next);
    setQuery("");
    setActiveKey("");
    setChecked([]);
    if (list.current) list.current.scrollTop = 0;
  }

  useLayoutEffect(() => {
    if (!open) {
      setCategory(undefined);
      setQuery("");
      setChecked([]);
    }
    setActiveKey("");
    if (list.current) list.current.scrollTop = 0;
  }, [open, mentionQuery]);

  useLayoutEffect(() => {
    if (!open) return;
    const composer = root.current?.closest(".composer");
    const anchorElement = mentioning ? composer : opener;
    if (!anchorElement) return;
    const place = () => {
      const anchor = anchorElement.getBoundingClientRect();
      const width = Math.min(popupWidth, window.innerWidth - 2 * margin);
      const left = Math.max(
        margin,
        Math.min(anchor.left, window.innerWidth - width - margin),
      );
      setPosition({
        left,
        bottom: window.innerHeight - anchor.top + 7,
        maxHeight: Math.max(0, anchor.top - margin - 7),
      });
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(composer ?? anchorElement);
    if (anchorElement !== composer) observer.observe(anchorElement);
    if (!mentioning && root.current?.parentElement)
      observer.observe(root.current.parentElement);
    const conversationPane = anchorElement.closest(".collaboration");
    if (conversationPane) observer.observe(conversationPane);
    window.addEventListener("resize", place);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", place);
    };
  }, [open, mentioning, opener]);

  useLayoutEffect(() => {
    if (!open) return;
    (inlineSearch ? editor() : search.current)?.focus({ preventScroll: true });
  }, [open, inlineSearch, category, opener]);

  useEffect(() => {
    if (!open) return;
    if (disabled && !adding) {
      close();
      return;
    }
    function outside(event: PointerEvent) {
      if (
        !(event.target instanceof Node) ||
        root.current?.contains(event.target) ||
        opener?.contains(event.target)
      )
        return;
      if (mentioning && event.target === editor()) return;
      close();
    }
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open, mentioning, opener, disabled, adding, onDismissMention]);

  const rootItems = useMemo(() => {
    function nav(category: Category, group: string): Item<Entry> {
      return {
        key: "nav:" + category,
        category,
        group,
        label: tr(categories[category].label),
        icon: categories[category].icon,
      };
    }
    const items: Item<Entry>[] = [
      {
        key: "action:files",
        action: "files",
        group: "材料",
        label: tr("添加文件"),
        icon: "file",
      },
      {
        key: "action:folder",
        action: "folder",
        group: "材料",
        label: tr("添加文件夹"),
        icon: "folder",
      },
      nav("content", "材料"),
      nav("experts", "工作方式"),
      nav("workbenches", "工作方式"),
    ];
    for (const entry of entries) {
      if (entry.section === "tools")
        items.push({
          key: "item:" + entry.id,
          group: "能力",
          label: entry.label,
          icon: entry.icon ?? "wrench",
          entry,
        });
    }
    items.push(
      nav("skills", "能力"),
      nav("plugins", "能力"),
      nav("connectors", "能力"),
    );
    return items;
  }, [entries, tr]);

  const deeperItems = useMemo(
    () =>
      entries.flatMap((entry): Item<Entry>[] => {
        if (entry.section === "tools") return [];
        return [
          {
            key: "item:" + entry.section + ":" + entry.id,
            group:
              entry.section === "experts"
                ? "专家"
                : categories[entry.section].label,
            label: entry.label,
            detail: entry.detail,
            icon: entry.icon ?? categories[entry.section].icon,
            entry,
          },
        ];
      }),
    [entries],
  );

  function member(entry: Entry): Item<Entry> {
    return {
      key: "item:experts:" + entry.id,
      label: entry.label,
      group: "对话成员",
      icon: "experts",
      detail: entry.detail,
      entry,
    };
  }
  const joined = entries.filter(
    (entry) => entry.section === "experts" && entry.selected,
  );
  const members = joined.map(member);
  if (assistantEntry) members.unshift(member(assistantEntry));
  let candidates: Item<Entry>[];
  if (chooseMember)
    candidates = members.filter(
      ({ entry }) => entry?.roleId && ambiguousMemberIds.includes(entry.roleId),
    );
  else if (category === "members") candidates = members;
  else if (category)
    candidates = deeperItems.filter((item) => item.entry?.section === category);
  else if (searching) {
    candidates = [
      ...members,
      ...rootItems,
      ...deeperItems.filter(
        (item) => !(item.entry?.section === "experts" && item.entry.selected),
      ),
    ];
  } else if (mentioning && joined.length) {
    candidates = quickMentionMembers(joined, recentExpertIds).map(member);
    if (joined.length > 3)
      candidates.push({
        key: "nav:members",
        group: "对话成员",
        category: "members",
        label: tr("查看全部成员"),
        icon: "experts",
      });
    candidates.push(...rootItems);
  } else candidates = rootItems;

  const groups = new Map<string, Item<Entry>[]>();
  const matches = searching
    ? searchComposerChoices(candidates, filter, tr, inlineSearch)
    : candidates;
  for (const item of matches) {
    const group = category ? "" : item.group;
    if (!groups.has(group)) groups.set(group, []);
    groups.get(group)!.push(item);
  }
  const bulk = category === "experts" && !chooseMember;
  function unavailable(item: Item<Entry>) {
    if (adding) return true;
    if (item.entry?.section === "experts" && item.entry.selected) return bulk;
    return !!item.entry?.disabled;
  }
  const ordered = Array.from(groups.values()).flat();
  function anotherAction(item: Item<Entry>): Item<Entry> | undefined {
    const expert = bulk && plusOpen && item.entry?.anotherExpert;
    if (!expert) return;
    return {
      key: `another:${expert.id}`,
      group: item.group,
      icon: "plus",
      label: expert.name,
      anotherExpertId: expert.id,
    };
  }
  const enabled = ordered.flatMap((item) => {
    const another = anotherAction(item);
    return !unavailable(item) ? [item] : another && !adding ? [another] : [];
  });
  const active =
    enabled.find((item) => item.key === activeKey) ??
    (searching && !chooseMember
      ? enabled.find((item) => !item.anotherExpertId)
      : undefined);
  const optionId = (key: string) => id + "-item-" + encodeURIComponent(key);
  const selectedRoles = checked.filter((roleId) =>
    deeperItems.some(
      (item) =>
        item.entry?.roleId === roleId &&
        !item.entry.selected &&
        !item.entry.disabled,
    ),
  );

  useLayoutEffect(() => {
    const node = editor();
    if (!inlineSearch || !node) return;
    node.setAttribute("aria-controls", resultsId);
    node.setAttribute("aria-haspopup", "listbox");
    if (active)
      node.setAttribute("aria-activedescendant", optionId(active.key));
    else node.removeAttribute("aria-activedescendant");
    return () => {
      node.removeAttribute("aria-controls");
      node.removeAttribute("aria-haspopup");
      node.removeAttribute("aria-activedescendant");
    };
  }, [inlineSearch, active?.key, id]);

  function select(item: Item<Entry>) {
    if (unavailable(item)) return;
    if (item.anotherExpertId) {
      setAdding(true);
      void onAddAnotherExpert(item.anotherExpertId).finally(() =>
        setAdding(false),
      );
      return;
    }
    if (item.category) return browse(item.category);
    if (bulk && item.entry?.roleId) {
      const roleId = item.entry.roleId;
      setChecked((previous) =>
        previous.includes(roleId)
          ? previous.filter((value) => value !== roleId)
          : [...previous, roleId],
      );
      return;
    }
    if (!mentioning) close(true);
    if (item.action === "files") onFiles();
    else if (item.action === "folder") onFolder();
    else if (item.entry) onPick(item.entry);
    if (mentioning) close();
  }

  async function addSelection() {
    if (!selectedRoles.length || adding) return;
    const submittedFrom = confirmRef.current;
    setAdding(true);
    try {
      if ((await onAddExperts(selectedRoles)) && submittedFrom?.isConnected)
        close(true);
    } finally {
      setAdding(false);
    }
  }

  function keys(event: KeyboardEvent<HTMLElement>): boolean {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)
      return false;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      if (category && !directWorkbench) browse();
      else close(true);
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (enabled.length) {
        const index = active
          ? enabled.findIndex((item) => item.key === active.key)
          : -1;
        const next =
          event.key === "ArrowDown"
            ? (index + 1) % enabled.length
            : index <= 0
              ? enabled.length - 1
              : index - 1;
        const key = enabled[next].key;
        setActiveKey(key);
        document
          .getElementById(optionId(key))
          ?.scrollIntoView({ block: "nearest" });
      }
    } else if (
      event.key === "Enter" &&
      !event.shiftKey &&
      (event.target === search.current || event.target === editor())
    ) {
      event.preventDefault();
      if (active) select(active);
    } else if (
      event.key === "Backspace" &&
      !query &&
      category &&
      !directWorkbench &&
      event.target === search.current
    ) {
      event.preventDefault();
      browse();
    } else if (event.key === "Tab" && event.target === editor()) {
      close();
      return false;
    } else if (
      event.key === "Tab" &&
      !event.shiftKey &&
      event.target === search.current &&
      bulk &&
      selectedRoles.length
    ) {
      event.preventDefault();
      confirmRef.current?.focus();
    } else return false;
    return true;
  }
  useImperativeHandle(menuRef, () => ({
    toggleWorkbenches: (origin) =>
      opener === origin ? close(true) : show("workbenches", origin),
    handleComposerKey: (event) => mentioning && keys(event),
  }));
  function changeQuery(text: string) {
    setQuery(text);
    setActiveKey("");
    if (list.current) list.current.scrollTop = 0;
  }
  return (
    <div
      ref={root}
      className="composer-add-control"
      onBlur={(event) => {
        if (
          open &&
          event.relatedTarget instanceof Node &&
          !event.currentTarget.contains(event.relatedTarget) &&
          !opener?.contains(event.relatedTarget) &&
          !(mentioning && event.relatedTarget === editor())
        )
          close();
      }}
    >
      <button
        type="button"
        ref={trigger}
        className="icon-button composer-add composer-add-trigger"
        aria-haspopup="dialog"
        aria-expanded={plusOpen}
        aria-controls={plusOpen ? id : undefined}
        aria-label={tr("添加到对话")}
        data-tooltip={open ? undefined : tr("添加到对话")}
        disabled={disabled}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            show();
          }
        }}
        onClick={() => (plusOpen ? close() : show())}
      >
        <DesignIcon name="plus" />
      </button>
      {open && (
        <section
          className="ui-popup composer-add-popup"
          data-source={
            mentioning ? "mention" : directWorkbench ? "workbench" : "add"
          }
          id={id}
          style={position}
          role="dialog"
          aria-label={tr(directWorkbench ? "工作台" : "添加到对话")}
          onKeyDown={keys}
        >
          {category && (
            <div className="composer-add-crumb">
              {!directWorkbench && (
                <button
                  type="button"
                  className="ui-icon-button"
                  aria-label={tr("返回")}
                  data-tooltip={tr("返回")}
                  onClick={() => browse()}
                >
                  <DesignIcon name="arrow-left" />
                </button>
              )}
              <strong>{tr(categories[category].label)}</strong>
            </div>
          )}
          {!inlineSearch && (
            <div className="composer-add-search">
              <DesignIcon name="search" />
              <input
                ref={search}
                role="combobox"
                autoComplete="off"
                spellCheck={false}
                value={query}
                aria-label={tr(
                  category === "workbenches"
                    ? "查找工作台"
                    : "搜索可添加的内容",
                )}
                aria-controls={resultsId}
                aria-expanded="true"
                aria-autocomplete="list"
                aria-activedescendant={
                  active ? optionId(active.key) : undefined
                }
                placeholder={category ? tr("搜索") : tr("搜索可添加的内容…")}
                onChange={(event) => changeQuery(event.target.value)}
              />
              {query && (
                <button
                  type="button"
                  className="ui-icon-button"
                  aria-label={tr("清除搜索")}
                  onClick={() => {
                    changeQuery("");
                    search.current?.focus();
                  }}
                >
                  <DesignIcon name="x" />
                </button>
              )}
            </div>
          )}
          <div
            ref={list}
            className="composer-add-results"
            role="listbox"
            tabIndex={-1}
            aria-multiselectable={bulk || undefined}
            id={resultsId}
            aria-label={tr(
              category ? categories[category].label : "添加到对话",
            )}
          >
            {Array.from(groups, ([group, choices]) => (
              <div
                key={group}
                className="composer-add-group"
                role="group"
                aria-label={tr(group || categories[category!].label)}
              >
                {group && (
                  <div aria-hidden="true" className="composer-add-group-label">
                    {tr(group)}
                  </div>
                )}
                {choices.map((item) => {
                  const another = anotherAction(item);
                  const option = (
                    <button
                      key={item.key}
                      type="button"
                      role="option"
                      id={optionId(item.key)}
                      tabIndex={-1}
                      aria-selected={
                        bulk
                          ? !!(
                              item.entry?.selected ||
                              checked.includes(item.entry?.roleId ?? "")
                            )
                          : item.entry?.section === "workbenches"
                            ? !!item.entry.selected
                            : active?.key === item.key
                      }
                      data-active={active?.key === item.key || undefined}
                      data-role-id={item.entry?.roleId}
                      disabled={unavailable(item)}
                      data-item={item.key}
                      className="composer-add-option"
                      title={
                        item.detail
                          ? item.label + " · " + item.detail
                          : undefined
                      }
                      onPointerMove={(event) => {
                        if (
                          event.pointerType === "mouse" &&
                          !unavailable(item) &&
                          item.key !== active?.key
                        )
                          setActiveKey(item.key);
                      }}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => select(item)}
                    >
                      <span className="composer-add-glyph">
                        {item.entry?.image ? (
                          <img src={item.entry.image} alt="" />
                        ) : item.entry?.roleId ? (
                          <RoleAvatar
                            id={item.entry.roleId}
                            name={item.label}
                          />
                        ) : (
                          <DesignIcon name={item.icon} />
                        )}
                      </span>
                      <span className="ui-item-copy composer-add-copy">
                        <span>{item.label}</span>
                        {item.detail && <small>{item.detail}</small>}
                      </span>
                      {!another &&
                        item.entry?.section === "experts" &&
                        bulk &&
                        item.entry.selected && (
                          <span className="composer-add-status">
                            {tr("已加入")}
                          </span>
                        )}
                      {item.entry?.section === "experts" &&
                        !bulk &&
                        !item.entry.selected &&
                        item.entry !== assistantEntry && (
                          <span className="composer-add-status">
                            {tr("加入并提及")}
                          </span>
                        )}
                      {item.entry?.section === "workbenches" &&
                        item.entry.selected && (
                          <DesignIcon
                            name="check"
                            className="composer-add-trailing"
                          />
                        )}
                      {item.entry?.status && (
                        <span className="composer-add-status">
                          {item.entry.status}
                        </span>
                      )}
                      {item.category && (
                        <DesignIcon
                          name="chevron-right"
                          className="composer-add-trailing"
                        />
                      )}
                      {bulk && !another && (
                        <span
                          className="composer-add-checkbox"
                          aria-hidden="true"
                        >
                          {(item.entry?.selected ||
                            checked.includes(item.entry?.roleId ?? "")) && (
                            <DesignIcon name="check" />
                          )}
                        </span>
                      )}
                    </button>
                  );
                  if (!another) return option;
                  return (
                    <div
                      key={item.key}
                      className="composer-add-expert-with-action"
                      role="presentation"
                    >
                      {option}
                      <button
                        type="button"
                        role="option"
                        tabIndex={-1}
                        id={optionId(another.key)}
                        className="composer-add-another-expert"
                        data-item={another.key}
                        data-active={active?.key === another.key || undefined}
                        aria-selected={active?.key === another.key}
                        aria-label={tr("再添加一位 {0}", another.label)}
                        disabled={adding}
                        onMouseDown={(event) => event.preventDefault()}
                        onPointerMove={(event) => {
                          if (event.pointerType === "mouse")
                            setActiveKey(another.key);
                        }}
                        onClick={() => select(another)}
                      >
                        <DesignIcon name="plus" />
                        {tr("再添加一位")}
                      </button>
                    </div>
                  );
                })}
              </div>
            ))}
          </div>
          {!ordered.length && (
            <p role="status" className="composer-add-empty">
              {tr(
                searching
                  ? "没有匹配结果"
                  : category
                    ? categories[category].empty
                    : "没有匹配结果",
              )}
            </p>
          )}
          {category === "workbenches" && onClearWorkbench && (
            <div className="composer-add-footer composer-workbench-footer">
              <button
                type="button"
                className="composer-add-option"
                data-action="clear-workbench"
                onClick={() => {
                  close();
                  onClearWorkbench();
                }}
              >
                <span className="composer-add-glyph">
                  <DesignIcon name="circle-slash" />
                </span>
                {tr("不使用工作台")}
              </button>
            </div>
          )}
          {bulk && (
            <div className="composer-add-footer">
              <button
                ref={confirmRef}
                type="button"
                className="ui-button ui-button--primary ui-button--small"
                data-action="add-experts"
                disabled={adding || !selectedRoles.length}
                onClick={() => void addSelection()}
              >
                {selectedRoles.length > 1
                  ? tr("添加 {0} 位专家", selectedRoles.length)
                  : selectedRoles.length
                    ? tr("添加 1 位专家")
                    : tr("添加所选专家")}
              </button>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
