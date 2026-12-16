/* Shared product renderer. */
/* Shared, width-aware source paths. Display shortening never changes file identity or copying. */
(function (root, factory) {
  "use strict";
  var api = factory(root);
  if (typeof window === "object") root.SelfMePathDisplay = api;
  else if (typeof module === "object" && module.exports)
    Object.assign(module.exports, api);
  else root.SelfMePathDisplay = api;
})(typeof window === "object" ? window : globalThis, function (root) {
  "use strict";
  var document =
    root.document ||
    (typeof globalThis.document === "object" ? globalThis.document : null);
  var segmenter =
    typeof Intl === "object" && Intl.Segmenter
      ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
      : null;
  function characters(value) {
    return segmenter
      ? Array.from(segmenter.segment(value), function (part) {
          return part.segment;
        })
      : Array.from(value);
  }
  function normalized(value) {
    return typeof value === "string" ? value.replace(/\\/g, "/") : "";
  }
  function parts(value) {
    return normalized(value).split("/").filter(Boolean);
  }
  function name(value) {
    return parts(value).pop() || value;
  }
  function comparison(value) {
    value = normalized(value);
    return /^(?:[a-z]:\/|\/\/)/i.test(value) ? value.toLowerCase() : value;
  }
  function relative(file, roots) {
    var full = normalized(file),
      matched = (Array.isArray(roots) ? roots : [])
        .map(normalized)
        .map(function (v) {
          return v.replace(/\/+$/, "");
        })
        .filter(function (base) {
          return base && comparison(full).startsWith(comparison(base) + "/");
        })
        .sort(function (a, b) {
          return b.length - a.length;
        })[0];
    return matched ? full.slice(matched.length + 1) : full;
  }
  function split(value) {
    var at = Math.max(value.lastIndexOf("/"), value.lastIndexOf("\\"));
    return {
      directory: value.slice(0, at + 1),
      filename: value.slice(at + 1),
      text: value,
    };
  }
  function context(options) {
    options = options || {};
    var paths = Array.from(
        new Set(
          (Array.isArray(options.peers) ? options.peers : [])
            .filter(function (p) {
              return typeof p === "string";
            })
            .map(normalized),
        ),
      ),
      groups = new Map();
    paths.forEach(function (file) {
      var key = name(file),
        group = groups.get(key) || [];
      group.push(file);
      groups.set(key, group);
    });
    function describe(value) {
      value = value || {};
      var full = value.fullPath || value.path || "",
        file = normalized(full),
        siblings = (groups.get(name(file)) || []).filter(function (p) {
          return comparison(p) !== comparison(file);
        });
      var display = normalized(
          value.displayPath || relative(value.path || full, options.roots),
        ),
        base = display,
        all = parts(file),
        unique = name(file);
      if (siblings.length)
        for (var depth = 2; depth <= all.length; depth++) {
          unique = all.slice(-depth).join("/");
          if (
            siblings.every(function (p) {
              return (
                comparison(parts(p).slice(-depth).join("/")) !==
                comparison(unique)
              );
            })
          )
            break;
          if (depth === all.length) unique = file;
        }
      if (
        siblings.length &&
        !(
          comparison(display) === comparison(unique) ||
          comparison(display).endsWith("/" + comparison(unique))
        )
      )
        display = unique;
      var tail = parts(unique),
        otherTails = siblings.map(function (p) {
          return parts(p).slice(-tail.length);
        }),
        variants = [];
      // Only shorten the middle when its visible pieces still distinguish this file.
      for (var keepTail = tail.length - 2; keepTail >= 1; keepTail--)
        for (
          var keepHead = tail.length - keepTail - 1;
          keepHead >= 1;
          keepHead--
        ) {
          var candidate =
            tail.slice(0, keepHead).join("/") +
            "/…/" +
            tail.slice(-keepTail).join("/");
          if (
            otherTails.every(function (p) {
              return (
                comparison(
                  p.slice(0, keepHead).join("/") +
                    "/…/" +
                    p.slice(-keepTail).join("/"),
                ) !== comparison(candidate)
              );
            })
          )
            variants.push(candidate);
        }
      var separator = /\\/.test(full) && !/\//.test(full) ? "\\" : "/";
      var native = function (v) {
        return separator === "/" ? v : v.replace(/\//g, separator);
      };
      return {
        fullPath: full,
        basePath: native(base),
        displayPath: native(display),
        uniqueTail: native(unique),
        variants: variants.map(native),
      };
    }
    return {
      describe: describe,
      create: function (options) {
        return createNode(describe(options), options);
      },
    };
  }
  function shortenFilename(file, width, measure) {
    if (measure(file) <= width) return file;
    var match = /(?:\.(?:d|spec|test))?\.[^.]+$/.exec(file),
      extension = match && match.index > 0 ? match[0] : "",
      stem = characters(extension ? file.slice(0, -extension.length) : file);
    if (measure("…" + extension) > width)
      return measure("…") <= width ? "…" : "";
    var low = 0,
      high = Math.max(0, stem.length - 1),
      result = "…" + extension;
    while (low <= high) {
      var count = Math.floor((low + high) / 2),
        back = Math.min(6, Math.floor(count / 3)),
        front = count - back;
      var candidate =
        stem.slice(0, front).join("") +
        "…" +
        (back ? stem.slice(-back).join("") : "") +
        extension;
      if (measure(candidate) <= width) {
        result = candidate;
        low = count + 1;
      } else high = count - 1;
    }
    return result;
  }
  function format(plan, width, measure) {
    if (!plan || typeof plan.displayPath !== "string") return split("");
    var display = plan.displayPath,
      original = split(display);
    if (
      !Number.isFinite(width) ||
      width <= 0 ||
      typeof measure !== "function" ||
      measure(display) <= width
    )
      return original;
    var unique = plan.uniqueTail || original.filename;
    if (measure("…" + unique) <= width) {
      var directory = characters(original.directory),
        keep = characters(split(unique).directory).length,
        low = 0,
        high = Math.max(0, directory.length - keep),
        result = "…" + unique;
      while (low <= high) {
        var at = Math.floor((low + high) / 2),
          candidate = "…" + directory.slice(at).join("") + original.filename;
        if (measure(candidate) <= width) {
          result = candidate;
          high = at - 1;
        } else low = at + 1;
      }
      return split(result);
    }
    if (measure(unique) <= width) return split(unique);
    var variants = Array.isArray(plan.variants) ? plan.variants : [];
    for (var i = 0; i < variants.length; i++)
      if (measure(variants[i]) <= width) return split(variants[i]);
    // Keep a distinguishing directory before shortening an exceptionally long filename.
    var heads = variants
      .concat(unique)
      .map(split)
      .filter(function (p) {
        return p.directory;
      })
      .sort(function (a, b) {
        return measure(a.directory) - measure(b.directory);
      });
    for (var h = 0; h < heads.length; h++) {
      var available = width - measure(heads[h].directory),
        shortened = shortenFilename(original.filename, available, measure);
      if (shortened && shortened !== "…")
        return split(heads[h].directory + shortened);
    }
    return split(shortenFilename(original.filename, width, measure));
  }
  function createNode(plan, options) {
    options = options || {};
    var node = document.createElement(options.tag || "code"),
      directory = document.createElement("span"),
      filename = document.createElement("span"),
      value = split(plan.displayPath);
    node.className = options.className || "";
    node.title = plan.fullPath;
    node.dataset.pathDisplay = JSON.stringify(plan);
    node.setAttribute("aria-label", plan.displayPath);
    directory.dataset.pathPart = "directory";
    directory.className = options.directoryClass || "";
    directory.textContent = value.directory;
    filename.dataset.pathPart = "filename";
    filename.className = options.filenameClass || "";
    filename.textContent = value.filename;
    node.append(directory, filename);
    return node;
  }
  var canvas,
    observer,
    mutations,
    observed = new WeakSet(),
    queue = new Set(),
    frame = 0;
  function fit(node) {
    if (
      !node ||
      !node.isConnected ||
      !node.clientWidth ||
      typeof root.getComputedStyle !== "function"
    )
      return;
    var plan;
    try {
      plan = JSON.parse(node.dataset.pathDisplay);
    } catch (_) {
      return;
    }
    canvas = canvas || document.createElement("canvas");
    var drawing = canvas.getContext && canvas.getContext("2d");
    if (!drawing) return;
    var style = root.getComputedStyle(node),
      width =
        node.clientWidth -
        (parseFloat(style.paddingLeft) || 0) -
        (parseFloat(style.paddingRight) || 0),
      spacing = parseFloat(style.letterSpacing) || 0;
    drawing.font = style.font || style.fontSize + " " + style.fontFamily;
    var value = format(plan, Math.max(1, width - 1), function (text) {
      return (
        drawing.measureText(text).width + spacing * characters(text).length
      );
    });
    var directory = node.querySelector('[data-path-part="directory"]'),
      filename = node.querySelector('[data-path-part="filename"]');
    if (directory && directory.textContent !== value.directory)
      directory.textContent = value.directory;
    if (filename && filename.textContent !== value.filename)
      filename.textContent = value.filename;
    node.dataset.pathElided = String(value.text !== plan.displayPath);
  }
  function schedule(node) {
    queue.add(node);
    if (frame) return;
    frame = root.requestAnimationFrame(function () {
      frame = 0;
      var nodes = Array.from(queue);
      queue.clear();
      nodes.forEach(fit);
    });
  }
  function nodes(host) {
    return !host || typeof host.querySelectorAll !== "function"
      ? []
      : (host.matches && host.matches("[data-path-display]")
          ? [host]
          : []
        ).concat(Array.from(host.querySelectorAll("[data-path-display]")));
  }
  function refresh(host, options) {
    var scope =
      options && Array.isArray(options.peers) ? context(options) : null;
    nodes(host || (document && document.body)).forEach(function (node) {
      if (scope) {
        var prior;
        try {
          prior = JSON.parse(node.dataset.pathDisplay);
        } catch (_) {
          return;
        }
        var next = scope.describe({
          path: prior.fullPath,
          displayPath: prior.basePath || prior.displayPath,
        });
        node.dataset.pathDisplay = JSON.stringify(next);
        node.setAttribute("aria-label", next.displayPath);
      }
      if (observer && node.isConnected && !observed.has(node)) {
        observed.add(node);
        observer.observe(node);
      }
      fit(node);
    });
  }
  function boot() {
    if (
      !document ||
      !document.body ||
      !root.ResizeObserver ||
      !root.MutationObserver ||
      observer
    )
      return;
    observer = new root.ResizeObserver(function (records) {
      records.forEach(function (record) {
        schedule(record.target);
      });
    });
    mutations = new root.MutationObserver(function (records) {
      records.forEach(function (record) {
        Array.from(record.removedNodes).forEach(function (host) {
          nodes(host).forEach(function (node) {
            if (!node.isConnected) {
              observer.unobserve(node);
              observed.delete(node);
              queue.delete(node);
            }
          });
        });
        Array.from(record.addedNodes).forEach(function (host) {
          refresh(host);
        });
      });
    });
    mutations.observe(document.body, { childList: true, subtree: true });
    refresh(document.body);
    if (document.fonts && document.fonts.ready)
      document.fonts.ready.then(function () {
        refresh(document.body);
      });
  }
  if (document) {
    boot();
    if (document.addEventListener)
      document.addEventListener("DOMContentLoaded", boot, { once: true });
  }
  return Object.freeze({
    context: context,
    relative: relative,
    format: format,
    create: function (options) {
      return context(options).create(options);
    },
    refresh: refresh,
  });
});
