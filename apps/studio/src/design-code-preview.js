/* Shared product renderer. */
import { markdownSourceLines } from "./markdown-source.js";

if (typeof window !== "undefined" && typeof document !== "undefined") {
  if (!window.SelfMeUI)
    window.SelfMeUI = {
      toast: function (message, type) {
        window.dispatchEvent(
          new CustomEvent("selfme:code-preview-notice", {
            detail: { message: message, type: type },
          }),
        );
      },
    };
  /* Shared read-only source and unified-diff reader. Source is never evaluated. */
  (function () {
    "use strict";
    var translate = function (value) {
      return value;
    };
    function tr(value) {
      return translate(value);
    }

    var MAX_HIGHLIGHT_LENGTH = 120000,
      MAX_HIGHLIGHT_LINES = 4000;
    var languages = {
      js: ["javascript", "JavaScript"],
      mjs: ["javascript", "JavaScript"],
      cjs: ["javascript", "JavaScript"],
      jsx: ["javascript", "JSX"],
      ts: ["typescript", "TypeScript"],
      tsx: ["typescript", "TSX"],
      json: ["json", "JSON"],
      jsonc: ["json", "JSON"],
      html: ["xml", "HTML"],
      htm: ["xml", "HTML"],
      xml: ["xml", "XML"],
      svg: ["xml", "SVG"],
      vue: ["xml", "Vue"],
      css: ["css", "CSS"],
      scss: ["scss", "SCSS"],
      less: ["less", "Less"],
      py: ["python", "Python"],
      rb: ["ruby", "Ruby"],
      php: ["php", "PHP"],
      pl: ["perl", "Perl"],
      lua: ["lua", "Lua"],
      sh: ["bash", "Shell"],
      bash: ["bash", "Bash"],
      zsh: ["bash", "Zsh"],
      yaml: ["yaml", "YAML"],
      yml: ["yaml", "YAML"],
      ini: ["ini", "INI"],
      toml: ["ini", "TOML"],
      md: ["markdown", "Markdown"],
      markdown: ["markdown", "Markdown"],
      sql: ["sql", "SQL"],
      graphql: ["graphql", "GraphQL"],
      gql: ["graphql", "GraphQL"],
      c: ["c", "C"],
      h: ["c", "C"],
      cc: ["cpp", "C++"],
      cpp: ["cpp", "C++"],
      cxx: ["cpp", "C++"],
      hpp: ["cpp", "C++"],
      cs: ["csharp", "C#"],
      go: ["go", "Go"],
      rs: ["rust", "Rust"],
      java: ["java", "Java"],
      kt: ["kotlin", "Kotlin"],
      kts: ["kotlin", "Kotlin"],
      swift: ["swift", "Swift"],
      m: ["objectivec", "Objective-C"],
      mm: ["objectivec", "Objective-C++"],
      r: ["r", "R"],
      diff: ["diff", "Diff"],
      patch: ["diff", "Diff"],
      txt: ["plaintext", "文本"],
    };

    function el(tag, value, className) {
      var node = document.createElement(tag);
      if (value != null) node.textContent = value;
      if (className) node.className = className;
      return node;
    }
    function source(value) {
      return typeof value === "string" ? value : "";
    }
    function pathName(value) {
      return typeof value === "string" && value ? value : tr("未命名文件");
    }
    function languageFor(path) {
      var name = path.split(/[\\/]/).pop().split(/[?#]/)[0].toLowerCase();
      if (name === "makefile" || name === "gnumakefile")
        return ["makefile", "Makefile"];
      if (/^\.env(?:\.|$)/.test(name)) return ["ini", "ENV"];
      var match = name.match(/\.([a-z0-9]+)$/);
      return match && Object.prototype.hasOwnProperty.call(languages, match[1])
        ? languages[match[1]]
        : ["plaintext", tr("文本")];
    }
    // Display line endings consistently; the clipboard always receives the untouched source.
    function normalized(value) {
      return value.replace(/\r\n?/g, "\n");
    }
    function plainLines(value) {
      return value.split("\n").map(function (line) {
        return [{ text: line, classes: "" }];
      });
    }
    function decode(value) {
      var entities = {
        "&amp;": "&",
        "&lt;": "<",
        "&gt;": ">",
        "&quot;": '"',
        "&#x27;": "'",
        "&#39;": "'",
        "&apos;": "'",
      };
      return value.replace(
        /&(?:amp|lt|gt|quot|apos|#x27|#39);/g,
        function (entity) {
          return entities[entity];
        },
      );
    }
    // highlight.js emits escaped text plus span tokens. Parse only that small format,
    // rebuild with textContent, and reject output that does not preserve the source.
    // This also keeps a multiline comment/string's scopes when it crosses a row.
    function tokenLines(html, value) {
      if (
        typeof html !== "string" ||
        html.length > Math.max(4096, value.length * 60)
      )
        return null;
      var lines = [[]],
        stack = [],
        reconstructed = "",
        cursor = 0,
        pattern = /<[^>]*>|[^<]+|</g,
        match;
      while ((match = pattern.exec(html))) {
        if (match.index !== cursor) return null;
        cursor = pattern.lastIndex;
        var part = match[0];
        if (part === "</span>") {
          if (!stack.length) return null;
          stack.pop();
        } else if (part[0] === "<") {
          var opening = part.match(
            /^<span class="((?:hljs-|language-)[a-zA-Z0-9_-]+(?: [a-zA-Z][a-zA-Z0-9_-]*)*)">$/,
          );
          if (!opening || stack.length >= 64) return null;
          stack.push(opening[1]);
        } else {
          var text = decode(part),
            pieces = text.split("\n");
          reconstructed += text;
          pieces.forEach(function (piece, index) {
            if (index) lines.push([]);
            if (piece)
              lines[lines.length - 1].push({
                text: piece,
                classes: stack.length ? stack[stack.length - 1] : "",
              });
          });
        }
      }
      return cursor === html.length && !stack.length && reconstructed === value
        ? lines
        : null;
    }
    function highlightedLines(value, language, enabled, depth = 0) {
      var fallback = function () {
          return plainLines(value);
        },
        highlighter = window.hljs;
      if (
        enabled === false ||
        language === "plaintext" ||
        value.length > MAX_HIGHLIGHT_LENGTH ||
        value.split("\n").length > MAX_HIGHLIGHT_LINES ||
        depth > 4
      )
        return fallback();
      try {
        if (language === "markdown") {
          return markdownSourceLines(value, (body, info) => {
            const key = info.toLowerCase();
            const embedded = Object.hasOwn(languages, key)
              ? languages[key][0]
              : key;
            return highlightedLines(body, embedded, true, depth + 1);
          });
        }
        if (!highlighter?.getLanguage(language)) return fallback();
        return (
          tokenLines(
            highlighter.highlight(value, {
              language: language,
              ignoreIllegals: true,
            }).value,
            value,
          ) || fallback()
        );
      } catch (_error) {
        return fallback();
      }
    }
    function copyButton(value, label) {
      var button = el("button", label, "code-preview-copy");
      button.type = "button";
      button.dataset.codePreviewCopy = value;
      button.setAttribute("aria-label", label);
      return button;
    }
    function pathLocation(path, options) {
      var full = pathName((options && options.fullPath) || path),
        paths = window.SelfMePathDisplay;
      var location = paths.create({
        path: path,
        fullPath: full,
        displayPath: options && options.displayPath,
        roots: options && options.projectRoots,
        peers: options && options.pathPeers,
        className: "code-preview-path",
        directoryClass: "code-preview-directory",
        filenameClass: "code-preview-filename",
      });
      var display = JSON.parse(location.dataset.pathDisplay).displayPath;
      location.title = full;
      location.dataset.codePreviewPath = display;
      location.dataset.codePreviewFullPath = full;
      location.dataset.fullPath = full;
      return location;
    }
    function pathCopy(path, options) {
      var button = el("button", null, "code-preview-copy-path");
      button.type = "button";
      button.dataset.codePreviewCopy = pathName(
        (options && options.fullPath) || path,
      );
      button.dataset.codePreviewCopyKind = "path";
      button.title = tr("复制完整路径");
      button.setAttribute("aria-label", tr("复制完整路径"));
      if (window.SelfMeUI && typeof window.SelfMeUI.icon === "function")
        button.append(window.SelfMeUI.icon("copy"));
      else button.append(el("span", tr("复制路径")));
      return button;
    }
    function positiveLine(value) {
      return Number.isSafeInteger(value) && value > 0 ? value : null;
    }
    function rangeFor(options, first, count) {
      var range = options && options.range,
        start = range && positiveLine(range.startLine),
        end = range && positiveLine(range.endLine);
      if (
        first == null ||
        start == null ||
        end == null ||
        end < start ||
        start < first ||
        end >= first + count
      )
        return null;
      return { startLine: start, endLine: end };
    }
    function versionLabel(value) {
      return /^sha256:[a-f0-9]{20,}$/i.test(value) ? value.slice(0, 19) : value;
    }
    function context(view, options, range, first, count) {
      if (
        !options ||
        (!options.excerpt &&
          !options.sourceVersion &&
          !options.description &&
          !range)
      )
        return;
      var info = el("div", null, "code-preview-context"),
        meta = el("div", null, "code-preview-context-meta");
      if (typeof options.description === "string" && options.description.trim())
        info.append(
          el("p", options.description.trim(), "code-preview-description"),
        );
      meta.append(
        el(
          "span",
          options.excerpt ? tr("源码摘录") : tr("完整源码"),
          "code-preview-scope",
        ),
      );
      if (typeof options.sourceVersion === "string" && options.sourceVersion) {
        var revision = el("span", null, "code-preview-version"),
          value = el("code", versionLabel(options.sourceVersion));
        value.title = options.sourceVersion;
        revision.append(el("span", tr("版本 ")), value);
        meta.append(revision);
      }
      if (range) {
        var jump = el(
          "button",
          tr("依据 · 第 ") +
            range.startLine +
            (range.endLine !== range.startLine ? "–" + range.endLine : "") +
            tr(" 行"),
          "code-preview-locate",
        );
        jump.type = "button";
        jump.dataset.codePreviewLocate = "true";
        jump.setAttribute(
          "aria-label",
          tr("定位依据，第 ") +
            range.startLine +
            tr(" 至 ") +
            range.endLine +
            tr(" 行"),
        );
        meta.append(jump);
      } else if (options.excerpt)
        meta.append(
          el(
            "span",
            first == null
              ? tr("原文件行号不可用")
              : tr("第 ") +
                  first +
                  (count > 1 ? "–" + (first + count - 1) : "") +
                  tr(" 行"),
            "code-preview-excerpt-note",
          ),
        );
      info.append(meta);
      view.root.insertBefore
        ? view.root.insertBefore(info, view.scroll)
        : view.root.append(info);
    }
    function article(path, language, mode, raw, options) {
      var root = el("article", null, "code-preview");
      root.dataset.codePreview = mode;
      root.dataset.codePreviewLanguage = language[0];
      root.setAttribute(
        "aria-label",
        path +
          (mode === "diff"
            ? tr("，只读差异")
            : options && options.excerpt
              ? tr("，只读源码摘录")
              : tr("，只读代码")),
      );
      if (!options || options.header !== false) {
        var header = el("header", null, "code-preview-header"),
          location = pathLocation(path, options),
          pathGroup = el("div", null, "code-preview-location");
        pathGroup.append(location);
        if (path !== tr("未命名文件"))
          pathGroup.append(pathCopy(path, options));
        header.append(
          pathGroup,
          el("span", tr(language[1]), "code-preview-language"),
        );
        if (mode === "file" && options && options.operation === "create")
          header.append(el("span", tr("新建"), "code-preview-operation"));
        header.append(
          copyButton(
            raw,
            mode === "diff"
              ? tr("复制差异")
              : options && options.excerpt
                ? tr("复制摘录")
                : tr("复制代码"),
          ),
        );
        root.append(header);
      }
      var scroll = el("div", null, "code-preview-scroll");
      scroll.tabIndex = 0;
      scroll.setAttribute("role", "region");
      scroll.setAttribute(
        "aria-label",
        path + (mode === "diff" ? tr("，只读差异内容") : tr("，只读文件内容")),
      );
      var lines = el("div", null, "code-preview-lines");
      scroll.append(lines);
      root.append(scroll);
      return { root: root, lines: lines, scroll: scroll };
    }
    function gutter(number, className, label) {
      var node = el(
        "span",
        number == null ? "" : String(number),
        "code-preview-number" + (className ? " " + className : ""),
      );
      if (label) {
        node.setAttribute("role", "img");
        node.setAttribute("aria-label", label);
      } else node.setAttribute("aria-hidden", "true");
      return node;
    }
    function code(tokens) {
      var node = el("code", null, "code-preview-code");
      tokens.forEach(function (token) {
        node.append(el("span", token.text, token.classes));
      });
      return node;
    }
    function file(options) {
      options = options || {};
      translate =
        options.translate ||
        function (value) {
          return value;
        };
      var path = pathName(
          options.path || options.fullPath || options.displayPath,
        ),
        raw = source(options.content),
        language = languageFor(path),
        view = article(path, language, "file", raw, options);
      var lines = highlightedLines(normalized(raw), language[0]),
        first = options.excerpt ? positiveLine(options.lineNumberStart) : 1,
        range = rangeFor(options, first, lines.length);
      view.root.dataset.codePreviewScope = options.excerpt
        ? "excerpt"
        : "source";
      if (first == null) view.root.dataset.codePreviewLineNumbers = "unknown";
      if (options.sourceVersion)
        view.root.dataset.codePreviewSourceVersion = String(
          options.sourceVersion,
        );
      lines.forEach(function (tokens, index) {
        var row = el("div", null, "code-preview-line"),
          number = first == null ? null : first + index;
        if (number != null) row.dataset.line = String(number);
        if (range && number >= range.startLine && number <= range.endLine) {
          row.dataset.evidence = "true";
          if (number === range.startLine)
            row.dataset.codePreviewAnchor = "true";
        }
        row.append(gutter(number), code(tokens));
        view.lines.append(row);
      });
      context(view, options, range, first, lines.length);
      return view.root;
    }
    function locate(root) {
      if (window.SelfMePathDisplay) window.SelfMePathDisplay.refresh(root);
      if (!root || typeof root.querySelector !== "function") return false;
      var target = root.querySelector('[data-code-preview-anchor="true"]');
      if (!target || typeof target.getBoundingClientRect !== "function")
        return false;
      var scroll = root.querySelector(".code-preview-scroll"),
        outer =
          typeof root.closest === "function"
            ? root.closest(".preview-scroll")
            : null;
      var bounded = outer && outer.dataset && outer.dataset.layout === "code";
      if (
        !scroll ||
        (!bounded && scroll.scrollHeight <= scroll.clientHeight + 1)
      )
        scroll = outer;
      if (
        !scroll ||
        !scroll.clientHeight ||
        typeof scroll.getBoundingClientRect !== "function"
      )
        return false;
      scroll.scrollLeft = 0;
      scroll.scrollTop +=
        target.getBoundingClientRect().top -
        scroll.getBoundingClientRect().top -
        Math.min(100, scroll.clientHeight * 0.26);
      return true;
    }
    function parseDiff(value) {
      var records = [],
        hunks = [],
        current = null,
        oldLine = 0,
        newLine = 0,
        oldLeft = 0,
        newLeft = 0;
      var lines = value.split("\n");
      if (lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
      lines.forEach(function (line) {
        var hunk = line.match(
            /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/,
          ),
          record;
        if (hunk) {
          oldLine = Number(hunk[1]);
          newLine = Number(hunk[3]);
          oldLeft = hunk[2] == null ? 1 : Number(hunk[2]);
          newLeft = hunk[4] == null ? 1 : Number(hunk[4]);
          current = { old: [], next: [], records: [] };
          hunks.push(current);
          record = { kind: "hunk", text: line };
        } else if (current && line === "\\ No newline at end of file")
          record = { kind: "meta", text: line };
        else if (current && line[0] === " " && oldLeft > 0 && newLeft > 0) {
          record = {
            kind: "context",
            text: line.slice(1),
            oldLine: oldLine++,
            newLine: newLine++,
            oldIndex: current.old.length,
            newIndex: current.next.length,
          };
          oldLeft--;
          newLeft--;
          current.old.push(record.text);
          current.next.push(record.text);
          current.records.push(record);
        } else if (current && line[0] === "-" && oldLeft > 0) {
          record = {
            kind: "deletion",
            text: line.slice(1),
            oldLine: oldLine++,
            oldIndex: current.old.length,
          };
          oldLeft--;
          current.old.push(record.text);
          current.records.push(record);
        } else if (current && line[0] === "+" && newLeft > 0) {
          record = {
            kind: "addition",
            text: line.slice(1),
            newLine: newLine++,
            newIndex: current.next.length,
          };
          newLeft--;
          current.next.push(record.text);
          current.records.push(record);
        } else {
          current = null;
          record = { kind: "meta", text: line };
        }
        records.push(record);
      });
      return { records: records, hunks: hunks };
    }
    function diff(options) {
      options = options || {};
      translate =
        options.translate ||
        function (value) {
          return value;
        };
      var path = pathName(options.path),
        raw = source(options.diff),
        value = normalized(raw),
        language = languageFor(path),
        view = article(path, language, "diff", raw, options),
        parsed = parseDiff(value);
      var enabled =
        value.length <= MAX_HIGHLIGHT_LENGTH &&
        parsed.records.length <= MAX_HIGHLIGHT_LINES;
      parsed.hunks.forEach(function (hunk) {
        var before = highlightedLines(
            hunk.old.join("\n"),
            language[0],
            enabled,
          ),
          after = highlightedLines(hunk.next.join("\n"), language[0], enabled);
        hunk.records.forEach(function (record) {
          record.tokens =
            record.kind === "deletion"
              ? before[record.oldIndex]
              : after[record.newIndex];
        });
      });
      parsed.records.forEach(function (record) {
        var row = el("div", null, "code-preview-line");
        row.dataset.kind = record.kind;
        if (record.oldLine != null)
          row.dataset.oldLine = String(record.oldLine);
        if (record.newLine != null)
          row.dataset.newLine = String(record.newLine);
        var sign = gutter(
          record.kind === "addition"
            ? "+"
            : record.kind === "deletion"
              ? "-"
              : "",
          "code-preview-sign",
          record.kind === "addition"
            ? tr("新增")
            : record.kind === "deletion"
              ? tr("删除")
              : null,
        );
        row.append(
          gutter(record.oldLine, "code-preview-old-number"),
          gutter(record.newLine, "code-preview-new-number"),
          sign,
          code(record.tokens || [{ text: record.text, classes: "" }]),
        );
        view.lines.append(row);
      });
      return view.root;
    }
    function notify(message, type) {
      if (window.SelfMeUI && typeof window.SelfMeUI.toast === "function")
        window.SelfMeUI.toast(message, type);
    }
    // Delegation survives Workbench.preview's default cloneNode rendering.
    if (typeof document.addEventListener === "function")
      document.addEventListener("click", function (event) {
        var jump =
          event.target && typeof event.target.closest === "function"
            ? event.target.closest("[data-code-preview-locate]")
            : null;
        if (jump) {
          locate(jump.closest(".code-preview"));
          return;
        }
        var button =
          event.target && typeof event.target.closest === "function"
            ? event.target.closest("[data-code-preview-copy]")
            : null;
        if (!button) return;
        var clipboard = typeof navigator !== "undefined" && navigator.clipboard,
          pathValue = button.dataset.codePreviewCopyKind === "path";
        var unavailable = pathValue
          ? tr("当前无法复制路径，可以悬停查看完整位置。")
          : tr("当前无法复制，请选中代码后复制。");
        var failed = pathValue
          ? tr("复制路径失败，可以悬停查看完整位置。")
          : tr("复制失败，请选中代码后复制。");
        if (!clipboard || typeof clipboard.writeText !== "function") {
          notify(unavailable, "warning");
          return;
        }
        try {
          Promise.resolve(
            clipboard.writeText(button.dataset.codePreviewCopy),
          ).then(
            function () {
              notify(pathValue ? tr("已复制路径。") : tr("已复制。"));
            },
            function () {
              notify(failed, "warning");
            },
          );
        } catch (_error) {
          notify(failed, "warning");
        }
      });
    window.SelfMeCodePreview = Object.freeze({
      file: file,
      diff: diff,
      locate: locate,
    });
  })();
}
