/* Shared product renderer. */
if (typeof window !== "undefined" && typeof document !== "undefined") {
  /* Project capabilities: cached reading, explicit evidence, scoped conversation actions. */
  (function () {
    "use strict";
    var locale = "zh-CN";
    var translate = function (value) {
      return value;
    };
    function tr(value) {
      return translate(value);
    }
    function text(value) {
      return typeof value === "string" ? value.trim() : "";
    }
    function records(value) {
      return Array.isArray(value)
        ? value.filter(function (entry) {
            return entry && typeof entry === "object";
          })
        : [];
    }
    function strings(value) {
      return Array.isArray(value)
        ? value.filter(function (entry) {
            return text(entry);
          })
        : [];
    }
    function el(tag, value, cls) {
      var node = document.createElement(tag);
      if (value) node.textContent = value;
      if (cls) node.className = cls;
      return node;
    }
    function icon(name) {
      return window.SelfMeUI.icon(name);
    }
    function invoke(handlers, key, args) {
      if (typeof handlers[key] === "function")
        return handlers[key].apply(null, args || []);
    }
    function button(label, symbol, action, cls) {
      var node = el("button", null, cls || "product-outline-link");
      node.type = "button";
      if (symbol) node.append(icon(symbol));
      node.append(el("span", label));
      node.addEventListener("click", function () {
        if (!node.disabled) action();
      });
      return node;
    }
    function remembered(state, key) {
      return state.openIds && typeof state.openIds.has === "function"
        ? state.openIds.has(key)
        : Array.isArray(state.openIds) && state.openIds.indexOf(key) >= 0;
    }
    function remember(state, key, open) {
      if (
        state.openIds &&
        typeof state.openIds.add === "function" &&
        typeof state.openIds.delete === "function"
      ) {
        if (open) state.openIds.add(key);
        else state.openIds.delete(key);
        return;
      }
      if (!Array.isArray(state.openIds)) state.openIds = [];
      var position = state.openIds.indexOf(key);
      if (open && position < 0) state.openIds.push(key);
      if (!open && position >= 0) state.openIds.splice(position, 1);
    }
    function details(state, key, cls) {
      var node = el("details", null, cls);
      node.dataset.outlineDisclosure = key;
      node.open = remembered(state, key);
      node.addEventListener("toggle", function () {
        remember(state, key, node.open);
        if (!node.open && state.selectedId === key) {
          state.selectedId = "";
          node.dataset.selected = "false";
        }
      });
      return node;
    }
    function disclosure(state, key, label, cls) {
      var node = details(state, key, cls || "product-outline-disclosure"),
        summary = el("summary");
      summary.append(icon("chevron-right"), el("span", label));
      node.append(summary);
      return node;
    }
    function version(value) {
      return typeof value === "number" ? String(value) : text(value);
    }
    function versionLabel(value) {
      var full = version(value);
      return /^sha256:[a-f0-9]{64}$/i.test(full)
        ? full.slice(0, 15)
        : full.length > 40
          ? full.slice(0, 24) + "…" + full.slice(-8)
          : full;
    }
    function versionElement(prefix, value) {
      var node = el("span", prefix + versionLabel(value));
      node.title = version(value);
      return node;
    }
    function stale(view) {
      return (
        view.status === "stale" ||
        !!(
          version(view.sourceVersion) &&
          version(view.currentVersion) &&
          version(view.sourceVersion) !== version(view.currentVersion)
        )
      );
    }
    function review(feature, historical) {
      var model = window.SelfMeProductOutline,
        kind =
          model && typeof model.reviewStatus === "function"
            ? model.reviewStatus(feature, historical)
            : "pending";
      if (
        !historical &&
        records(feature.findings).some(function (finding) {
          return (
            finding.kind === "issue" &&
            finding.state !== "resolved" &&
            !finding.historical
          );
        })
      )
        kind = "issues";
      return (
        {
          pending: {
            label: tr("待核对"),
            symbol: "clock",
            kind: "pending",
            title: tr("尚有未完成的实际核对；实现依据不能代替核对结果。"),
          },
          passed: {
            label: tr("核对通过"),
            symbol: "check-circle",
            kind: "passed",
            title: tr(
              "当前版本已有检查记录，所列范围均通过核对；范围与依据可展开查看。",
            ),
          },
          issues: {
            label: tr("发现问题"),
            symbol: "alert-circle",
            kind: "issues",
            title: tr("实际核对发现尚未解决的问题，可展开查看预期和实际结果。"),
          },
          stale: {
            label: tr("需要复查"),
            symbol: "refresh",
            kind: "stale",
            title: tr(
              "原有核对对应旧版本或已变化的实现，需要重新确认当前行为。",
            ),
          },
        }[kind] || {
          label: tr("待核对"),
          symbol: "clock",
          kind: "pending",
          title: tr("尚无足够的实际核对结果。"),
        }
      );
    }
    function timestamp(value) {
      var date =
        typeof value === "number" || typeof value === "string"
          ? new Date(value)
          : null;
      return date && Number.isFinite(date.getTime())
        ? date.toLocaleString(locale, {
            month: "2-digit",
            day: "2-digit",
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
          })
        : text(value);
    }
    function textList(host, title, values, cls) {
      values = strings(values);
      if (!values.length) return;
      var section = el(
          "section",
          null,
          cls || "product-outline-detail-section",
        ),
        heading = el("h4", title),
        list = el("ul");
      values.forEach(function (value) {
        list.append(el("li", value));
      });
      section.append(heading, list);
      host.append(section);
    }
    function historicalCheck(check, view, fallback) {
      return text(check.sourceVersion) && text(view.currentVersion)
        ? check.sourceVersion !== view.currentVersion
        : fallback;
    }
    function evidence(host, feature, view, handlers, state, historical, paths) {
      var evidenceItems = records(feature.evidence),
        checks = records(feature.checks);
      if (!evidenceItems.length && !checks.length) return;
      var record = disclosure(
          state,
          "evidence:" + feature.id,
          tr("依据与核对记录") +
            (checks.length ? " · " + checks.length + tr(" 项核对") : ""),
        ),
        body = el("div", null, "product-outline-evidence");
      var oldChecks = checks.filter(function (check) {
        return historicalCheck(check, view, historical);
      });
      if (oldChecks.length)
        body.append(
          el(
            "p",
            (oldChecks.length === checks.length
              ? tr("以下核对记录对应旧版本")
              : tr("部分核对记录对应旧版本")) +
              tr("，不代表当前版本的核对结果。"),
            "product-outline-record-note",
          ),
        );
      checks.forEach(function (check) {
        var row = el("div", null, "product-outline-check"),
          status = text(check.status) || "unverified",
          old = historicalCheck(check, view, historical);
        var stateLabel =
          (old
            ? {
                passed: tr("旧版通过"),
                failed: tr("旧版发现问题"),
                unverified: tr("旧版未核对"),
                unavailable: tr("旧版未完成"),
                stale: tr("旧版记录待复查"),
              }
            : {
                passed: tr("核对通过"),
                failed: tr("发现问题"),
                unverified: tr("待核对"),
                unavailable: tr("未完成核对"),
                stale: tr("需要复查"),
              })[status] || tr("待核对");
        row.dataset.status = old ? "historical" : status;
        row.dataset.result = status;
        row.append(
          icon(
            status === "passed"
              ? "check-circle"
              : status === "failed"
                ? "alert-circle"
                : "clock",
          ),
        );
        var copy = el("div", null, "product-outline-check-copy");
        copy.append(el("strong", text(check.label) || tr("功能核对")));
        if (text(check.expected)) {
          var expected = el("p");
          expected.append(el("span", tr("预期")), el("span", check.expected));
          copy.append(expected);
        }
        if (text(check.observed)) {
          var observed = el("p");
          observed.append(el("span", tr("结果")), el("span", check.observed));
          copy.append(observed);
        }
        if (check.source && typeof handlers.source === "function")
          copy.append(
            button(tr("查看检查记录"), "link", function () {
              invoke(handlers, "source", [check.source]);
            }),
          );
        row.append(copy, el("span", stateLabel, "product-outline-check-state"));
        body.append(row);
      });
      if (evidenceItems.length) {
        var sources = el("div", null, "product-outline-sources");
        evidenceItems.forEach(function (item) {
          var label = text(item.label) || text(item.path);
          var source = button(
            (view.automatic ? tr("查看源码") : label) || tr("查看实现依据"),
            "file",
            function () {
              invoke(handlers, "openCode", [item, feature]);
            },
            "product-outline-source",
          );
          if (view.automatic && label) source.title = label;
          source.disabled = typeof handlers.openCode !== "function";
          if (text(item.path) && text(item.path) !== text(item.label)) {
            source.append(
              paths.create({
                path: text(item.path),
                directoryClass: "product-outline-source-directory",
                filenameClass: "product-outline-source-filename",
              }),
            );
          }
          source.append(icon("chevron-right"));
          sources.append(source);
        });
        body.append(sources);
      }
      record.append(body);
      host.append(record);
    }
    function references(host, feature, handlers, historical) {
      var sources = records(feature.references);
      if (!sources.length) return;
      var links = el("div", null, "product-outline-references");
      sources.forEach(function (reference) {
        var appearance =
          reference.kind === "conversation"
            ? ["回到对话", "message"]
            : {
                result: ["查看结果", "file"],
                document: ["查看原文", "file"],
                source: ["查看出处", "link"],
                design: ["打开设计稿", "image"],
                prototype: ["查看原型", "app-window"],
              }[reference.purpose];
        if (!appearance) return;
        var label =
          historical && reference.kind === "resource"
            ? "打开当前文件"
            : appearance[0];
        var link = button(tr(label), appearance[1], function () {
          invoke(handlers, "reference", [reference]);
        });
        link.disabled = typeof handlers.reference !== "function";
        if (reference.kind === "resource") link.title = reference.path;
        links.append(link);
      });
      if (links.children.length) host.append(links);
    }
    function recap(root, features, handlers, historical) {
      var list = el("div", null, "product-outline-recap");
      features.forEach(function (feature) {
        var row = el("article", null, "product-outline-recap-entry");
        row.dataset.featureOutlineId = feature.id;
        row.append(el("h3", feature.title), el("p", feature.summary));
        references(row, feature, handlers, historical);
        list.append(row);
      });
      root.append(list);
    }
    function findings(host, values, view, handlers, state, key, label) {
      values = records(values);
      if (!values.length) return;
      var section = disclosure(
          state,
          "findings:" + key,
          label + " · " + values.length,
          "product-outline-disclosure product-outline-findings",
        ),
        list = el("div", null, "product-outline-finding-list");
      values.forEach(function (finding) {
        var row = el("div", null, "product-outline-finding"),
          heading = el("div", null, "product-outline-finding-heading"),
          resolved = finding.state === "resolved",
          suggestion = finding.kind === "suggestion";
        row.dataset.outlineFindingId = finding.id;
        var status = suggestion
          ? tr("改进建议")
          : finding.historical
            ? tr("待复查")
            : resolved
              ? tr("复验通过")
              : finding.verification && finding.verification.status === "failed"
                ? tr("复验未通过")
                : finding.state === "deferred"
                  ? tr("待处理")
                  : tr("已复现");
        heading.append(
          icon(
            suggestion
              ? "sparkles"
              : resolved && !finding.historical
                ? "check-circle"
                : "alert-circle",
          ),
          el("strong", text(finding.title)),
          el("span", status, "product-outline-finding-state"),
        );
        row.append(heading);
        row.append(
          el(
            "p",
            text(
              resolved && finding.verification
                ? finding.verification.summary
                : finding.impact,
            ),
          ),
        );
        if (finding.historical && !suggestion)
          row.append(
            el("small", tr("原有依据对应此前版本，继续处理时需核对当前情况。")),
          );
        var actions = el("div", null, "product-outline-finding-actions");
        if (typeof handlers.finding === "function") {
          actions.append(
            button(
              resolved ? tr("查看复验") : tr("查看发现"),
              "link",
              function () {
                invoke(handlers, "finding", [finding.id, "source"]);
              },
            ),
          );
          if (suggestion && !view.readOnly)
            actions.append(
              button(tr("讨论建议"), "message", function () {
                invoke(handlers, "finding", [finding.id, "discuss"]);
              }),
            );
        }
        if (actions.children.length) row.append(actions);
        list.append(row);
      });
      section.append(list);
      host.append(section);
    }
    function secondsLabel(seconds) {
      seconds = Math.max(0, Math.floor(seconds));
      if (seconds < 60) return seconds + tr(" 秒");
      if (seconds < 3600)
        return (
          Math.floor(seconds / 60) + tr(" 分 ") + (seconds % 60) + tr(" 秒")
        );
      return (
        Math.floor(seconds / 3600) +
        tr(" 小时 ") +
        Math.floor((seconds % 3600) / 60) +
        tr(" 分")
      );
    }
    function updateTime(node, now) {
      var timestamp = Number(node.dataset.timestamp);
      if (!Number.isFinite(timestamp)) return;
      var age = Math.max(0, Math.floor((now - timestamp) / 1000));
      node.textContent =
        node.dataset.outlineTime === "elapsed"
          ? tr("已用 ") + secondsLabel(age)
          : tr("最近进展：") +
            (age < 3 ? tr("刚刚") : secondsLabel(age) + tr("前"));
    }
    function progressTime(kind, value) {
      var timestamp = typeof value === "number" ? value : Date.parse(value);
      if (!Number.isFinite(timestamp)) return null;
      var node = el("time");
      node.dataset.outlineTime = kind;
      node.dataset.timestamp = String(timestamp);
      node.setAttribute("datetime", new Date(timestamp).toISOString());
      updateTime(node, Date.now());
      return node;
    }
    function updateProgress(root, now) {
      if (!root || typeof root.querySelectorAll !== "function") return;
      Array.from(root.querySelectorAll("[data-outline-time]")).forEach(
        function (node) {
          updateTime(node, typeof now === "number" ? now : Date.now());
        },
      );
    }
    function activityTitle(job) {
      return job.phase === "starting"
        ? tr("正在准备功能整理")
        : job.phase === "reading"
          ? tr("正在读取项目内容")
          : tr("正在整理项目功能");
    }
    function activityMessage(job, hasSnapshot) {
      return (
        text(job.activity) ||
        (job.phase === "starting"
          ? tr("正在检查项目目录与当前版本。")
          : job.phase === "reading"
            ? tr("正在读取源码与已有功能资料。")
            : hasSnapshot
              ? tr("可以继续阅读上次的大纲，完成后更新。")
              : tr("正在归纳已有功能、使用方式与实现依据。"))
      );
    }
    function progressLine(job) {
      var progress = el("span", null, "product-outline-progress");
      if (Number.isSafeInteger(job.filesRead) && job.filesRead > 0) {
        var files = el("span", tr("已读取 ") + job.filesRead + tr(" 个文件"));
        files.dataset.outlineFilesRead = String(job.filesRead);
        progress.append(files);
      }
      var elapsed = progressTime("elapsed", job.startedAt),
        activity = progressTime("activity", job.lastActivityAt);
      if (elapsed) progress.append(elapsed);
      if (activity) progress.append(activity);
      return progress.children.length ? progress : null;
    }
    /* Progress never replaces the feature tree, search field or focused action. */
    function updateActivity(root, job, canRefresh) {
      if (!root || typeof root.querySelectorAll !== "function") return;
      if (job)
        Array.from(root.querySelectorAll(".product-outline-banner")).forEach(
          function (banner) {
            if (banner.dataset.status !== "updating") return;
            banner.dataset.outlinePhase = text(job.phase) || "organizing";
            var title = banner.querySelectorAll(
                "[data-outline-phase-title]",
              )[0],
              message = banner.querySelectorAll("[data-outline-activity]")[0];
            if (title) title.textContent = activityTitle(job);
            if (message)
              message.textContent = activityMessage(
                job,
                banner.dataset.outlineHasSnapshot === "true",
              );
            var previous = banner.querySelectorAll(
                ".product-outline-progress",
              )[0],
              next = progressLine(job),
              copy = message && message.parentElement;
            if (previous) {
              if (next) previous.replaceWith(next);
              else previous.remove();
            } else if (next && copy) copy.append(next);
          },
        );
      Array.from(root.querySelectorAll("[data-outline-refresh]")).forEach(
        function (control) {
          control.disabled =
            canRefresh === false || control.dataset.outlineRefresh !== "true";
        },
      );
    }
    function statusBanner(view, handlers, hasSnapshot) {
      if (!["stale", "updating", "failed"].includes(view.status)) return null;
      if (view.automatic) {
        if (!hasSnapshot) return null;
        var notice = el("div", null, "product-outline-saved-note");
        notice.setAttribute("role", "status");
        var time = timestamp(view.checkedAt);
        notice.append(
          icon(view.status === "updating" ? "refresh" : "clock"),
          el("span", tr("基于上次整理") + (time ? " · " + time : "")),
        );
        if (view.status === "updating")
          notice.append(el("span", tr("内容正在更新")));
        return notice;
      }
      var banner = el("div", null, "product-outline-banner");
      banner.dataset.status = view.status;
      banner.setAttribute("role", "status");
      var copy = el("div");
      if (view.status === "updating") {
        var job = view.job || {},
          title = el("strong", activityTitle(job)),
          message = el("span", activityMessage(job, hasSnapshot));
        banner.dataset.outlinePhase = text(job.phase) || "organizing";
        banner.dataset.outlineHasSnapshot = String(hasSnapshot);
        banner.append(el("span", null, "ui-spinner"));
        title.dataset.outlinePhaseTitle = "";
        message.dataset.outlineActivity = "";
        copy.append(title, message);
        var progress = progressLine(job);
        if (progress) copy.append(progress);
      } else if (view.status === "failed") {
        banner.append(icon("alert-circle"));
        copy.append(
          el("strong", tr("本次整理未完成")),
          el(
            "span",
            text(view.error) ||
              (hasSnapshot
                ? tr("上次的大纲已保留，可以稍后重试。")
                : tr("请稍后重试。")),
          ),
        );
      } else {
        banner.append(icon("refresh"));
        copy.append(
          el("strong", tr("项目已有变化")),
          el("span", tr("当前展示上次整理的版本，更新后再检查或修改。")),
        );
      }
      banner.append(copy);
      if (
        view.status === "updating" &&
        !view.readOnly &&
        typeof handlers.cancel === "function"
      ) {
        var cancel = button(tr("停止整理"), "square", function () {
          invoke(handlers, "cancel");
        });
        cancel.dataset.outlineCancel = "";
        banner.append(cancel);
      }
      if (view.status !== "updating" && !view.readOnly && hasSnapshot) {
        var refresh = button(
          view.status === "failed" ? tr("重试整理") : tr("更新大纲"),
          "refresh",
          function () {
            invoke(handlers, "refresh");
          },
        );
        refresh.dataset.outlineRefresh = String(
          typeof handlers.refresh === "function",
        );
        refresh.disabled =
          view.canRefresh === false || typeof handlers.refresh !== "function";
        banner.append(refresh);
      }
      return banner;
    }
    function render(view, handlers, uiState) {
      locale = view.locale || "zh-CN";
      translate =
        view.translate ||
        function (value) {
          return value;
        };
      view = view || {};
      handlers = handlers || {};
      uiState = uiState || {};
      var root = el("section", null, "product-outline"),
        groups = records(view.groups),
        features = [],
        rows = Object.create(null),
        historical = stale(view),
        status = view.status || "empty";
      root.dataset.outlineStatus = status;
      groups.forEach(function (group) {
        features = features.concat(records(group.features));
      });
      var paths = window.SelfMePathDisplay.context({
        roots: view.projectRoots,
        peers: features.reduce(function (all, feature) {
          return all.concat(
            records(feature.evidence).map(function (item) {
              return text(item.path);
            }),
          );
        }, []),
      });
      var banner = statusBanner(view, handlers, features.length > 0);
      if (banner) root.append(banner);
      if (!features.length) {
        if (view.automatic) {
          if (text(view.error)) {
            var failure = el("p", view.error, "product-outline-record-note");
            failure.setAttribute("role", "alert");
            root.append(failure);
          }
          return root;
        }
        var empty = el("div", null, "product-outline-empty");
        empty.append(
          icon("list"),
          el(
            "h3",
            status === "updating"
              ? tr("正在梳理项目功能")
              : tr("尚未整理项目功能"),
          ),
          el("p", tr("从项目现有内容中梳理功能、使用方式与实现依据。")),
        );
        if (!view.readOnly && status !== "updating") {
          var generate = button(
            status === "failed" ? tr("重新整理") : tr("整理项目功能"),
            "list",
            function () {
              invoke(handlers, "refresh");
            },
            "ui-button ui-button--small",
          );
          generate.dataset.outlineRefresh = String(
            typeof handlers.refresh === "function",
          );
          generate.disabled =
            view.canRefresh === false || typeof handlers.refresh !== "function";
          empty.append(generate);
        }
        if (view.readOnly) empty.append(el("small", tr("归档项目仅供查阅。")));
        findings(
          root,
          view.findings,
          view,
          handlers,
          uiState,
          "$project",
          tr("项目发现与建议"),
        );
        root.append(empty);
        return root;
      }
      var toolbar = el("div", null, "product-outline-toolbar"),
        description = el("div", null, "product-outline-intro");
      if (text(view.summary)) description.append(el("p", view.summary));
      if (view.automatic && view.kind === "recap") {
        if (description.children.length) {
          toolbar.append(description);
          root.append(toolbar);
        }
        recap(root, features, handlers, historical || status !== "ready");
        return root;
      }
      var meta = el("div", null, "product-outline-meta");
      if (!view.automatic)
        meta.append(
          el(
            "span",
            features.length +
              tr(" 项功能 · ") +
              groups.filter(function (group) {
                return records(group.features).length;
              }).length +
              tr(" 个领域"),
          ),
        );
      if (!view.automatic && version(view.sourceVersion))
        meta.append(versionElement(tr("依据 "), view.sourceVersion));
      if (!view.automatic && historical && version(view.currentVersion))
        meta.append(versionElement(tr("当前 "), view.currentVersion));
      if (!view.automatic && timestamp(view.checkedAt)) {
        var time = el("time", tr("整理于 ") + timestamp(view.checkedAt));
        if (typeof view.checkedAt === "string")
          time.setAttribute("datetime", view.checkedAt);
        meta.append(time);
      }
      if (meta.children.length) description.append(meta);
      toolbar.append(description);
      var tools = el("div", null, "product-outline-tools");
      if (
        view.preview &&
        text(view.preview.url) &&
        typeof handlers.preview === "function"
      )
        tools.append(
          button(tr("打开产物"), "app-window", function () {
            invoke(handlers, "preview", [view.preview]);
          }),
        );
      if (status === "ready" && !view.readOnly && !view.automatic) {
        var update = button(
          tr("更新大纲"),
          "refresh",
          function () {
            invoke(handlers, "refresh");
          },
          "product-outline-link product-outline-update",
        );
        update.dataset.outlineRefresh = String(
          typeof handlers.refresh === "function",
        );
        update.disabled =
          view.canRefresh === false || typeof handlers.refresh !== "function";
        tools.append(update);
      }
      if (tools.children.length) toolbar.append(tools);
      root.append(toolbar);
      findings(
        root,
        view.findings,
        view,
        handlers,
        uiState,
        "$project",
        tr("项目发现与建议"),
      );
      if (view.coverage && view.coverage.partial)
        root.append(
          el(
            "p",
            (Number.isFinite(view.coverage.files)
              ? tr("本次整理覆盖 ") + view.coverage.files + tr(" 个文件，")
              : "") + tr("部分文件未纳入本次整理。"),
            "product-outline-record-note product-outline-coverage",
          ),
        );
      var changes = records(view.changes);
      if (changes.length) {
        var changeDetails = disclosure(
            uiState,
            "$changes",
            tr("本次大纲变化 · ") + changes.length + tr(" 项"),
            "product-outline-disclosure product-outline-changes",
          ),
          changeList = el("ul");
        changes.forEach(function (change) {
          var row = el("li"),
            label =
              { added: tr("新增"), changed: tr("调整"), removed: tr("移除") }[
                change.kind
              ] || tr("调整");
          row.dataset.kind = change.kind || "changed";
          row.append(el("span", label, "product-outline-change-kind"));
          if (
            change.kind !== "removed" &&
            features.some(function (feature) {
              return feature.id === change.featureId;
            })
          )
            row.append(
              button(text(change.title), null, function () {
                locate(change.featureId);
              }),
            );
          else row.append(el("span", text(change.title)));
          changeList.append(row);
        });
        changeDetails.append(changeList);
        root.append(changeDetails);
      }
      var searchWrap = el("div", null, "product-outline-search"),
        search = el("input"),
        searchLabel = el("label", null, "product-outline-search-field"),
        count = el("span", "", "product-outline-search-count");
      search.type = "search";
      var showSearch =
        !view.automatic || features.length > 7 || !!uiState.query;
      search.placeholder = tr(view.automatic ? "查找大纲条目" : "查找功能");
      search.value = text(uiState.query);
      search.setAttribute(
        "aria-label",
        tr(view.automatic ? "查找大纲条目" : "查找项目功能"),
      );
      count.setAttribute("aria-live", "polite");
      searchLabel.append(icon("search"), search);
      searchWrap.append(searchLabel, count);
      if (showSearch) root.append(searchWrap);
      var index = el("div", null, "product-outline-index"),
        groupNodes = [],
        noMatches = el(
          "p",
          tr(
            view.automatic
              ? "没有找到匹配的条目。"
              : "没有找到相关功能，试试其他关键词。",
          ),
          "product-outline-no-results",
        );
      noMatches.hidden = true;
      function locate(id) {
        var row = rows[id];
        if (!row) return;
        uiState.selectedId = id;
        row.detail.open = true;
        remember(uiState, id, true);
        if (search.value) {
          search.value = "";
          uiState.query = "";
          filter();
        }
        Object.keys(rows).forEach(function (key) {
          rows[key].detail.dataset.selected = String(key === id);
        });
        if (typeof row.detail.scrollIntoView === "function")
          row.detail.scrollIntoView({ block: "nearest", behavior: "auto" });
        if (typeof row.summary.focus === "function")
          row.summary.focus({ preventScroll: true });
        invoke(handlers, "select", [id]);
      }
      groups.forEach(function (group) {
        var groupFeatures = records(group.features);
        if (!groupFeatures.length) return;
        var label = [
          "recent-work",
          "implementation-files",
          "design-materials",
        ].includes(group.id)
          ? tr(group.title)
          : text(group.title);
        var section = el("section", null, "product-outline-group"),
          heading = el("h3", label || tr("项目功能"));
        if (!view.automatic || groupFeatures.length > 1)
          heading.append(el("span", String(groupFeatures.length)));
        section.append(heading);
        var entries = [];
        groupFeatures.forEach(function (feature) {
          var entry = details(uiState, feature.id, "product-outline-feature"),
            summary = el("summary", null, "product-outline-feature-heading"),
            state = review(feature, historical),
            copy = el("span", null, "product-outline-feature-copy");
          entry.dataset.featureOutlineId = feature.id;
          entry.dataset.selected = String(uiState.selectedId === feature.id);
          if (uiState.selectedId === feature.id) {
            entry.open = true;
            remember(uiState, feature.id, true);
          }
          copy.append(
            el("strong", text(feature.title)),
            el("span", text(feature.summary)),
          );
          var badge = el("span", null, "product-outline-review");
          badge.dataset.reviewStatus = state.kind;
          badge.title = state.title;
          badge.append(icon(state.symbol), el("span", state.label));
          summary.append(copy);
          if (!feature.kind || records(feature.checks).length)
            summary.append(badge);
          summary.append(icon("chevron-right"));
          entry.append(summary);
          var body = el("div", null, "product-outline-feature-body"),
            content = el("div", null, "product-outline-detail-grid");
          textList(
            content,
            tr(
              feature.kind === "document"
                ? "章节要点"
                : feature.kind === "design"
                  ? "设计要点"
                  : "使用方式",
            ),
            feature.behavior,
          );
          textList(
            content,
            tr(feature.kind ? "需要留意" : "范围与限制"),
            feature.limits,
            "product-outline-detail-section product-outline-limits",
          );
          if (content.children.length) body.append(content);
          var related = strings(feature.relatedIds)
            .map(function (id) {
              return features.find(function (candidate) {
                return candidate.id === id;
              });
            })
            .filter(Boolean);
          if (related.length) {
            var relatedRow = el("div", null, "product-outline-related");
            relatedRow.append(
              el("span", tr(feature.kind ? "相关内容" : "相关功能")),
            );
            related.forEach(function (candidate) {
              relatedRow.append(
                button(candidate.title, null, function () {
                  locate(candidate.id);
                }),
              );
            });
            body.append(relatedRow);
          }
          findings(
            body,
            feature.findings,
            view,
            handlers,
            uiState,
            feature.id,
            tr("相关发现"),
          );
          evidence(body, feature, view, handlers, uiState, historical, paths);
          references(body, feature, handlers, historical || status !== "ready");
          if (!view.readOnly && feature.kind !== "result") {
            var actions = el("div", null, "product-outline-actions");
            var hasTarget =
              !view.automatic ||
              records(feature.evidence).length > 0 ||
              records(feature.references).some(function (reference) {
                return reference.kind === "resource";
              });
            [
              ["explain", tr("解释这项"), "message"],
              ["check", tr("检查这项"), "search"],
              ["modify", tr("讨论修改"), "edit"],
            ].forEach(function (option) {
              if (option[0] !== "explain" && !hasTarget) return;
              var action = button(option[1], option[2], function () {
                invoke(handlers, "discuss", [feature.id, option[0]]);
              });
              action.disabled =
                typeof handlers.discuss !== "function" ||
                (option[0] !== "explain" && (historical || status !== "ready"));
              if (action.disabled)
                action.title =
                  historical || status !== "ready"
                    ? tr("大纲内容更新后，可继续检查或讨论修改。")
                    : tr("当前无法继续此操作。");
              action.dataset.outlineAction = option[0];
              actions.append(action);
            });
            body.append(actions);
          }
          entry.append(body);
          section.append(entry);
          entries.push({
            node: entry,
            text: [feature.title, feature.summary]
              .map(text)
              .join(" ")
              .toLocaleLowerCase(),
          });
          rows[feature.id] = { detail: entry, summary: summary };
        });
        index.append(section);
        groupNodes.push({ node: section, entries: entries });
      });
      root.append(index, noMatches);
      function filter() {
        var query = search.value.trim().toLocaleLowerCase(),
          visible = 0;
        uiState.query = search.value;
        groupNodes.forEach(function (group) {
          var localCount = 0;
          group.entries.forEach(function (entry) {
            var show = !query || entry.text.indexOf(query) >= 0;
            entry.node.hidden = !show;
            if (show) localCount++;
          });
          group.node.hidden = !localCount;
          visible += localCount;
        });
        noMatches.hidden = !!visible;
        count.textContent = query ? visible + tr(" 项结果") : "";
      }
      search.addEventListener("input", filter);
      filter();
      if (view.readOnly)
        root.append(
          el("p", tr("归档项目仅供查阅。"), "product-outline-footnote"),
        );
      return root;
    }
    window.SelfMeProductOutlineView = Object.freeze({
      render: render,
      updateProgress: updateProgress,
      updateActivity: updateActivity,
    });
  })();
}
