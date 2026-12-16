/* Shared product renderer. */
/* Shared control behavior used by the workbench and the application. */
(function () {
  "use strict";
  function popupPosition(anchor, bounds, viewport, alignEnd) {
    var left = alignEnd ? anchor.right - bounds.width : anchor.left;
    var top = anchor.bottom + 6;
    if (
      top + bounds.height > viewport.height - 10 &&
      anchor.top > bounds.height + 10
    )
      top = anchor.top - bounds.height - 6;
    return {
      left: Math.max(10, Math.min(left, viewport.width - bounds.width - 10)),
      top: Math.max(10, Math.min(top, viewport.height - bounds.height - 10)),
    };
  }
  function create(options) {
    options = options || {};
    var tooltipTarget = null,
      tooltipTimer = null,
      tooltipPendingTarget = null,
      tooltipElement = null;
    function blocked() {
      return !!(options.blocked && options.blocked());
    }
    function notify() {
      if (options.change)
        options.change({
          target: tooltipTarget,
          pending: tooltipPendingTarget,
          element: tooltipElement,
        });
    }
    function hideTooltip() {
      window.clearTimeout(tooltipTimer);
      tooltipTimer = null;
      tooltipPendingTarget = null;
      var tooltip = tooltipElement || document.getElementById("ui-tooltip");
      if (tooltip) {
        tooltip.hidden = true;
        var host = tooltip.parentElement;
        if (
          host &&
          host.tagName === "DIALOG" &&
          (!host.open || !host.isConnected)
        )
          document.body.appendChild(tooltip);
      }
      if (tooltipTarget) {
        var descriptions = (
          tooltipTarget.getAttribute("aria-describedby") || ""
        )
          .split(" ")
          .filter(function (id) {
            return id && id !== "ui-tooltip";
          });
        if (descriptions.length)
          tooltipTarget.setAttribute(
            "aria-describedby",
            descriptions.join(" "),
          );
        else tooltipTarget.removeAttribute("aria-describedby");
      }
      tooltipTarget = null;
      notify();
    }

    function scheduleTooltip(target, delay) {
      hideTooltip();
      if (blocked() || !target || target.disabled) return;
      var dialog = target.closest("dialog"),
        host = dialog || document.body;
      if (dialog && !dialog.open) return;
      tooltipPendingTarget = target;
      notify();
      tooltipTimer = window.setTimeout(function () {
        tooltipTimer = null;
        if (tooltipPendingTarget !== target) return;
        tooltipPendingTarget = null;
        if (
          !target.isConnected ||
          target.disabled ||
          blocked() ||
          (target.closest("dialog") || document.body) !== host ||
          (dialog && !dialog.open)
        )
          return;
        var tooltip = tooltipElement || document.getElementById("ui-tooltip");
        if (!tooltip) {
          tooltip = document.createElement("div");
          tooltip.id = "ui-tooltip";
          tooltip.className = "ui-tooltip";
          tooltip.setAttribute("role", "tooltip");
        }
        tooltipElement = tooltip;
        // A modal dialog's top layer cannot be crossed by a body-level z-index.
        if (tooltip.parentElement !== host) host.appendChild(tooltip);
        tooltip.textContent = target.dataset.tooltip;
        tooltip.classList.toggle(
          "ui-tooltip--message-preview",
          target.dataset.tooltipPreview === "message",
        );
        tooltip.hidden = false;
        // Measure intrinsic content without shrink-to-fit constraints from the
        // previous tooltip position, especially after a window resize.
        tooltip.style.left = "0px";
        tooltip.style.top = "0px";
        var anchor = target.getBoundingClientRect();
        var bounds = tooltip.getBoundingClientRect();
        var side = target.dataset.tooltipSide;
        var left =
          side === "right"
            ? anchor.right + 8
            : anchor.left + anchor.width / 2 - bounds.width / 2;
        var top =
          side === "right"
            ? anchor.top + anchor.height / 2 - bounds.height / 2
            : anchor.bottom + 7;
        if (top + bounds.height > window.innerHeight - 10)
          top = anchor.top - bounds.height - 7;
        tooltip.style.left =
          Math.max(10, Math.min(left, window.innerWidth - bounds.width - 10)) +
          "px";
        tooltip.style.top = Math.max(10, top) + "px";
        tooltipTarget = target;
        var previous = target.getAttribute("aria-describedby");
        target.setAttribute(
          "aria-describedby",
          previous ? previous + " ui-tooltip" : "ui-tooltip",
        );
        notify();
      }, delay);
    }
    return Object.freeze({
      hide: hideTooltip,
      schedule: scheduleTooltip,
      dispose: function () {
        hideTooltip();
        if (tooltipElement) tooltipElement.remove();
        tooltipElement = null;
        notify();
      },
    });
  }
  function createToasts(adapter) {
    var disposed = false,
      icon = adapter.icon,
      captureFocus = adapter.captureFocus,
      restoreFocus = adapter.restoreFocus;
    var toastDismissers = new WeakMap(),
      toastRegion = null,
      toastHosts = new WeakSet();
    function toastHost() {
      var active = document.activeElement,
        owner = active && active.closest && active.closest("dialog[open]");
      // A pending decision must not inherit success feedback from an earlier operation.
      if (
        owner &&
        owner.id !== "confirm-dialog" &&
        owner.getAttribute("data-confirmation") == null &&
        owner.isConnected
      )
        return owner;
      var dialogs = Array.from(
        document.querySelectorAll("dialog[open]"),
      ).filter(function (dialog) {
        return (
          dialog.id !== "confirm-dialog" &&
          dialog.getAttribute("data-confirmation") == null
        );
      });
      return dialogs[dialogs.length - 1] || document.body;
    }
    function syncToastHost() {
      if (disposed) return;
      var region = toastRegion || document.getElementById("ui-toasts");
      if (!region) return;
      var host = toastHost();
      if (region.parentElement !== host) host.appendChild(region);
      if (host.tagName === "DIALOG" && !toastHosts.has(host)) {
        toastHosts.add(host);
        host.addEventListener("close", syncToastHost);
      }
    }
    function closed(event) {
      if (event.target && event.target.tagName === "DIALOG") syncToastHost();
    }
    document.addEventListener("close", closed, true);
    document.addEventListener("focusin", syncToastHost);
    function toast(message, tone, options) {
      options = options || {};
      var focusReturn = captureFocus();
      var region = document.getElementById("ui-toasts") || toastRegion;
      if (!region) {
        region = document.createElement("div");
        region.id = "ui-toasts";
        region.className = "ui-toasts";
        region.setAttribute("aria-live", "polite");
        region.setAttribute("aria-relevant", "additions");
      }
      toastRegion = region;
      syncToastHost();
      while (region.children.length >= 3) {
        var oldest = region.firstElementChild;
        if (toastDismissers.has(oldest)) toastDismissers.get(oldest)();
        else oldest.remove();
      }
      var notification = document.createElement("div");
      notification.className = "ui-toast";
      if (["warning", "error", "info"].includes(tone))
        notification.dataset.tone = tone;
      var text = document.createElement("span");
      text.textContent = message;
      var close = document.createElement("button");
      close.type = "button";
      close.className = "ui-icon-button";
      close.setAttribute("aria-label", "关闭提示");
      close.appendChild(icon("x"));
      var timer,
        dismissed = false;
      function dismiss() {
        if (dismissed) return;
        dismissed = true;
        window.clearTimeout(timer);
        var hadFocus = notification.contains(document.activeElement);
        notification.remove();
        toastDismissers.delete(notification);
        if (typeof options.onDismiss === "function") options.onDismiss();
        if (hadFocus) restoreFocus(focusReturn);
      }
      function startTimer() {
        window.clearTimeout(timer);
        timer = window.setTimeout(dismiss, options.duration || 5000);
      }
      close.addEventListener("click", dismiss);
      notification.addEventListener("mouseenter", function () {
        window.clearTimeout(timer);
      });
      notification.addEventListener("mouseleave", startTimer);
      notification.addEventListener("focusin", function () {
        window.clearTimeout(timer);
      });
      notification.addEventListener("focusout", startTimer);
      notification.append(
        icon(
          tone === "warning" || tone === "error"
            ? "alert-circle"
            : tone === "info"
              ? "info"
              : "check-circle",
        ),
        text,
      );
      if (options.actionLabel && typeof options.onAction === "function") {
        var action = document.createElement("button");
        action.type = "button";
        action.className = "ui-button ui-button--ghost ui-button--small";
        action.textContent = options.actionLabel;
        action.addEventListener("click", function () {
          if (options.onAction() !== false) dismiss();
        });
        notification.append(action);
      }
      notification.append(close);
      region.appendChild(notification);
      toastDismissers.set(notification, dismiss);
      startTimer();
      return {
        dismiss: dismiss,
        visible: function () {
          return notification.isConnected;
        },
      };
    }

    return Object.freeze({
      show: toast,
      sync: syncToastHost,
      dispose: function () {
        disposed = true;
        document.removeEventListener("close", closed, true);
        document.removeEventListener("focusin", syncToastHost);
        var region = toastRegion;
        if (!region) return;
        Array.from(region.children).forEach(function (notice) {
          var dismiss = toastDismissers.get(notice);
          if (dismiss) dismiss();
        });
        region.remove();
        toastRegion = null;
      },
    });
  }
  var textareaMirrors = new WeakMap();
  var textareaMeasureProperties = [
    "box-sizing",
    "width",
    "font-family",
    "font-size",
    "font-style",
    "font-weight",
    "font-stretch",
    "font-variant",
    "font-feature-settings",
    "font-variation-settings",
    "line-height",
    "letter-spacing",
    "word-spacing",
    "text-indent",
    "text-transform",
    "text-align",
    "tab-size",
    "padding-top",
    "padding-right",
    "padding-bottom",
    "padding-left",
    "border-top-width",
    "border-right-width",
    "border-bottom-width",
    "border-left-width",
    "border-style",
    "white-space",
    "overflow-wrap",
    "word-break",
    "direction",
    "writing-mode",
    "text-orientation",
  ];
  function resizeTextarea(input) {
    if (!input || !input.getClientRects().length) return;
    var doc = input.ownerDocument,
      styles = doc.defaultView.getComputedStyle(input),
      mirror = textareaMirrors.get(doc);
    if (!mirror) {
      mirror = doc.createElement("textarea");
      mirror.setAttribute("aria-hidden", "true");
      mirror.tabIndex = -1;
      mirror.readOnly = true;
      textareaMirrors.set(doc, mirror);
    }
    // Measuring the live input at height:auto can enlarge its sibling scroll pane
    // and permanently clamp that pane's scrollTop before the final height is set.
    textareaMeasureProperties.forEach(function (property) {
      mirror.style.setProperty(property, styles.getPropertyValue(property));
    });
    mirror.style.position = "fixed";
    mirror.style.left = "-100000px";
    mirror.style.top = "0";
    mirror.style.visibility = "hidden";
    mirror.style.pointerEvents = "none";
    mirror.style.display = "block";
    mirror.style.height = "auto";
    mirror.style.minHeight = "0";
    mirror.style.maxHeight = "none";
    mirror.style.overflow = "hidden";
    mirror.style.resize = "none";
    mirror.style.contain = "layout style paint";
    mirror.rows = input.rows;
    mirror.wrap = input.wrap;
    mirror.placeholder = input.placeholder;
    mirror.value = input.value;
    if (!mirror.isConnected) doc.body.appendChild(mirror);
    var height = mirror.scrollHeight + 2;
    // scrollHeight includes padding, while a content-box height does not.
    if (styles.boxSizing === "content-box")
      height -=
        (parseFloat(styles.paddingTop) || 0) +
        (parseFloat(styles.paddingBottom) || 0);
    var padding =
        (parseFloat(styles.paddingTop) || 0) +
        (parseFloat(styles.paddingBottom) || 0),
      borders =
        (parseFloat(styles.borderTopWidth) || 0) +
        (parseFloat(styles.borderBottomWidth) || 0);
    var minimum = parseFloat(styles.minHeight) || 0,
      maximum = parseFloat(styles.maxHeight);
    height = Math.max(
      minimum,
      Number.isFinite(maximum) ? Math.min(height, maximum) : height,
    );
    var rendered =
      height + (styles.boxSizing === "content-box" ? padding + borders : 0);
    var next = height + "px",
      scrollTop = input.scrollTop;
    if (input.style.height !== next) {
      var previous =
        typeof input.getBoundingClientRect === "function"
          ? input.getBoundingClientRect().height
          : rendered;
      var Event = doc.defaultView.CustomEvent,
        detail = { previousHeight: previous, nextHeight: rendered },
        changed = Math.abs(previous - rendered) > 0.5;
      if (changed && Event && input.dispatchEvent)
        input.dispatchEvent(
          new Event("ui:beforetextarearesize", {
            bubbles: true,
            detail: detail,
          }),
        );
      input.style.height = next;
      input.scrollTop = scrollTop;
      if (changed && Event && input.dispatchEvent)
        input.dispatchEvent(
          new Event("ui:textarearesized", { bubbles: true, detail: detail }),
        );
    }
    mirror.value = "";
  }
  window.SelfMeUIRuntime = Object.freeze({
    toasts: Object.freeze({ create: createToasts }),
    popupPosition: popupPosition,
    tooltips: Object.freeze({ create: create }),
    resizeTextarea: resizeTextarea,
  });
})();
