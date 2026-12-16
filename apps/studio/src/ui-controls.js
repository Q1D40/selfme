/* Shared DOM controls and framework-independent interaction behaviour. */
(function () {
  "use strict";
  var popup = null;
  var popupOwner = null;
  var popupFocusReturn = null;
  var popupAnchorRect = null;
  var submenu = null,
    submenuOwner = null,
    submenuFocusReturn = null,
    submenuCloseTimer = null;
  var tooltipTarget = null;
  var tooltipPendingTarget = null;
  var tooltipElement = null;
  var tooltipSuppressed = null;
  var typeahead = "";
  var typeaheadTimer = null;
  var controlSerial = 0;
  var inputOrigin = "pointer",
    navigationOrigin = "pointer",
    navigationSequence = 0,
    focusSuppressed = new Set();

  function textFocusTarget(target) {
    if (!target) return false;
    var tag = String(target.tagName || "").toUpperCase(),
      editable = target.getAttribute && target.getAttribute("contenteditable");
    return (
      ["INPUT", "TEXTAREA", "SELECT"].includes(tag) ||
      target.isContentEditable ||
      (editable != null && editable !== "false")
    );
  }
  function clearFocusReturn(target) {
    if (target && target.dataset) delete target.dataset.focusReturn;
    focusSuppressed.delete(target);
  }
  function clearFocusReturns() {
    focusSuppressed.forEach(clearFocusReturn);
  }
  function focusRecord(value) {
    return (
      value &&
      Object.prototype.hasOwnProperty.call(value, "target") &&
      Object.prototype.hasOwnProperty.call(value, "origin")
    );
  }
  function captureFocus(target) {
    if (focusRecord(target)) return target;
    target = target || document.activeElement || null;
    return Object.freeze({
      target: target,
      id: (target && target.id) || "",
      origin:
        target && target.dataset && target.dataset.focusReturn === "pointer"
          ? "pointer"
          : inputOrigin,
      navigationSequence: navigationSequence,
    });
  }
  function restoreFocus(value, options) {
    options = options || {};
    if (options.ifCurrent && document.activeElement !== options.ifCurrent)
      return false;
    var record = focusRecord(value) ? value : null,
      target = options.target || (record ? record.target : value),
      id = record ? record.id : target && target.id;
    if ((!target || !target.isConnected) && id)
      target = document.getElementById(id);
    if (
      !target ||
      !target.isConnected ||
      target.disabled ||
      typeof target.focus !== "function" ||
      (target.getClientRects && !target.getClientRects().length)
    )
      return false;
    var origin = options.origin || (record ? record.origin : inputOrigin);
    if (
      !options.origin &&
      record &&
      navigationSequence > record.navigationSequence
    )
      origin = navigationOrigin;
    clearFocusReturn(target);
    if (origin === "pointer" && !textFocusTarget(target) && target.dataset) {
      target.dataset.focusReturn = "pointer";
      focusSuppressed.add(target);
      hideTooltip();
    }
    target.focus({ preventScroll: options.preventScroll !== false });
    return true;
  }
  // Escape dismisses a surface; it does not change how that surface was entered.
  // Navigation changes intent, while typing in an editor keeps its normal input focus.
  document.addEventListener(
    "pointerdown",
    function () {
      inputOrigin = navigationOrigin = "pointer";
      navigationSequence++;
      clearFocusReturns();
    },
    true,
  );
  document.addEventListener(
    "keydown",
    function (event) {
      if (
        event.isComposing ||
        event.keyCode === 229 ||
        typeof event.key !== "string" ||
        ["Shift", "Control", "Alt", "Meta"].includes(event.key)
      )
        return;
      inputOrigin = "keyboard";
      var searchArrow =
        event.target &&
        String(event.target.tagName).toUpperCase() === "INPUT" &&
        event.target.type === "search" &&
        ["ArrowUp", "ArrowDown"].includes(event.key);
      if (
        event.key === "Tab" ||
        searchArrow ||
        (!textFocusTarget(event.target) &&
          ([
            "ArrowUp",
            "ArrowDown",
            "ArrowLeft",
            "ArrowRight",
            "Home",
            "End",
            "PageUp",
            "PageDown",
            "Enter",
            " ",
          ].includes(event.key) ||
            (event.key.length === 1 &&
              !event.ctrlKey &&
              !event.metaKey &&
              !event.altKey)))
      ) {
        navigationOrigin = "keyboard";
        navigationSequence++;
        clearFocusReturns();
      }
    },
    true,
  );

  function icon(name, className) {
    var svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
    svg.setAttribute("class", "ui-icon" + (className ? " " + className : ""));
    svg.setAttribute("aria-hidden", "true");
    var use = document.createElementNS("http://www.w3.org/2000/svg", "use");
    use.setAttribute("href", "#i-" + name);
    svg.appendChild(use);
    return svg;
  }

  function emit(target, name, detail) {
    target.dispatchEvent(
      new CustomEvent(name, { bubbles: true, detail: detail }),
    );
  }

  // Scroll only the owning pane; scrolling ancestors can hide the adjacent detail.
  function revealIn(container, target) {
    if (
      !container ||
      !target ||
      !container.clientHeight ||
      !target.getClientRects().length
    )
      return false;
    var bounds = container.getBoundingClientRect(),
      rect = target.getBoundingClientRect();
    var top = bounds.top + (container.clientTop || 0),
      bottom = top + container.clientHeight;
    var distance =
      rect.top < top
        ? rect.top - top
        : rect.bottom > bottom
          ? Math.min(rect.top - top, rect.bottom - bottom)
          : 0;
    if (Math.abs(distance) < 1) return false;
    container.scrollTop += distance;
    return true;
  }

  // Keep composition owned by the original input, including a cancelled composition.
  function bindSearch(input, onQuery) {
    var composing = false,
      published = input.value;
    function publish(force) {
      if (!force && published === input.value) return;
      published = input.value;
      onQuery(published);
    }
    input.addEventListener("compositionstart", function () {
      composing = true;
    });
    input.addEventListener("compositionend", function () {
      composing = false;
      publish(true);
    });
    input.addEventListener("input", function (event) {
      if (!composing && !event.isComposing) publish(false);
    });
    return Object.freeze({
      composing: function () {
        return composing;
      },
      sync: function (value) {
        if (composing) return false;
        if (input.value !== value) input.value = value;
        published = value;
        return true;
      },
    });
  }

  // Form associations keep real inputs, including selections hidden by a search.
  // Simple choices use the same popup, keyboard and focus rules as settings.
  // The hidden input keeps FormData and unsaved-change detection authoritative.
  function choiceField(options) {
    var id = "ui-choice-" + ++controlSerial,
      root = document.createElement("div");
    root.className = "ui-field-stack ui-choice-field";
    var title = document.createElement("span");
    title.className = "ui-label";
    title.id = id + "-label";
    title.textContent = options.label;
    var entries = options.options || [],
      selected =
        options.value == null
          ? (entries[0] && String(entries[0].value)) || ""
          : String(options.value);
    var input = document.createElement("input");
    input.type = "hidden";
    input.name = options.name;
    input.value = selected;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "ui-select";
    button.id = id;
    button.dataset.popupTarget = id + "-options";
    button.dataset.value = selected;
    button.setAttribute("aria-haspopup", "listbox");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-labelledby", title.id + " " + id + "-value");
    var label = document.createElement("span");
    label.id = id + "-value";
    label.dataset.selectLabel = "";
    var current = entries.find(function (entry) {
      return String(entry.value) === selected;
    });
    label.textContent = current
      ? current.label
      : options.placeholder || "请选择";
    button.append(label, icon("chevron-down"));
    var list = document.createElement("div");
    list.id = button.dataset.popupTarget;
    list.className = "ui-popup ui-choice-popup";
    list.dataset.matchAnchor = "";
    list.hidden = true;
    list.setAttribute("role", "listbox");
    list.setAttribute("aria-labelledby", title.id);
    entries.forEach(function (entry) {
      var option = document.createElement("button");
      option.type = "button";
      option.className = "ui-popup-item";
      option.dataset.value = String(entry.value);
      option.disabled = !!entry.disabled;
      option.setAttribute("role", "option");
      option.setAttribute(
        "aria-selected",
        String(String(entry.value) === selected),
      );
      var text = document.createElement("span");
      text.dataset.optionLabel = "";
      text.textContent = entry.label;
      var copy = document.createElement("span");
      copy.className = "ui-choice-copy";
      copy.append(text);
      if (entry.description) {
        var hint = document.createElement("small");
        hint.textContent = entry.description;
        copy.append(hint);
      }
      option.append(copy, icon("check", "ui-check"));
      list.append(option);
    });
    button.disabled =
      !!options.disabled ||
      !entries.some(function (entry) {
        return !entry.disabled;
      });
    input.disabled = !!options.disabled;
    button.addEventListener("ui:select", function (event) {
      if (input.value === event.detail.value) return;
      input.value = event.detail.value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
    });
    root.append(title, input, button, list);
    return root;
  }

  function actionMenu(label, entries) {
    var root = document.createElement("div");
    root.className = "ui-action-menu";
    var id = "ui-actions-" + ++controlSerial;
    var button = document.createElement("button");
    button.type = "button";
    button.className = "ui-icon-button";
    button.setAttribute("aria-label", label);
    button.dataset.tooltip = label;
    button.dataset.popupTarget = id;
    button.dataset.popupAlign = "end";
    button.setAttribute("aria-haspopup", "menu");
    button.setAttribute("aria-expanded", "false");
    button.append(icon("ellipsis"));
    var list = document.createElement("div");
    list.id = id;
    list.className = "ui-popup ui-action-popup";
    list.hidden = true;
    list.setAttribute("role", "menu");
    list.setAttribute("aria-label", label);
    entries.forEach(function (entry) {
      entry.className =
        "ui-popup-item" +
        (entry.classList.contains("ui-button--danger")
          ? " ui-popup-item--danger"
          : "");
      entry.setAttribute("role", "menuitem");
      list.append(entry);
    });
    root.append(button, list);
    return root;
  }

  function focusFirst(root) {
    var first = Array.from(
      root.querySelectorAll(
        'input:not([type="hidden"]):not(:disabled), textarea:not(:disabled), select:not(:disabled), button:not(:disabled), summary',
      ),
    ).find(function (item) {
      return item.getClientRects().length;
    });
    if (first) first.focus({ preventScroll: true });
    return first || null;
  }

  function formError(target, messages) {
    target.textContent = Array.isArray(messages)
      ? messages.join(" ")
      : messages;
    target.hidden = false;
    target.setAttribute("role", "alert");
    target.tabIndex = -1;
    target.scrollIntoView({ block: "nearest" });
    target.focus({ preventScroll: true });
  }

  function checkField(options) {
    var root = document.createElement("fieldset");
    root.className = "ui-check-field";
    var title = document.createElement("legend");
    title.textContent = options.label;
    root.append(title);
    (options.options || []).forEach(function (option) {
      var row = document.createElement("label"),
        input = document.createElement("input");
      input.type = "checkbox";
      input.name = options.name;
      input.value = option.value;
      input.checked = (options.selected || []).includes(option.value);
      input.disabled = !!option.disabled;
      var copy = document.createElement("span");
      copy.textContent = option.label;
      row.append(input, copy);
      root.append(row);
    });
    return root;
  }

  function objectPicker(options) {
    var root = document.createElement("details");
    root.className = "ui-object-picker";
    root.dataset.fieldName = options.name;
    var summary = document.createElement("summary"),
      title = document.createElement("span"),
      value = document.createElement("span");
    title.textContent = options.label;
    title.className = "ui-object-picker-label";
    value.className = "ui-object-picker-value";
    summary.append(title, value, icon("chevron-down"));
    root.append(summary);
    var panel = document.createElement("div");
    panel.className = "ui-object-picker-panel";
    panel.setAttribute("role", "group");
    panel.setAttribute("aria-label", options.label);
    var searchBox = document.createElement("div");
    searchBox.className = "ui-search ui-object-picker-search";
    var search = document.createElement("input");
    search.type = "search";
    search.placeholder = "搜索…";
    search.setAttribute("aria-label", "搜索" + options.label);
    searchBox.append(icon("search"), search);
    panel.append(searchBox);
    var list = document.createElement("div");
    list.className = "ui-object-picker-list";
    var selected = options.selected || [],
      rows = [];
    (options.options || []).forEach(function (option) {
      var row = document.createElement("label");
      row.className = "ui-object-picker-option";
      var input = document.createElement("input");
      input.type = options.multiple === false ? "radio" : "checkbox";
      input.name = options.name;
      input.value = option.value;
      input.checked = selected.includes(option.value);
      input.disabled = !!option.disabled;
      var copy = document.createElement("span"),
        label = document.createElement("span");
      label.textContent = option.label;
      copy.append(label);
      if (option.description) {
        var hint = document.createElement("small");
        hint.textContent = option.description;
        copy.append(hint);
      }
      row.append(input, copy);
      list.append(row);
      rows.push({
        row: row,
        input: input,
        label: option.label,
        text: (
          option.label +
          " " +
          (option.description || "")
        ).toLocaleLowerCase(),
      });
    });
    var empty = document.createElement("p");
    empty.className = "ui-object-picker-empty";
    empty.textContent = rows.length ? "没有匹配的选项" : "暂无可选内容";
    empty.hidden = rows.length > 0;
    list.append(empty);
    panel.append(list);
    var foot = document.createElement("div");
    foot.className = "ui-object-picker-footer";
    var count = document.createElement("span");
    count.setAttribute("aria-live", "polite");
    foot.append(count);
    if (options.multiple !== false && options.selectAll) {
      var all = document.createElement("button");
      all.type = "button";
      all.className = "ui-button ui-button--ghost ui-button--small";
      all.addEventListener("click", function () {
        rows.forEach(function (r) {
          if (!r.row.hidden && !r.input.disabled) r.input.checked = true;
        });
        sync();
        root.dispatchEvent(new Event("change", { bubbles: true }));
      });
      foot.append(all);
    }
    if (options.multiple !== false) {
      var clear = document.createElement("button");
      clear.type = "button";
      clear.className = "ui-button ui-button--ghost ui-button--small";
      clear.textContent = "清空选择";
      clear.addEventListener("click", function () {
        rows.forEach(function (r) {
          r.input.checked = false;
        });
        sync();
        root.dispatchEvent(new Event("change", { bubbles: true }));
      });
      foot.append(clear);
    }
    function sync() {
      var checked = rows.filter(function (r) {
          return r.input.checked;
        }),
        labels = checked.map(function (r) {
          return r.label;
        });
      value.textContent =
        checked.length > 2
          ? "已选 " + checked.length + " 项 · " + labels.slice(0, 2).join("、")
          : checked.length
            ? labels.join("、")
            : options.placeholder || "未选择";
      value.dataset.empty = String(!checked.length);
      value.title = labels.join("、") || value.textContent;
      count.textContent =
        options.multiple === false
          ? checked.length
            ? "已选择"
            : "请选择一项"
          : checked.length
            ? "已选择 " + checked.length + " 项"
            : "尚未选择";
      if (clear) clear.disabled = !checked.length;
      if (all) {
        all.textContent = search.value.trim() ? "选择匹配项" : "选择全部";
        all.disabled = !rows.some(function (r) {
          return !r.row.hidden && !r.input.disabled && !r.input.checked;
        });
      }
      summary.setAttribute(
        "aria-label",
        options.label +
          "，" +
          (checked.length > 2
            ? "已选择 " + checked.length + " 项"
            : value.textContent),
      );
    }
    bindSearch(search, function (query) {
      var words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean),
        visible = 0;
      rows.forEach(function (r) {
        r.row.hidden = !words.every(function (word) {
          return r.text.includes(word);
        });
        if (!r.row.hidden) visible++;
      });
      empty.hidden = visible > 0;
      if (all) sync();
    });
    search.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.isComposing) event.preventDefault();
    });
    var singleArrow = false,
      pickerFocusReturn = null;
    function closeSingle() {
      root.open = false;
      restoreFocus(pickerFocusReturn || summary);
    }
    panel.addEventListener("change", sync);
    panel.addEventListener("click", function (event) {
      if (
        options.multiple === false &&
        event.target.matches('input[type="radio"]') &&
        !singleArrow
      )
        closeSingle();
    });
    panel.addEventListener("keydown", function (event) {
      if (
        options.multiple !== false ||
        !event.target.matches('input[type="radio"]')
      )
        return;
      if (
        ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(event.key)
      ) {
        singleArrow = true;
        window.setTimeout(function () {
          singleArrow = false;
        }, 0);
      } else if (event.key === "Enter") {
        event.preventDefault();
        closeSingle();
      }
    });
    root.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && root.open) {
        event.preventDefault();
        event.stopPropagation();
        closeSingle();
      }
    });
    root.addEventListener("toggle", function () {
      if (!root.open || !root.getClientRects().length) return;
      pickerFocusReturn = captureFocus(summary);
      var form = root.closest("form");
      if (form)
        form
          .querySelectorAll(".ui-object-picker[open]")
          .forEach(function (other) {
            if (other !== root) other.open = false;
          });
      restoreFocus(pickerFocusReturn, { target: search });
      var pane = root.closest(
        "[data-picker-scroll], .development-form, .work-dialog-body, .version-form",
      );
      if (pane) revealIn(pane, root);
    });
    panel.append(foot);
    root.append(panel);
    sync();
    return root;
  }

  function popupItems(surface) {
    surface =
      surface ||
      (submenu && submenu.contains(document.activeElement) ? submenu : popup);
    if (!surface) return [];
    return Array.from(
      surface.querySelectorAll(
        '[role="menuitem"], [role="menuitemradio"], [role="option"]',
      ),
    ).filter(function (item) {
      return (
        !item.disabled &&
        item.getAttribute("aria-disabled") !== "true" &&
        !item.hidden
      );
    });
  }

  function normalizeTime(value) {
    var match =
      value.trim().match(/^(\d{1,2}):(\d{1,2})$/) ||
      value.trim().match(/^(\d{1,2})(\d{2})$/);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return "";
    return match[1].padStart(2, "0") + ":" + match[2].padStart(2, "0");
  }

  function syncTimePopup(target) {
    var input = document.getElementById(target.dataset.timeFor);
    var value = (
      normalizeTime(input.value) ||
      input.dataset.lastTime ||
      "09:00"
    ).split(":");
    target.querySelectorAll("[data-time-part]").forEach(function (item) {
      item.setAttribute(
        "aria-selected",
        String(
          item.dataset.value ===
            value[item.dataset.timePart === "hours" ? 0 : 1],
        ),
      );
    });
    target.querySelectorAll('[role="listbox"]').forEach(function (list) {
      var selected = list.querySelector('[aria-selected="true"]');
      if (selected)
        list.scrollTop =
          selected.offsetTop - (list.clientHeight - selected.offsetHeight) / 2;
    });
  }

  function chooseTime(item) {
    var input = document.getElementById(popup.dataset.timeFor);
    var parts = (
      normalizeTime(input.value) ||
      input.dataset.lastTime ||
      "09:00"
    ).split(":");
    parts[item.dataset.timePart === "hours" ? 0 : 1] = item.dataset.value;
    input.value = parts.join(":");
    input.dataset.lastTime = input.value;
    input.removeAttribute("aria-invalid");
    input.dispatchEvent(new Event("input", { bubbles: true }));
    syncTimePopup(popup);
    if (item.dataset.timePart === "hours") {
      var minute = popup.querySelector(
        '[data-time-part="minutes"][aria-selected="true"]',
      );
      if (minute) restoreFocus(popupFocusReturn, { target: minute });
    } else {
      closePopup(false);
      input.focus({ preventScroll: true });
    }
  }

  function initTimePicker(control) {
    var input = control.querySelector("input");
    var trigger = control.querySelector("button");
    var panel = document.createElement("div");
    panel.id = input.id + "-options";
    panel.className = "ui-popup ui-time-popup";
    panel.hidden = true;
    panel.dataset.timeFor = input.id;
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", trigger.getAttribute("aria-label"));
    var columns = document.createElement("div");
    columns.className = "ui-time-columns";
    [
      ["hours", "小时", 24],
      ["minutes", "分钟", 60],
    ].forEach(function (part) {
      var column = document.createElement("div");
      column.className = "ui-time-column";
      var heading = document.createElement("div");
      heading.className = "ui-time-heading";
      heading.textContent = part[1];
      var list = document.createElement("div");
      list.className = "ui-time-list";
      list.setAttribute("role", "listbox");
      list.setAttribute("aria-label", part[1]);
      for (var value = 0; value < part[2]; value += 1) {
        var option = document.createElement("button");
        option.type = "button";
        option.className = "ui-time-option";
        option.tabIndex = -1;
        option.dataset.timePart = part[0];
        option.dataset.value = String(value).padStart(2, "0");
        option.textContent = option.dataset.value;
        option.setAttribute("role", "option");
        option.setAttribute("aria-selected", "false");
        list.append(option);
      }
      column.append(heading, list);
      columns.append(column);
    });
    panel.append(columns);
    (control.closest("dialog") || document.body).append(panel);
    trigger.dataset.popupTarget = panel.id;
    trigger.dataset.popupAlign = "end";
    trigger.setAttribute("aria-controls", panel.id);
    function normalize() {
      var value = normalizeTime(input.value);
      if (!value) return;
      var changed = input.value !== value;
      input.value = value;
      input.dataset.lastTime = value;
      input.removeAttribute("aria-invalid");
      if (changed) input.dispatchEvent(new Event("input", { bubbles: true }));
    }
    input.addEventListener("blur", normalize);
    input.addEventListener("keydown", function (event) {
      if (event.isComposing) return;
      if (event.key === "Enter") {
        event.preventDefault();
        normalize();
      }
      if (event.altKey && event.key === "ArrowDown") {
        event.preventDefault();
        openPopup(trigger);
      }
    });
  }

  function resizeTextareas(root) {
    root.querySelectorAll("textarea[data-autosize]").forEach(function (input) {
      if (!input.getClientRects().length) return;
      window.SelfMeUIRuntime.resizeTextarea(input);
    });
  }

  function positionPopup() {
    if (!popup || !popupOwner) return;
    var anchor = (
      popupOwner.closest("[data-time-picker]") || popupOwner
    ).getBoundingClientRect();
    popupAnchorRect = { top: anchor.top, left: anchor.left };
    if (popup.hasAttribute("data-match-anchor")) {
      popup.style.width = Math.min(anchor.width, window.innerWidth - 24) + "px";
      popup.style.maxHeight =
        Math.min(
          320,
          Math.max(anchor.top - 16, window.innerHeight - anchor.bottom - 16),
        ) + "px";
    }
    var bounds = popup.getBoundingClientRect();
    var alignEnd = popupOwner.dataset.popupAlign === "end";
    var placement = window.SelfMeUIRuntime.popupPosition(
      anchor,
      bounds,
      { width: window.innerWidth, height: window.innerHeight },
      alignEnd,
    );
    popup.style.left = placement.left + "px";
    popup.style.top = placement.top + "px";
    positionSubmenu();
  }

  function cancelSubmenuClose() {
    window.clearTimeout(submenuCloseTimer);
    submenuCloseTimer = null;
  }
  function positionSubmenu() {
    if (!popup || !submenu || !submenuOwner) return;
    var parent = popup.getBoundingClientRect(),
      anchor = submenuOwner.getBoundingClientRect(),
      bounds = submenu.getBoundingClientRect(),
      left = parent.right + 4;
    var side = left + bounds.width <= window.innerWidth - 10 ? "right" : "left";
    if (side === "left") left = parent.left - bounds.width - 4;
    submenu.dataset.side = side;
    submenu.style.left =
      Math.max(10, Math.min(left, window.innerWidth - bounds.width - 10)) +
      "px";
    submenu.style.top =
      Math.max(
        10,
        Math.min(anchor.top - 5, window.innerHeight - bounds.height - 10),
      ) + "px";
  }
  function closeSubmenu(shouldRestoreFocus) {
    cancelSubmenuClose();
    if (!submenu) return;
    var target = submenu,
      owner = submenuOwner,
      record = submenuFocusReturn;
    target.hidden = true;
    target.style.visibility = "";
    if (owner) owner.setAttribute("aria-expanded", "false");
    submenu = null;
    submenuOwner = null;
    submenuFocusReturn = null;
    typeahead = "";
    if (shouldRestoreFocus) restoreFocus(record || owner);
    if (owner) emit(owner, "ui:submenu", { open: false, id: target.id });
  }
  function scheduleSubmenuClose() {
    cancelSubmenuClose();
    if (submenu)
      submenuCloseTimer = window.setTimeout(function () {
        closeSubmenu(false);
      }, 250);
  }
  function openSubmenu(owner, focusChild) {
    if (
      !popup ||
      !popup.contains(owner) ||
      owner.disabled ||
      owner.getAttribute("aria-disabled") === "true"
    )
      return;
    var target = document.getElementById(owner.dataset.submenuTarget);
    if (!target) return;
    cancelSubmenuClose();
    if (submenu !== target) {
      closeSubmenu(false);
      submenu = target;
      submenuOwner = owner;
      submenuFocusReturn = captureFocus(owner);
      owner.setAttribute("aria-expanded", "true");
      owner.setAttribute("aria-controls", target.id);
      target.style.visibility = "hidden";
      target.hidden = false;
      hideTooltip();
      emit(owner, "ui:submenu", { open: true, id: target.id });
      var search = target.querySelector("[data-popup-search]");
      if (search) {
        search.value = "";
        search.dispatchEvent(new Event("input", { bubbles: true }));
      }
      positionSubmenu();
      target.style.visibility = "";
      var selected = popupItems(target).find(function (item) {
          return (
            item.getAttribute("aria-selected") === "true" ||
            item.getAttribute("aria-checked") === "true"
          );
        }),
        pane = target.querySelector("[data-popup-scroll]");
      if (selected && pane) revealIn(pane, selected);
    }
    if (focusChild) {
      submenuFocusReturn = captureFocus(owner);
      var items = popupItems(target),
        chosen =
          items.find(function (item) {
            return (
              item.getAttribute("aria-selected") === "true" ||
              item.getAttribute("aria-checked") === "true"
            );
          }) || items[0];
      if (chosen) restoreFocus(submenuFocusReturn, { target: chosen });
    }
  }
  function containsPopup(target) {
    return !!(
      (popup && popup.contains(target)) ||
      (submenu && submenu.contains(target))
    );
  }

  function closePopup(shouldRestoreFocus) {
    closeSubmenu(false);
    if (!popup) return;
    var owner = popupOwner;
    var focusReturn = popupFocusReturn;
    var closedId = popup.id;
    popup.hidden = true;
    popup.style.visibility = "";
    if (owner) owner.setAttribute("aria-expanded", "false");
    popup = null;
    popupOwner = null;
    popupFocusReturn = null;
    popupAnchorRect = null;
    typeahead = "";
    if (shouldRestoreFocus) restoreFocus(focusReturn || owner);
    if (owner) emit(owner, "ui:popup", { open: false, id: closedId });
  }

  function openPopup(owner, edge) {
    var target = document.getElementById(owner.dataset.popupTarget);
    if (!target || owner.disabled) return;
    if (
      target.dataset.timeFor &&
      document.getElementById(target.dataset.timeFor).disabled
    )
      return;
    if (popup === target) {
      closePopup(true);
      return;
    }
    closePopup(false);
    hideTooltip();
    popup = target;
    popupOwner = owner;
    popupFocusReturn = captureFocus(owner);
    var search = target.querySelector("[data-popup-search]");
    if (search) {
      search.value = "";
      filterPopup(target, "");
    }
    owner.setAttribute("aria-expanded", "true");
    owner.setAttribute("aria-controls", target.id);
    target.style.visibility = "hidden";
    target.hidden = false;
    positionPopup();
    target.style.visibility = "";
    if (target.dataset.timeFor) syncTimePopup(target);
    var items = popupItems(target);
    var selected = items.find(function (item) {
      return (
        item.getAttribute("aria-selected") === "true" ||
        item.getAttribute("aria-checked") === "true"
      );
    });
    var scrollPane = target.querySelector("[data-popup-scroll]");
    if (selected && scrollPane) revealIn(scrollPane, selected);
    var focus =
      edge === "last" ? items[items.length - 1] : selected || items[0];
    if (search && edge !== "last" && target.dataset.popupAutofocus !== "false")
      search.focus({ preventScroll: true });
    else if (focus) restoreFocus(popupFocusReturn, { target: focus });
    emit(owner, "ui:popup", { open: true, id: target.id });
  }

  function filterPopup(target, query) {
    var words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    var count = 0;
    target.querySelectorAll('[role="option"]').forEach(function (item) {
      var text = (
        item.dataset.optionKeywords || item.textContent
      ).toLocaleLowerCase();
      item.hidden = !words.every(function (word) {
        return text.includes(word);
      });
      if (!item.hidden) count += 1;
    });
    target.querySelectorAll("[data-popup-group]").forEach(function (group) {
      group.hidden = !Array.from(
        group.querySelectorAll('[role="option"]'),
      ).some(function (option) {
        return !option.hidden;
      });
    });
    var empty = target.querySelector("[data-popup-empty]");
    if (empty) empty.hidden = count > 0;
    if (popup === target) positionPopup();
    else if (submenu === target) positionSubmenu();
  }

  function chooseOption(item) {
    var owner = popupOwner;
    if (!owner || item.disabled) return;
    if (popup.dataset.timeFor) {
      chooseTime(item);
      return;
    }
    var surface = submenu && submenu.contains(item) ? submenu : popup;
    if (item.getAttribute("role") === "option") {
      surface.querySelectorAll('[role="option"]').forEach(function (option) {
        option.setAttribute("aria-selected", String(option === item));
      });
      owner.dataset.value = item.dataset.value;
      var label = owner.querySelector("[data-select-label]");
      var text = item.querySelector("[data-option-label]") || item;
      if (label && !owner.hasAttribute("data-project-picker"))
        label.textContent = text.textContent.trim();
      closePopup(true);
      emit(owner, "ui:select", {
        value: item.dataset.value,
        label: text.textContent.trim(),
      });
      return;
    }
    if (item.getAttribute("role") === "menuitemradio") {
      var group = item.dataset.choiceGroup;
      surface
        .querySelectorAll('[role="menuitemradio"]')
        .forEach(function (option) {
          if (option.dataset.choiceGroup === group)
            option.setAttribute("aria-checked", String(option === item));
        });
    }
    closePopup(true);
    if (item.dataset.action)
      emit(owner, "ui:action", {
        action: item.dataset.action,
        value: item.dataset.value,
      });
  }

  function setSegment(group, selected) {
    if (!selected || selected.disabled) return;
    group.querySelectorAll("button[data-value]").forEach(function (button) {
      button.setAttribute("aria-pressed", String(button === selected));
      button.tabIndex = button === selected ? 0 : -1;
    });
    group.dataset.value = selected.dataset.value;
    emit(group, "ui:segment", { value: selected.dataset.value });
  }

  var sharedTooltips = window.SelfMeUIRuntime.tooltips.create({
    blocked: function () {
      return !!popup;
    },
    change: function (state) {
      tooltipTarget = state.target;
      tooltipPendingTarget = state.pending;
      tooltipElement = state.element;
    },
  });
  function hideTooltip() {
    sharedTooltips.hide();
  }
  function scheduleTooltip(target, delay) {
    if (target === tooltipSuppressed) {
      hideTooltip();
      return;
    }
    sharedTooltips.schedule(target, delay);
  }
  document.addEventListener(
    "close",
    function (event) {
      var dialog = event.target;
      if (
        dialog &&
        dialog.tagName === "DIALOG" &&
        (dialog.contains(tooltipTarget) ||
          dialog.contains(tooltipPendingTarget) ||
          (tooltipElement && dialog.contains(tooltipElement)))
      )
        hideTooltip();
    },
    true,
  );

  var sharedToasts = window.SelfMeUIRuntime.toasts.create({
    icon: icon,
    captureFocus: captureFocus,
    restoreFocus: restoreFocus,
  });
  function syncToastHost() {
    sharedToasts.sync();
  }
  function toast(message, tone, options) {
    return sharedToasts.show(message, tone, options);
  }

  // A separate top-layer guard leaves the original editor and its draft intact.
  var pendingConfirmation = null;
  function confirmAction(options) {
    var dialog = document.getElementById("confirm-dialog");
    if (pendingConfirmation) return pendingConfirmation.promise;
    closePopup(false);
    hideTooltip();
    var subject = document.getElementById("confirm-dialog-subject");
    document.getElementById("confirm-dialog-title").textContent = options.title;
    document.getElementById("confirm-dialog-description").textContent =
      options.description;
    subject.textContent = options.subject || "";
    subject.hidden = !options.subject;
    var cancel = document.getElementById("confirm-dialog-cancel");
    cancel.textContent = options.cancelText || "取消";
    cancel.hidden = options.cancelText === false;
    var accept = document.getElementById("confirm-dialog-accept");
    accept.textContent = options.confirmText;
    accept.className =
      "ui-button " +
      (options.tone === "neutral" ? "ui-button--primary" : "ui-button--danger");
    dialog.dataset.confirmation = options.tone || "danger";
    var resolve;
    var promise = new Promise(function (done) {
      resolve = done;
    });
    pendingConfirmation = {
      resolve: resolve,
      promise: promise,
      focus: captureFocus(options.returnFocus || document.activeElement),
    };
    dialog.showModal();
    restoreFocus(pendingConfirmation.focus, {
      target: cancel.hidden ? accept : cancel,
    });
    return promise;
  }
  function finishConfirmation(accepted) {
    if (!pendingConfirmation) return;
    var pending = pendingConfirmation;
    pendingConfirmation = null;
    document.getElementById("confirm-dialog").close();
    restoreFocus(pending.focus);
    pending.resolve(accepted);
  }
  document
    .getElementById("confirm-dialog-cancel")
    .addEventListener("click", function () {
      finishConfirmation(false);
    });
  document
    .getElementById("confirm-dialog-accept")
    .addEventListener("click", function () {
      finishConfirmation(true);
    });
  document
    .getElementById("confirm-dialog")
    .addEventListener("cancel", function (event) {
      event.preventDefault();
      finishConfirmation(false);
    });

  document.addEventListener(
    "click",
    function (event) {
      var control =
        event.target &&
        event.target.closest &&
        event.target.closest('button,a,[role="button"]');
      if (control && control.getAttribute("aria-disabled") === "true") {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
    },
    true,
  );

  document.addEventListener("click", function (event) {
    var trigger = event.target.closest("[data-popup-target]");
    if (trigger) {
      openPopup(trigger);
      return;
    }
    var submenuTrigger = event.target.closest("[data-submenu-target]");
    if (submenuTrigger && popup && popup.contains(submenuTrigger)) {
      openSubmenu(submenuTrigger, true);
      return;
    }
    var item = event.target.closest(
      '.ui-popup [role="menuitem"], .ui-popup [role="menuitemradio"], .ui-popup [role="option"]',
    );
    if (item && popup && containsPopup(item)) {
      chooseOption(item);
      return;
    }
    var segment = event.target.closest("[data-segmented] button[data-value]");
    if (segment) {
      setSegment(segment.closest("[data-segmented]"), segment);
      return;
    }
    var toggle = event.target.closest(".ui-switch");
    if (toggle && !toggle.disabled) {
      var checked = toggle.getAttribute("aria-checked") !== "true";
      toggle.setAttribute("aria-checked", String(checked));
      emit(toggle, "ui:switch", { checked: checked });
    }
  });

  document.addEventListener("pointerdown", function (event) {
    if (
      popup &&
      !containsPopup(event.target) &&
      !popupOwner.contains(event.target)
    )
      closePopup(false);
  });

  document.addEventListener("pointerover", function (event) {
    var trigger = event.target.closest("[data-submenu-target]");
    if (trigger && popup && popup.contains(trigger)) {
      openSubmenu(trigger, false);
      return;
    }
    if (submenu && submenu.contains(event.target)) {
      cancelSubmenuClose();
      return;
    }
    if (submenu && popup && popup.contains(event.target)) {
      var sibling = event.target.closest(
        '[role="menuitem"], [role="menuitemradio"], [role="option"]',
      );
      if (sibling && sibling !== submenuOwner) scheduleSubmenuClose();
      else cancelSubmenuClose();
    }
  });
  document.addEventListener("pointerout", function (event) {
    if (!submenu) return;
    var related = event.relatedTarget;
    if (related && containsPopup(related)) {
      cancelSubmenuClose();
      return;
    }
    if (containsPopup(event.target)) scheduleSubmenuClose();
  });

  document.addEventListener("input", function (event) {
    if (
      event.target.matches("[data-popup-search]") &&
      !event.isComposing &&
      event.target.dataset.composing !== "true"
    )
      filterPopup(event.target.closest(".ui-popup"), event.target.value);
    if (event.target.matches("textarea[data-autosize]"))
      resizeTextareas(event.target.parentElement);
  });
  document.addEventListener(
    "toggle",
    function (event) {
      if (event.target.tagName === "DETAILS" && event.target.open)
        resizeTextareas(event.target);
    },
    true,
  );
  document.addEventListener(
    "close",
    function (event) {
      if (popup && event.target.contains(popup)) closePopup(false);
    },
    true,
  );
  document.addEventListener("compositionstart", function (event) {
    if (event.target.matches("[data-popup-search]"))
      event.target.dataset.composing = "true";
  });
  document.addEventListener("compositionend", function (event) {
    if (event.target.matches("[data-popup-search]")) {
      delete event.target.dataset.composing;
      filterPopup(event.target.closest(".ui-popup"), event.target.value);
    }
  });

  document.addEventListener("keydown", function (event) {
    if (
      event.isComposing ||
      event.target.matches('[data-popup-search][data-composing="true"]')
    )
      return;
    if (event.key === "Escape") {
      tooltipSuppressed = tooltipTarget;
      hideTooltip();
      if (submenu) {
        event.preventDefault();
        event.stopPropagation();
        closeSubmenu(true);
        return;
      }
      if (popup) {
        event.preventDefault();
        event.stopPropagation();
        closePopup(true);
      }
      return;
    }
    var trigger = event.target.closest("[data-popup-target]");
    if (trigger && (event.key === "ArrowDown" || event.key === "ArrowUp")) {
      event.preventDefault();
      openPopup(trigger, event.key === "ArrowUp" ? "last" : "first");
      return;
    }
    if (popup && containsPopup(event.target)) {
      var submenuTrigger = event.target.closest("[data-submenu-target]");
      if (
        event.key === "ArrowRight" &&
        submenuTrigger &&
        popup.contains(submenuTrigger)
      ) {
        event.preventDefault();
        openSubmenu(submenuTrigger, true);
        return;
      }
      if (
        event.key === "ArrowLeft" &&
        submenu &&
        submenu.contains(event.target)
      ) {
        event.preventDefault();
        closeSubmenu(true);
        return;
      }
      var timeList =
        popup.dataset.timeFor && event.target.closest('[role="listbox"]');
      var items = timeList
        ? Array.from(timeList.querySelectorAll('[role="option"]'))
        : popupItems();
      var index = items.indexOf(document.activeElement);
      if (event.key === "Tab") {
        closePopup(true);
        return;
      }
      if (timeList && ["ArrowLeft", "ArrowRight"].includes(event.key)) {
        event.preventDefault();
        var part = event.key === "ArrowLeft" ? "hours" : "minutes";
        var nextPart = popup.querySelector(
          '[data-time-part="' + part + '"][aria-selected="true"]',
        );
        if (nextPart) nextPart.focus({ preventScroll: true });
        return;
      }
      if (event.target.matches("[data-popup-search]")) {
        if (event.isComposing) return;
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          var edgeItem =
            event.key === "ArrowUp" ? items[items.length - 1] : items[0];
          if (edgeItem) edgeItem.focus();
        } else if (event.key === "Enter") {
          event.preventDefault();
          if (items[0]) chooseOption(items[0]);
        }
        return;
      }
      if (["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
        event.preventDefault();
        if (submenu && !submenu.contains(event.target)) closeSubmenu(false);
        var next =
          event.key === "Home"
            ? 0
            : event.key === "End"
              ? items.length - 1
              : (index + (event.key === "ArrowDown" ? 1 : -1) + items.length) %
                items.length;
        if (items[next]) items[next].focus();
      } else if (
        event.key.length === 1 &&
        !event.ctrlKey &&
        !event.metaKey &&
        event.key !== " "
      ) {
        event.preventDefault();
        window.clearTimeout(typeaheadTimer);
        typeahead += event.key.toLocaleLowerCase();
        var match = items.find(function (option) {
          return option.textContent
            .trim()
            .toLocaleLowerCase()
            .startsWith(typeahead);
        });
        if (match) match.focus();
        typeaheadTimer = window.setTimeout(function () {
          typeahead = "";
        }, 600);
      }
      return;
    }
    var group = event.target.closest("[data-segmented]");
    if (
      group &&
      ["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)
    ) {
      var buttons = Array.from(
        group.querySelectorAll("button[data-value]"),
      ).filter(function (button) {
        return !button.disabled;
      });
      var current = buttons.indexOf(document.activeElement);
      if (current < 0) return;
      event.preventDefault();
      var nextIndex =
        event.key === "Home"
          ? 0
          : event.key === "End"
            ? buttons.length - 1
            : (current +
                (event.key === "ArrowRight" ? 1 : -1) +
                buttons.length) %
              buttons.length;
      buttons[nextIndex].focus();
      setSegment(group, buttons[nextIndex]);
    }
  });

  document.addEventListener("pointerover", function (event) {
    var target = event.target.closest("[data-tooltip]");
    if (
      target &&
      (!event.relatedTarget || !target.contains(event.relatedTarget))
    )
      scheduleTooltip(target, 450);
  });
  document.addEventListener("pointerout", function (event) {
    var target = event.target.closest("[data-tooltip]");
    if (
      target &&
      (!event.relatedTarget || !target.contains(event.relatedTarget))
    ) {
      tooltipSuppressed = null;
      hideTooltip();
    }
  });
  document.addEventListener("focusin", function (event) {
    syncToastHost();
    var target = event.target.closest("[data-tooltip]");
    if (target && target.dataset.focusReturn === "pointer") {
      hideTooltip();
      return;
    }
    if (target) scheduleTooltip(target, 250);
  });
  document.addEventListener("focusout", function (event) {
    clearFocusReturn(event.target);
    if (event.target.closest("[data-tooltip]")) {
      tooltipSuppressed = null;
      hideTooltip();
    }
  });
  document.addEventListener(
    "scroll",
    function (event) {
      hideTooltip();
      if (
        submenu &&
        event.target !== submenu &&
        !submenu.contains(event.target) &&
        popup &&
        popup.contains(event.target) &&
        event.target.contains &&
        event.target.contains(submenuOwner)
      )
        closeSubmenu(false);
      // A sibling pane updating its scroll position does not move this menu's anchor.
      if (
        popup &&
        !containsPopup(event.target) &&
        (event.target === document ||
          (event.target.contains && event.target.contains(popupOwner)))
      ) {
        if (popup.dataset.timeFor && popupAnchorRect) {
          var anchor = popupOwner
            .closest("[data-time-picker]")
            .getBoundingClientRect();
          if (
            Math.abs(anchor.top - popupAnchorRect.top) < 0.5 &&
            Math.abs(anchor.left - popupAnchorRect.left) < 0.5
          )
            return;
        }
        closePopup(false);
      }
    },
    true,
  );
  window.addEventListener("resize", function () {
    closePopup(false);
    hideTooltip();
    resizeTextareas(document);
  });

  document.querySelectorAll("[data-time-picker]").forEach(initTimePicker);
  function resetControlExamples() {
    var associationSample = document.getElementById(
      "sample-association-picker",
    );
    if (associationSample && associationSample.replaceChildren)
      associationSample.replaceChildren(
        objectPicker({
          label: "关联参考资料",
          name: "sampleReferences",
          options: [
            { value: "brief", label: "产品说明", description: "文本资料" },
            {
              value: "interaction",
              label: "界面与交互约定",
              description: "文件资料",
            },
            {
              value: "guidelines",
              label: "Human Interface Guidelines",
              description: "网页资料",
            },
          ],
          selected: ["brief"],
          selectAll: true,
        }),
      );
    var choiceSample = document.getElementById("sample-choice-field");
    if (choiceSample && choiceSample.replaceChildren)
      choiceSample.replaceChildren(
        choiceField({
          label: "结果处理方式",
          name: "sampleReviewMode",
          value: "acceptance",
          options: [
            { value: "acceptance", label: "逐项核对并确认验收" },
            { value: "record", label: "先记录结论与依据，不额外等待工作验收" },
          ],
        }),
      );
    var checkSample = document.getElementById("sample-check-field");
    if (checkSample && checkSample.replaceChildren)
      checkSample.replaceChildren(
        checkField({
          label: "放行要求",
          name: "sampleRequired",
          options: [{ value: "yes", label: "本项依据需要确认后再继续" }],
          selected: [],
        }),
      );
    var menuSample = document.getElementById("sample-action-menu");
    if (menuSample && menuSample.replaceChildren) {
      var actions = ["编辑记录", "导出记录", "删除记录"].map(
        function (name, index) {
          var item = document.createElement("button");
          item.type = "button";
          var text = document.createElement("span");
          text.textContent = name;
          item.append(icon(["edit", "download", "trash"][index]), text);
          item.disabled = index === 1;
          if (index === 2) item.className = "ui-button--danger";
          item.addEventListener("click", function () {
            toast("已选择“" + name + "”（组件示例）。");
          });
          return item;
        },
      );
      menuSample.replaceChildren(actionMenu("示例记录选项", actions));
    }
  }
  resetControlExamples();
  window.SelfMeUI = Object.freeze({
    icon: icon,
    toast: toast,
    closePopup: closePopup,
    repositionPopup: positionPopup,
    hideTooltip: hideTooltip,
    captureFocus: captureFocus,
    restoreFocus: restoreFocus,
    setSegment: setSegment,
    resizeTextareas: resizeTextareas,
    confirm: confirmAction,
    revealIn: revealIn,
    bindSearch: bindSearch,
    objectPicker: objectPicker,
    choiceField: choiceField,
    checkField: checkField,
    actionMenu: actionMenu,
    focusFirst: focusFirst,
    formError: formError,
    resetControlExamples: resetControlExamples,
  });
})();
