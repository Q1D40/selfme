import AppKit
import ApplicationServices
import Darwin
import ScreenCaptureKit

private typealias Object = [String: Any]

private func isSelfMe(_ identifier: String?) -> Bool {
  identifier == "ai.selfme.desktop" || identifier == "ai.selfme.desktop.dev"
}

private struct ControlFailure: Error {
  var code: String
  var message: String
  init(_ code: String, _ message: String) {
    self.code = code
    self.message = message
  }
}

private func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

private func axRect(_ element: AXUIElement) -> CGRect? {
  guard let position = attribute(element, kAXPositionAttribute),
    let size = attribute(element, kAXSizeAttribute),
    CFGetTypeID(position) == AXValueGetTypeID(), CFGetTypeID(size) == AXValueGetTypeID()
  else { return nil }
  var origin = CGPoint.zero
  var dimensions = CGSize.zero
  guard AXValueGetValue(position as! AXValue, .cgPoint, &origin),
    AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
    dimensions.width > 0, dimensions.height > 0
  else { return nil }
  return CGRect(origin: origin, size: dimensions)
}

private func findElement(_ path: [Int], in window: AXUIElement) -> AXUIElement? {
  var element = window
  for index in path {
    guard let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement],
      children.indices.contains(index)
    else { return nil }
    element = children[index]
  }
  return element
}

private func payloadRect(_ rect: CGRect) -> Object {
  [
    "x": Double(rect.minX), "y": Double(rect.minY),
    "width": Double(rect.width), "height": Double(rect.height),
  ]
}

private func decodeRect(_ value: Any?) -> CGRect? {
  guard let value = value as? Object, let x = value["x"] as? Double, let y = value["y"] as? Double,
    let width = value["width"] as? Double, let height = value["height"] as? Double,
    width > 0, height > 0
  else { return nil }
  return CGRect(x: x, y: y, width: width, height: height)
}

private func matchesRect(_ a: CGRect, _ b: CGRect, tolerance: CGFloat = 2) -> Bool {
  abs(a.minX - b.minX) <= tolerance && abs(a.minY - b.minY) <= tolerance
    && abs(a.width - b.width) <= tolerance && abs(a.height - b.height) <= tolerance
}

private func windowRecord(id: CGWindowID, pid: pid_t) -> Object? {
  let records = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [Object]
  return records?.first {
    ($0[kCGWindowNumber as String] as? UInt32) == id
      && ($0[kCGWindowOwnerPID as String] as? Int32) == pid
  }
}

private func processInstance(_ pid: pid_t) -> String? {
  var info = proc_bsdinfo()
  let size = Int32(MemoryLayout<proc_bsdinfo>.size)
  if proc_pidinfo(pid, PROC_PIDTBSDINFO, 0, &info, size) == size, info.pbi_start_tvsec > 0 {
    return "\(info.pbi_start_tvsec):\(info.pbi_start_tvusec)"
  }
  return NSRunningApplication(processIdentifier: pid)?.launchDate.map {
    String($0.timeIntervalSince1970)
  }
}

// Only compare event counts while the granted window has focus. No event tap,
// keystroke content, or additional Input Monitoring permission is involved.
private func hoverInputStamp() -> String {
  let keys = CGEventSource.counterForEventType(.combinedSessionState, eventType: .keyDown)
  let left = CGEventSource.counterForEventType(.combinedSessionState, eventType: .leftMouseDown)
  let right = CGEventSource.counterForEventType(.combinedSessionState, eventType: .rightMouseDown)
  return "\(keys):\(left):\(right)"
}

private func describe(_ element: AXUIElement, path: [Int], window: CGRect) -> Object {
  let role = attribute(element, kAXRoleAttribute) as? String ?? "AXUnknown"
  let subrole = attribute(element, kAXSubroleAttribute) as? String
  let protected = role == "AXSecureTextField" || subrole == "AXSecureTextField"
  let name =
    [kAXTitleAttribute, kAXDescriptionAttribute, kAXIdentifierAttribute]
    .compactMap { attribute(element, $0) as? String }.first(where: { !$0.isEmpty }) ?? ""
  var actions: CFArray?
  AXUIElementCopyActionNames(element, &actions)
  var editable = DarwinBoolean(false)
  AXUIElementIsAttributeSettable(element, kAXValueAttribute as CFString, &editable)
  var value: Object = [
    "path": path, "name": String(name.prefix(200)), "role": role,
    "press": (actions as? [String] ?? []).contains(kAXPressAction),
    "editable": !protected && editable.boolValue, "protected": protected,
  ]
  if !protected, let text = attribute(element, kAXValueAttribute) as? String {
    value["value"] = String(text.prefix(200))
  }
  if let rect = axRect(element), window.intersects(rect) { value["bounds"] = payloadRect(rect) }
  return value
}

@MainActor
private struct Target {
  let pid: pid_t
  let id: CGWindowID
  let rect: CGRect
  let application: String
  let title: String
  let instance: String?
  let axApp: AXUIElement?
  let axWindow: AXUIElement?

  init(_ expected: Object, resolveAccessibility: Bool = true) throws {
    guard let rawID = expected["id"] as? String, let id = UInt32(rawID),
      let pid = expected["pid"] as? Int32,
      let record = windowRecord(id: id, pid: pid),
      let dict = record[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: dict as CFDictionary),
      rect.width > 0, rect.height > 0,
      let running = NSRunningApplication(processIdentifier: pid),
      !isSelfMe(running.bundleIdentifier)
    else { throw ControlFailure("window_closed", "目标窗口已关闭或不可用。") }
    self.id = id
    self.pid = pid
    self.rect = rect
    instance = processInstance(pid)
    if let prior = expected["instance"] as? String, prior != instance {
      throw ControlFailure("window_closed", "目标窗口已关闭或不可用。")
    }
    let currentTitle =
      record[kCGWindowName as String] as? String ?? expected["title"] as? String ?? ""
    title = currentTitle
    application = running.localizedName ?? expected["application"] as? String ?? ""
    if resolveAccessibility && AXIsProcessTrusted() {
      let ax = AXUIElementCreateApplication(pid)
      AXUIElementSetMessagingTimeout(ax, 0.35)
      axApp = ax
      let windows = attribute(ax, kAXWindowsAttribute) as? [AXUIElement] ?? []
      let boundsMatches = windows.filter { candidate in
        guard let bounds = axRect(candidate) else { return false }
        return matchesRect(rect, bounds, tolerance: 5)
      }
      // A browser may already have changed its tab title in AX while CG
      // still reports the previous one. A tie must never pick a sibling.
      let matching = boundsMatches.count <= 1 || currentTitle.isEmpty ? boundsMatches :
        boundsMatches.filter { (attribute($0, kAXTitleAttribute) as? String) == currentTitle }
      axWindow = matching.count == 1 ? matching.first : nil
    } else {
      axApp = nil
      axWindow = nil
    }
  }

  var label: Object {
    var value: Object = [
      "id": String(id), "pid": pid, "application": application, "title": title,
      "bounds": payloadRect(rect),
    ]
    value["instance"] = instance
    return value
  }

  func hits(_ point: CGPoint) -> Bool {
    guard rect.contains(point), let main = NSScreen.screens.first else { return false }
    let cocoaPoint = NSPoint(x: point.x, y: main.frame.maxY - point.y)
    return NSWindow.windowNumber(at: cocoaPoint, belowWindowWithWindowNumber: 0) == Int(id)
  }

  func revealsPointer(at point: CGPoint) -> Bool {
    guard hits(point) else { return false }
    let radius: CGFloat = 16
    return [(radius, 0), (-radius, 0), (0, radius), (0, -radius)].allSatisfy { x, y in
      let sample = CGPoint(x: point.x + x, y: point.y + y)
      return !rect.contains(sample) || hits(sample)
    }
  }

  func actionable(at point: CGPoint) -> Bool {
    guard hits(point), let app = axApp, let window = axWindow else { return false }
    var result: AXUIElement?
    guard AXUIElementCopyElementAtPosition(app, Float(point.x), Float(point.y), &result) == .success,
      var node = result else { return false }
    var actionable = false
    for _ in 0..<16 {
      if CFEqual(node, window) { return actionable }
      if attribute(node, kAXEnabledAttribute) as? Bool == false { return false }
      let role = attribute(node, kAXRoleAttribute) as? String ?? ""
      if ["AXButton", "AXLink", "AXMenuItem", "AXPopUpButton", "AXCheckBox", "AXRadioButton",
        "AXTextField", "AXTextArea", "AXComboBox", "AXSlider", "AXSecureTextField"].contains(role) {
        actionable = true
      }
      guard let parent = attribute(node, kAXParentAttribute),
        CFGetTypeID(parent) == AXUIElementGetTypeID() else { return false }
      node = parent as! AXUIElement
    }
    return false
  }

  var focused: Bool {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == pid else { return false }
    if let axApp, let axWindow, let focus = attribute(axApp, kAXFocusedWindowAttribute) {
      return CFEqual(focus, axWindow)
    }
    return hits(CGPoint(x: rect.midX, y: rect.midY))
  }

  // Embedded browser controls sometimes expose the window only via AXParent.
  // Always require a positive match to the granted window, never just the app.
  func keyboardTarget(_ requested: AXUIElement?) -> AXUIElement? {
    guard let app = axApp, let window = axWindow,
      let value = attribute(app, kAXFocusedUIElementAttribute),
      CFGetTypeID(value) == AXUIElementGetTypeID()
    else { return nil }
    let field = value as! AXUIElement
    guard requested.map({ CFEqual(field, $0) }) ?? true else { return nil }
    var node = field
    for _ in 0..<16 {
      var owner: pid_t = 0
      guard AXUIElementGetPid(node, &owner) == .success, owner == pid else { return nil }
      if CFEqual(node, window) { return field }
      if let containing = attribute(node, kAXWindowAttribute) {
        return CFEqual(containing, window) ? field : nil
      }
      guard let parent = attribute(node, kAXParentAttribute),
        CFGetTypeID(parent) == AXUIElementGetTypeID()
      else { return nil }
      node = parent as! AXUIElement
    }
    return nil
  }

  // A freshly opened browser can have a focused window but no focused child.
  // Only the two window-level shortcuts are meaningful in that state. Text
  // and every control-specific keystroke still require the exact AX field.
  func browserWindowShortcut(_ action: Object) -> Bool {
    guard action["kind"] as? String == "key",
      action["modifiers"] as? [String] == ["meta"],
      let key = action["key"] as? String, ["l", "t"].contains(key.lowercased()),
      let bundle = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier,
      ["com.google.Chrome", "com.microsoft.edgemac"].contains(bundle),
      let app = axApp, let window = axWindow, focused,
      let current = attribute(app, kAXFocusedWindowAttribute), CFEqual(current, window)
    else { return false }
    var child: CFTypeRef?
    return AXUIElementCopyAttributeValue(app, kAXFocusedUIElementAttribute as CFString, &child) == .noValue
  }

  func controls() -> [Object] {
    guard let axWindow else { return [] }
    var queue: [(AXUIElement, [Int])] = [(axWindow, [])]
    var cursor = 0
    var results: [Object] = []
    while cursor < queue.count && results.count < 100 {
      let (node, path) = queue[cursor]
      cursor += 1
      if !path.isEmpty {
        let data = describe(node, path: path, window: rect)
        if data["protected"] as? Bool == true || data["press"] as? Bool == true
          || data["editable"] as? Bool == true || !(data["name"] as? String ?? "").isEmpty
          || data["value"] != nil
        {
          results.append(data)
        }
      }
      if path.count < 12, let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
        for (index, child) in children.prefix(max(0, 240 - queue.count)).enumerated() {
          queue.append((child, path + [index]))
        }
      }
    }
    return results
  }
}

private func applicationPath(_ url: URL) -> String {
  guard let resolved = url.withUnsafeFileSystemRepresentation({ pointer in
    pointer.flatMap { realpath($0, nil) }
  }) else { return url.standardizedFileURL.path }
  defer { free(resolved) }
  return String(cString: resolved)
}

private func applicationNameWords(_ name: String) -> [Substring] {
  name.precomposedStringWithCompatibilityMapping.lowercased()
    .split { !$0.isLetter && !$0.isNumber }
}

private func matchesApplicationShortName(_ name: String, _ shortName: String) -> Bool {
  let words = applicationNameWords(name)
  for start in words.indices {
    var phrase = ""
    for word in words[start...] {
      phrase += word
      if phrase == shortName { return true }
      if !shortName.hasPrefix(phrase) { break }
    }
  }
  var initials = ""
  for (index, word) in words.enumerated() {
    if let first = word.first { initials.append(first) }
    if index > 0, initials + words.dropFirst(index + 1).joined() == shortName { return true }
  }
  return false
}

@MainActor
private func applications(named query: String) -> [(id: String, name: String, url: URL, version: String?)] {
  guard !query.isEmpty else { return [] }
  let workspace = NSWorkspace.shared
  let shortName = query.contains { "/\\:!".contains($0) } ? "" : applicationNameWords(query).joined()
  var exact: [String: (String, String, URL, String?)] = [:]
  var abbreviated = exact
  func add(_ candidate: URL, selectedByPath: Bool = false) {
    let url = URL(fileURLWithPath: applicationPath(candidate), isDirectory: true)
    guard url.pathExtension.lowercased() == "app", let bundle = Bundle(url: url),
      let id = bundle.bundleIdentifier, !isSelfMe(id)
    else { return }
    let filename = url.deletingPathExtension().lastPathComponent
    let bundleName = bundle.object(forInfoDictionaryKey: "CFBundleName") as? String
    let name = (bundle.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String) ?? bundleName ?? filename
    let names = [name, bundleName ?? filename, filename]
    let exactMatch = selectedByPath || ([id] + names).contains { $0.caseInsensitiveCompare(query) == .orderedSame }
    guard exactMatch || (shortName.count >= 2 && names.contains { matchesApplicationShortName($0, shortName) }) else { return }
    let version = (bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String)
      ?? (bundle.object(forInfoDictionaryKey: "CFBundleVersion") as? String)
    let match = (id, name, url, version)
    if exactMatch { exact[url.path] = match }
    else { abbreviated[url.path] = match }
  }
  if query.hasPrefix("/") {
    add(URL(fileURLWithPath: query), selectedByPath: true)
    return Array(exact.values)
  }
  if let selected = workspace.urlForApplication(withBundleIdentifier: query) { add(selected) }
  for app in workspace.runningApplications where app.activationPolicy == .regular {
    if let url = app.bundleURL { add(url) }
  }
  let roots = ["/Applications", "/System/Applications", NSHomeDirectory() + "/Applications"]
  for root in roots {
    guard let files = FileManager.default.enumerator(
      at: URL(fileURLWithPath: root), includingPropertiesForKeys: [.isPackageKey],
      options: [.skipsHiddenFiles, .skipsPackageDescendants]
    ) else { continue }
    for case let url as URL in files { add(url) }
  }
  let matches = exact.isEmpty ? abbreviated : exact
  return matches.keys.sorted().compactMap { matches[$0] }
}

@MainActor
private func runningApplications(id: String, path: String?, process: Object? = nil) -> [NSRunningApplication] {
  guard !id.isEmpty, !isSelfMe(id) else { return [] }
  return NSRunningApplication.runningApplications(withBundleIdentifier: id).filter { app in
    if app.isTerminated { return false }
    if let process {
      return process["pid"] as? pid_t == app.processIdentifier
        && (process["instance"] as? String).map { $0 == processInstance(app.processIdentifier) } == true
    }
    return path.map { app.bundleURL.map(applicationPath) == $0 } ?? true
  }
}

private func applicationProcess(_ app: NSRunningApplication) -> Object? {
  guard !app.isTerminated, let instance = processInstance(app.processIdentifier) else { return nil }
  return ["pid": app.processIdentifier, "instance": instance]
}

@MainActor
private func applicationState(_ apps: [NSRunningApplication]) -> Object {
  let pids = Set(apps.map(\.processIdentifier))
  let windows = pids.isEmpty ? [] :
    CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [Object] ?? []
  let ready = windows.contains { record in
    guard let pid = record[kCGWindowOwnerPID as String] as? pid_t, pids.contains(pid),
      (record[kCGWindowLayer as String] as? Int) == 0,
      let bounds = record[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary)
    else { return false }
    return rect.width >= 64 && rect.height >= 48
  }
  var state: Object = ["running": !apps.isEmpty, "windowReady": ready]
  if apps.count == 1 { state["process"] = applicationProcess(apps[0]) }
  return state
}

@MainActor
private func closeWindow(_ target: Target, expected: Object) async throws -> Object {
  guard AXIsProcessTrusted(), let window = target.axWindow else {
    throw ControlFailure("control_changed", "尚未确认目标窗口的关闭控件。请重新观察。")
  }
  guard let old = decodeRect(expected["bounds"]), matchesRect(old, target.rect) else {
    throw ControlFailure("window_changed", "目标窗口的位置已变化，请重新观察。")
  }
  guard let button = attribute(window, kAXCloseButtonAttribute),
    CFGetTypeID(button) == AXUIElementGetTypeID(),
    AXUIElementPerformAction(button as! AXUIElement, kAXPressAction as CFString) == .success
  else { throw ControlFailure("input", "目标窗口没有接受关闭请求。") }
  for _ in 0..<12 {
    if windowRecord(id: target.id, pid: target.pid) == nil { return ["closed": true] }
    try await Task.sleep(for: .milliseconds(55))
  }
  return ["closed": false]
}

@MainActor
private func list(_ request: Object) async throws -> [Object] {
  guard CGPreflightScreenCaptureAccess() else { throw ControlFailure("permission", "请先授予屏幕录制权限。") }
  let application = request["application"] as? String ?? ""
  guard !application.isEmpty else { return [] }
  let title = request["title"] as? String
  let id = request["applicationId"] as? String
  let path = request["path"] as? String
  let process = request["process"] as? Object
  let allowedPids = id.map { Set(runningApplications(id: $0, path: path, process: process).map(\.processIdentifier)) }
  // The on-screen-only catalog can omit a completely covered window even
  // when WindowServer still considers it on the current desktop.
  let content = try await SCShareableContent.excludingDesktopWindows(
    true, onScreenWindowsOnly: false)
  return content.windows.filter { window in
    guard let app = window.owningApplication,
      !isSelfMe(app.bundleIdentifier),
      window.windowLayer == 0, window.isOnScreen, window.frame.width >= 64,
      window.frame.height >= 48
    else { return false }
    // Chromium publishes toolbar and tab-strip surfaces at layer zero too.
    // Do not offer a transient strip as an independent browser window.
    if ["com.google.Chrome", "com.microsoft.edgemac"].contains(app.bundleIdentifier),
      window.frame.height < 120 || window.frame.width < 160 { return false }
    let running = NSRunningApplication(processIdentifier: app.processID)
    let names = [
      app.applicationName, app.bundleIdentifier, running?.localizedName ?? "",
      running?.executableURL?.lastPathComponent ?? "",
      running?.bundleURL?.deletingPathExtension().lastPathComponent ?? "",
    ]
    return (allowedPids.map { $0.contains(app.processID) }
      ?? names.contains { $0.caseInsensitiveCompare(application) == .orderedSame })
      && (title.map { (window.title ?? "").localizedCaseInsensitiveContains($0) } ?? true)
  }.prefix(12).compactMap { window in
    guard let app = window.owningApplication else { return nil }
    var value: Object = [
      "id": String(window.windowID), "pid": app.processID, "title": window.title ?? "",
      "application": NSRunningApplication(processIdentifier: app.processID)?.localizedName ?? app.applicationName, "bounds": payloadRect(window.frame),
    ]
    value["instance"] = processInstance(app.processID)
    return value
  }
}

@MainActor
private func observe(_ original: Target, screenshot: Bool) async throws -> Object {
  // WindowServer and ScreenCaptureKit can publish different snapshots
  // during launch, resizing or a Space transition. Never retry an input.
  for delay in [0, 90, 210, 400] {
    if delay > 0 { try await Task.sleep(for: .milliseconds(delay)) }
    let target = delay == 0 ? original : try Target(original.label)
    do { return try await stableObservation(target, screenshot: screenshot) }
    catch let failure as ControlFailure where failure.code == "window_changed" { continue }
  }
  throw ControlFailure("window_unstable", "暂时无法确认所选窗口。请将它显示在桌面上，等窗口稳定后继续。")
}

@MainActor
private func stableObservation(_ target: Target, screenshot: Bool) async throws -> Object {
  guard CGPreflightScreenCaptureAccess() else { throw ControlFailure("permission", "请先授予屏幕录制权限。") }
  var result: Object = ["window": target.label, "elements": target.controls()]
  if screenshot {
    let content = try await SCShareableContent.excludingDesktopWindows(
      true, onScreenWindowsOnly: false)
    guard
      let window = content.windows.first(where: {
        $0.windowID == target.id && $0.owningApplication?.processID == target.pid && $0.isOnScreen
      }),
      matchesRect(window.frame, target.rect)
    else { throw ControlFailure("window_changed", "目标窗口的位置已变化，请重新观察。") }
    let filter = SCContentFilter(desktopIndependentWindow: window)
    let options = SCStreamConfiguration()
    let scale = min(
      CGFloat(filter.pointPixelScale), 1280 / max(target.rect.width, target.rect.height))
    options.width = max(1, Int(target.rect.width * scale))
    options.height = max(1, Int(target.rect.height * scale))
    options.showsCursor = false
    options.ignoreShadowsSingleWindow = true
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: filter, configuration: options)
    guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:]),
      png.count <= 3 * 1024 * 1024
    else { throw ControlFailure("capture", "目标窗口没有返回可读取的画面。") }
    result["png"] = png.base64EncodedString()
    result["width"] = image.width
    result["height"] = image.height
  }
  let latest = try Target(target.label, resolveAccessibility: false)
  guard matchesRect(latest.rect, target.rect) else {
    throw ControlFailure("window_changed", "目标窗口的位置已变化，请重新观察。")
  }
  return result
}

private func keyCode(_ key: String) -> CGKeyCode? {
  let positions: [String: CGKeyCode] = [
    "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11,
    "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21,
    "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29, "o": 31, "u": 32, "i": 34, "p": 35,
    "enter": 36, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, "tab": 48, "space": 49,
    "backspace": 51, "escape": 53, "home": 115, "pageup": 116, "delete": 117, "end": 119,
    "pagedown": 121, "arrowleft": 123, "arrowright": 124, "arrowdown": 125, "arrowup": 126,
  ]
  return positions[key.lowercased()]
}

@MainActor
private func perform(_ target: Target, _ request: Object) async throws -> Object {
  guard AXIsProcessTrusted() else {
    throw ControlFailure("permission", "请先授予辅助功能权限。")
  }
  guard let expected = request["window"] as? Object, let oldRect = decodeRect(expected["bounds"]),
    let action = request["action"] as? Object,
    let kind = action["kind"] as? String
  else { throw ControlFailure("window_changed", "目标窗口的位置已变化，请重新观察。") }
  let requireControlPress = request["requireControlPress"] as? Bool == true
  // A timed control press can follow the same window's translation. Layout changes still require a new observation.
  let dx = requireControlPress ? oldRect.minX - target.rect.minX : 0
  let dy = requireControlPress ? oldRect.minY - target.rect.minY : 0
  guard matchesRect(target.rect.offsetBy(dx: dx, dy: dy), oldRect) else {
    throw ControlFailure("window_changed", "目标窗口的位置已变化，请重新观察。")
  }
  var element: AXUIElement?
  if let known = request["element"] as? Object {
    guard let path = known["path"] as? [Int], let root = target.axWindow,
      let found = findElement(path, in: root)
    else { throw ControlFailure("control_changed", "控件已变化，请重新观察。") }
    let latest = describe(found, path: path, window: target.rect)
    let previousBounds = decodeRect(known["bounds"])
    let currentBounds = decodeRect(latest["bounds"])
    let sameBounds =
      previousBounds.map { previous in
        currentBounds.map { matchesRect(previous, $0.offsetBy(dx: dx, dy: dy)) } ?? false
      } ?? (currentBounds == nil)
    guard known["protected"] as? Bool != true, latest["protected"] as? Bool != true
    else { throw ControlFailure("protected", "请接手完成这个受保护的输入。") }
    guard (known["name"] as? String) == (latest["name"] as? String),
      (known["role"] as? String) == (latest["role"] as? String)
    else { throw ControlFailure("control_changed", "目标控件已变化，请重新观察。") }
    guard sameBounds else { throw ControlFailure("control_moved", "控件位置已变化，请重新观察。") }
    guard (known["value"] as? String) == (latest["value"] as? String)
    else { throw ControlFailure("control_value_changed", "控件内容已变化，请重新观察。") }
    element = found
    var indicator: Object = currentBounds.map { bounds -> Object in
      let point = CGPoint(x: bounds.midX, y: bounds.midY)
      return ["point": ["x": point.x, "y": point.y],
        "pointerVisible": target.revealsPointer(at: point)]
    } ?? [:]
    if kind == "click", latest["press"] as? Bool == true {
      if requireControlPress && currentBounds == nil {
        throw ControlFailure("control_changed", "目标控件已变化，请重新观察。")
      }
      guard AXUIElementPerformAction(found, kAXPressAction as CFString) == .success
      else { throw ControlFailure("input", "目标控件没有接受点击。") }
      if requireControlPress && target.focused { indicator["inputStamp"] = hoverInputStamp() }
      return indicator
    }
    if kind == "type", latest["editable"] as? Bool == true, let text = action["text"] as? String {
      guard
        AXUIElementSetAttributeValue(found, kAXValueAttribute as CFString, text as CFString)
          == .success
      else { throw ControlFailure("input", "目标控件没有接受文字。") }
      guard (attribute(found, kAXValueAttribute) as? String) == text else {
        throw ControlFailure("input_unverified", "文字已提交给目标控件，但未能核对结果。请重新观察。")
      }
      var result = indicator
      result["verified"] = true
      return result
    }
  }

  guard !requireControlPress else {
    throw ControlFailure("control_changed", "目标控件已变化，请重新观察。")
  }
  guard request["inputMode"] as? String == "foreground" else {
    throw ControlFailure("foreground_required", "这一步需要切到目标窗口，使用系统鼠标或键盘。")
  }
  guard CGPreflightPostEventAccess() else {
    throw ControlFailure("permission", "请先授予辅助功能权限。")
  }
  guard target.focused else { throw ControlFailure("focus_changed", "目标窗口已失焦。") }
  if kind == "type" || kind == "key" {
    // Wait for a click or activation to settle, without replaying input.
    var candidate = target.keyboardTarget(element)
    for _ in 0..<5 {
      if candidate != nil { break }
      try await Task.sleep(for: .milliseconds(55))
      guard target.focused else { throw ControlFailure("focus_changed", "目标窗口已失焦。") }
      candidate = target.keyboardTarget(element)
    }
    if let focused = candidate {
      let focusEntry = describe(focused, path: [], window: target.rect)
      guard focusEntry["protected"] as? Bool != true
      else { throw ControlFailure("protected", "请接手完成这个受保护的输入。") }
      if kind == "type", focusEntry["editable"] as? Bool != true,
        !["AXTextField", "AXTextArea", "AXComboBox"].contains(focusEntry["role"] as? String ?? "")
      {
        throw ControlFailure("input_focus", "尚未确认目标窗口的键盘输入位置。请重新观察。")
      }
    } else if element != nil || !target.browserWindowShortcut(action) {
      throw ControlFailure("input_focus", "尚未确认目标窗口的键盘输入位置。请重新观察。")
    }
    let code = kind == "type" ? 0 : (action["key"] as? String).flatMap(keyCode)
    guard let code,
      let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    else { throw ControlFailure("key", "当前按键不可用。") }
    if kind == "type", let text = action["text"] as? String {
      Array(text.utf16).withUnsafeBufferPointer { buffer in
        down.keyboardSetUnicodeString(stringLength: buffer.count, unicodeString: buffer.baseAddress)
      }
    } else {
      let known: [String: CGEventFlags] = [
        "shift": .maskShift, "control": .maskControl, "alt": .maskAlternate, "meta": .maskCommand,
      ]
      let flags = (action["modifiers"] as? [String] ?? []).reduce(CGEventFlags()) {
        $0.union(known[$1] ?? [])
      }
      down.flags = flags
      up.flags = flags
    }
    guard target.focused else { throw ControlFailure("focus_changed", "目标窗口已失焦。") }
    let sameFocus = candidate.map { target.keyboardTarget($0) != nil }
      ?? target.browserWindowShortcut(action)
    guard sameFocus else {
      throw ControlFailure("input_focus", "尚未确认目标窗口的键盘输入位置。请重新观察。")
    }
    down.postToPid(target.pid)
    up.postToPid(target.pid)
    return [:]
  }

  func position(_ value: Any?) -> CGPoint? {
    guard let point = value as? Object, let x = point["x"] as? Double, let y = point["y"] as? Double
    else { return nil }
    return CGPoint(
      x: target.rect.minX + x * (target.rect.width - 1),
      y: target.rect.minY + y * (target.rect.height - 1))
  }
  let center = element.flatMap(axRect).map { CGPoint(x: $0.midX, y: $0.midY) }
  guard let point = center ?? position(action["point"]), target.hits(point), target.focused
  else { throw ControlFailure("focus_changed", "目标位置被遮挡或窗口已失焦。") }
  func mouse(_ eventType: CGEventType, _ location: CGPoint, scoped: Bool = false) throws {
    guard
      let event = CGEvent(
        mouseEventSource: nil, mouseType: eventType, mouseCursorPosition: location,
        mouseButton: .left)
    else { throw ControlFailure("input", "鼠标操作未能发送。") }
    event.setIntegerValueField(.mouseEventClickState, value: 1)
    if scoped { event.postToPid(target.pid) } else { event.post(tap: .cghidEventTap) }
  }
  var end = point
  switch kind {
  case "move": try mouse(.mouseMoved, point)
  case "click":
    try mouse(.leftMouseDown, point)
    try mouse(.leftMouseUp, point)
  case "scroll":
    guard
      let event = CGEvent(
        scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2,
        wheel1: action["deltaY"] as? Int32 ?? 0, wheel2: action["deltaX"] as? Int32 ?? 0, wheel3: 0)
    else { throw ControlFailure("input", "滚动未能发送。") }
    event.location = point
    event.post(tap: .cghidEventTap)
  case "drag":
    guard let destination = position(action["destination"]), target.hits(destination)
    else { throw ControlFailure("focus_changed", "拖拽目标不在当前窗口内。") }
    try mouse(.leftMouseDown, point)
    defer { try? mouse(.leftMouseUp, end, scoped: !target.focused || !target.hits(end)) }
    for step in 1...6 {
      try await Task.sleep(for: .milliseconds(20))
      let fraction = CGFloat(step) / 6
      let next = CGPoint(
        x: point.x + (destination.x - point.x) * fraction,
        y: point.y + (destination.y - point.y) * fraction)
      guard target.focused && target.hits(next) else {
        throw ControlFailure("focus_changed", "拖拽已停在目标窗口内。")
      }
      try mouse(.leftMouseDragged, next)
      end = next
    }
  default: throw ControlFailure("action", "当前桌面操作不可用。")
  }
  var result: Object = ["point": ["x": end.x, "y": end.y], "pointerVisible": target.revealsPointer(at: end)]
  if kind == "move", action["durationMs"] != nil { result["inputStamp"] = hoverInputStamp() }
  return result
}

@main
private struct ComputerUse {
  @MainActor private static var resolved: [String: URL] = [:]
  @MainActor static func main() async {
    // Keep the Cocoa run loop available while waiting for input from the host.
    let lines = AsyncStream<String> { source in
      DispatchQueue.global().async {
        while let line = readLine() { source.yield(line) }
        source.finish()
      }
    }
    for await line in lines {
      guard let request = (try? JSONSerialization.jsonObject(with: Data(line.utf8))) as? Object,
        let id = request["id"] as? String
      else { continue }
      var reply: Object = ["id": id]
      do {
        reply["value"] = try await handle(request)
        reply["ok"] = true
      } catch let error as ControlFailure {
        reply["ok"] = false
        reply["code"] = error.code
        reply["error"] = error.message
      } catch {
        reply["ok"] = false
        reply["error"] = "macOS 没能完成这项窗口操作。"
      }
      if let data = try? JSONSerialization.data(withJSONObject: reply) {
        FileHandle.standardOutput.write(data + Data("\n".utf8))
      }
    }
  }

  @MainActor private static func handle(_ request: Object) async throws -> Any {
    let operation = request["operation"] as? String
    if operation == "permissions" {
      return [
        "screen": CGPreflightScreenCaptureAccess(),
        "input": AXIsProcessTrusted() && CGPreflightPostEventAccess(),
      ]
    }
    if operation == "resetPermission" {
      // Resolve the containing signed app from the installed helper. Never
      // accept a service name or a bundle identifier from a renderer or CLI.
      let helper = URL(fileURLWithPath: CommandLine.arguments[0]).resolvingSymlinksInPath()
      let root = (0..<4).reduce(helper) { url, _ in url.deletingLastPathComponent() }
      guard root.pathExtension == "app",
        helper.path == root.appendingPathComponent("Contents/Resources/computer-use/SelfMeComputerUse").path,
        let identifier = Bundle(url: root)?.bundleIdentifier, isSelfMe(identifier)
      else { return false }
      let service: String
      switch request["permission"] as? String {
      case "screen":
        if CGPreflightScreenCaptureAccess() { return true }
        service = "ScreenCapture"
      case "input":
        // Never remove working Accessibility access when only posting
        // events still needs approval. requestPermission handles that step.
        if AXIsProcessTrusted() { return true }
        service = "Accessibility"
      default:
        throw ControlFailure("permission", "当前系统无法打开这项权限设置。")
      }
      let reset = Process()
      reset.executableURL = URL(fileURLWithPath: "/usr/bin/tccutil")
      reset.arguments = ["reset", service, identifier]
      reset.standardOutput = FileHandle.nullDevice
      reset.standardError = FileHandle.nullDevice
      reset.standardInput = FileHandle.nullDevice
      do {
        try reset.run()
        reset.waitUntilExit()
        if reset.terminationStatus == 0 { return true }
      } catch { /* A fresh permission request may still work. */ }
      return false
    }
    if operation == "requestPermission" {
      switch request["permission"] as? String {
      case "screen":
        return CGPreflightScreenCaptureAccess() || CGRequestScreenCaptureAccess()
      case "input":
        if !AXIsProcessTrusted() {
          let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
          return AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
        }
        return CGPreflightPostEventAccess() || CGRequestPostEventAccess()
      default:
        throw ControlFailure("permission", "当前系统无法打开这项权限设置。")
      }
    }
    if operation == "list" { return try await list(request) }
    if operation == "find" {
      let matches = applications(named: request["application"] as? String ?? "")
      if resolved.count >= 128 { resolved.removeAll() }
      return matches.map { app in
        let token = UUID().uuidString
        resolved[token] = app.url
        var value: Object = [
          "id": app.id, "name": app.name, "resolution": token, "path": app.url.path,
          "running": !runningApplications(id: app.id, path: app.url.path).isEmpty,
        ]
        value["version"] = app.version
        return value
      }
    }
    if operation == "applicationState" || operation == "stopApplication" {
      let id = request["applicationId"] as? String ?? ""
      let path = request["path"] as? String
      let process = request["process"] as? Object
      let apps = runningApplications(id: id, path: path, process: process)
      if operation == "applicationState" { return applicationState(apps) }
      guard process != nil else { throw ControlFailure("application_scope", "缺少已确认的应用进程。") }
      let requested = apps.first?.terminate() ?? false
      if requested, let app = apps.first {
        for _ in 0..<16 {
          if app.isTerminated { break }
          try await Task.sleep(for: .milliseconds(100))
        }
      }
      var state = applicationState(runningApplications(id: id, path: path, process: process))
      state["requested"] = requested
      return state
    }
    if operation == "launch" {
      guard let id = request["applicationId"] as? String, !isSelfMe(id),
        let token = request["resolution"] as? String,
        let url = resolved.removeValue(forKey: token),
        (request["path"] as? String).map({ $0 == url.path }) ?? true,
        url.pathExtension.lowercased() == "app", Bundle(url: url)?.bundleIdentifier == id
      else { throw ControlFailure("application", "未找到刚才确认的应用。") }
      let configuration = NSWorkspace.OpenConfiguration()
      // Reopening is requested only after "Allow opening and control".
      // Discovery, status checks and startApplication don't bring apps forward.
      let reopen = request["reopen"] as? Bool == true
      configuration.activates = reopen
      configuration.allowsRunningApplicationSubstitution = false
      let existing = runningApplications(id: id, path: url.path)
      if !existing.isEmpty && !reopen {
        var result: Object = ["launched": true, "disposition": "reused"]
        if existing.count == 1 { result["process"] = applicationProcess(existing[0]) }
        return result
      }
      configuration.createsNewApplicationInstance = existing.isEmpty
      let app = try await NSWorkspace.shared.openApplication(at: url, configuration: configuration)
      guard app.bundleIdentifier == id, app.bundleURL.map(applicationPath) == url.path else {
        throw ControlFailure("application", "系统未确认打开所选应用。")
      }
      if reopen && !existing.isEmpty {
        if app.isHidden { _ = app.unhide() }
        _ = app.activate()
        // Don't unminimize an arbitrary window when there are multiple choices.
        if AXIsProcessTrusted() {
          let ax = AXUIElementCreateApplication(app.processIdentifier)
          AXUIElementSetMessagingTimeout(ax, 0.35)
          if let windows = attribute(ax, kAXWindowsAttribute) as? [AXUIElement], windows.count == 1,
            let window = windows.first, attribute(window, kAXMinimizedAttribute) as? Bool == true
          {
            _ = AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
          }
        }
      }
      var result: Object = ["launched": true, "disposition": existing.isEmpty ? "started" : "reused"]
      result["process"] = applicationProcess(app)
      return result
    }
    guard let window = request["window"] as? Object else {
      throw ControlFailure("window", "未选择目标窗口。")
    }
    let backgroundState = operation == "state" && request["checkFocus"] as? Bool == false
    let target = try Target(window, resolveAccessibility: !backgroundState)
    switch operation {
    case "state":
      var state: Object = ["focused": !backgroundState && target.focused]
      if let pointer = request["pointer"] as? Object,
        let x = pointer["x"] as? Double, let y = pointer["y"] as? Double
      {
        let point = CGPoint(x: x, y: y)
        state["pointerVisible"] = target.revealsPointer(at: point)
        if request["trackPointer"] as? Bool == true {
          var matches = false
          let sameWindow = decodeRect(window["bounds"]).map { matchesRect($0, target.rect) } ?? false
          state["targetChanged"] = !sameWindow
          if let cursor = CGEvent(source: nil)?.location, sameWindow,
            state["focused"] as? Bool == true
          {
            let stamp = hoverInputStamp()
            state["inputStamp"] = stamp
            if let previous = request["inputStamp"] as? String, previous != stamp {
              let before = previous.split(separator: ":")
              let after = stamp.split(separator: ":")
              if before.count == 3 {
                state["userIntervened"] = before[0] != after[0] || before[2] != after[2]
                  || (before[1] != after[1] && target.actionable(at: cursor))
              }
            }
            let stationary = abs(cursor.x - x) <= 2 && abs(cursor.y - y) <= 2
            matches = target.hits(cursor) && stationary
            if let known = request["element"] as? Object {
              if let path = known["path"] as? [Int], let root = target.axWindow,
                let found = findElement(path, in: root)
              {
                let latest = describe(found, path: path, window: target.rect)
                let valid = latest["protected"] as? Bool != true
                  && (known["role"] as? String) == (latest["role"] as? String)
                  && (known["name"] as? String) == (latest["name"] as? String)
                let region = decodeRect(latest["bounds"])
                let stable = valid && region.map { rect in
                  decodeRect(known["bounds"]).map { matchesRect($0, rect) } ?? false
                } == true
                state["targetChanged"] = !stable
                let control = latest["press"] as? Bool == true || latest["editable"] as? Bool == true
                matches = stable && (stationary || control) && target.hits(cursor)
                  && region?.contains(cursor) == true
              } else {
                matches = false
                state["targetChanged"] = true
              }
            }
          }
          state["pointerAtTarget"] = matches
        }
      }
      return state
    case "focus":
      guard AXIsProcessTrusted() && CGPreflightPostEventAccess() else {
        throw ControlFailure("permission", "请先授予辅助功能权限。")
      }
      _ = NSRunningApplication(processIdentifier: target.pid)?.activate()
      if let window = target.axWindow {
        AXUIElementPerformAction(window, kAXRaiseAction as CFString)
      }
      for _ in 0..<14 {
        if target.focused { return ["focused": true] }
        try await Task.sleep(for: .milliseconds(50))
      }
      return ["focused": false]
    case "observe":
      return try await observe(target, screenshot: request["screenshot"] as? Bool == true)
    case "closeWindow": return try await closeWindow(target, expected: window)
    case "act": return try await perform(target, request)
    default: throw ControlFailure("operation", "当前电脑操作请求不可用。")
    }
  }
}
