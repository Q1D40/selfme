import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ScreenCaptureKit

// Foreground desktop path for Awaken only. It has no application resolver,
// process launch, shell, clipboard, or access to a CLI window grant.
@MainActor
enum AwakenDesktop {
  // Count hardware input only. Virtual keystrokes are sent to the session
  // downstream of this counter. Never read characters entered by the user.
  static func visualStamp() -> String {
    "v2:"
      + [CGEventType.keyDown, .leftMouseDown, .rightMouseDown, .leftMouseDragged].map {
        String(CGEventSource.counterForEventType(.hidSystemState, eventType: $0))
      }.joined(separator: ":")
  }
  static func holdingInput() -> Bool {
    AwakenHost.cancelled || CGEventSource.buttonState(.hidSystemState, button: .left)
      || CGEventSource.buttonState(.hidSystemState, button: .right)
      || !CGEventSource.flagsState(.combinedSessionState).intersection([
        .maskCommand, .maskControl, .maskAlternate, .maskShift,
      ]).isEmpty
  }
  // Observe only the Escape key state for the life of our dedicated helper.
  // Do not register a shortcut that would swallow Escape in other apps.
  // A full-screen Space can replace another window of the same process
  // with the same title, without a keyboard or mouse event.
  static var spaceObserver: NSObjectProtocol?
  static var spaceGeneration = 0
  static var spaceChangedAt: TimeInterval = -10
  static var escapeWatcher: DispatchSourceTimer?
  static var escapeDown = false
  static var lastEscape: TimeInterval = -2
  static func watchEscape() {
    if escapeWatcher != nil { return }
    spaceObserver = NSWorkspace.shared.notificationCenter.addObserver(
      forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main
    ) { _ in
      MainActor.assumeIsolated {
        spaceGeneration &+= 1
        spaceChangedAt = ProcessInfo.processInfo.systemUptime
        editorClick = nil
      }
    }
    let timer = DispatchSource.makeTimerSource(queue: .main)
    timer.schedule(deadline: .now(), repeating: .milliseconds(16))
    timer.setEventHandler {
      let down = CGEventSource.keyState(.hidSystemState, key: 53)
      defer { escapeDown = down }
      if down && !escapeDown {
        let now = ProcessInfo.processInfo.systemUptime
        if now - lastEscape < 1 {
          FileHandle.standardOutput.write(Data("{\"visualStop\":true}\n".utf8))
          lastEscape = -2
        } else {
          lastEscape = now
        }
      }
    }
    escapeWatcher = timer
    timer.resume()
  }
  static let system = AXUIElementCreateSystemWide()
  static func fail(_ code: String) -> ControlFailure { ControlFailure(code, "觉醒无法核对当前屏幕。") }
  static func element(_ owner: AXUIElement, _ key: String) -> AXUIElement? {
    guard let raw = attribute(owner, key), CFGetTypeID(raw) == AXUIElementGetTypeID() else {
      return nil
    }
    return (raw as! AXUIElement)
  }
  static func string(_ owner: AXUIElement, _ key: String) -> String {
    attribute(owner, key) as? String ?? ""
  }
  static func pid(_ e: AXUIElement?) -> pid_t {
    var result: pid_t = 0
    if let e { AXUIElementGetPid(e, &result) }
    return result
  }
  static func app(_ e: AXUIElement?) -> NSRunningApplication? {
    let owner = pid(e)
    return owner > 0 ? NSRunningApplication(processIdentifier: owner) : nil
  }
  static func sensitive(_ id: String, _ name: String, _ title: String = "") -> Bool {
    let lower = id.lowercased()
    if isSelfMe(id)
      || [
        "com.apple.terminal", "com.apple.securityagent", "com.apple.loginwindow",
        "com.apple.systempreferences", "com.apple.keychainaccess", "com.apple.passwords",
        "com.googlecode.iterm2", "com.apple.notificationcenterui",
        "com.apple.usernotificationcenter",
      ].contains(lower)
    {
      return true
    }
    let value = name + " " + title
    return value.range(
      of:
        #"(?i)password|bitwarden|keychain|1password|keepass|authenticator|system settings|private browsing|incognito|credential|钥匙串|系统设置|密码|验证码|无痕|隐身|安全性与隐私|身份验证"#,
      options: .regularExpression) != nil
      || name.range(
        of: #"(?i)^(selfme( dev)?|终端|terminal|iterm2?|warp|ghostty|alacritty|wezterm)$"#,
        options: .regularExpression) != nil
  }
  static func isSearch(_ a: NSRunningApplication?) -> Bool {
    let id = a?.bundleIdentifier?.lowercased() ?? ""
    return id == "com.apple.spotlight" || id == "com.apple.spotlightui"
      || id == "com.apple.systemuiserver" && a?.localizedName == "Spotlight"
  }
  // New macOS versions host Spotlight in a shared system process. Only
  // its focused Spotlight search field counts, never another assistant UI.
  static func spotlightField(_ field: AXUIElement?, _ owner: NSRunningApplication?) -> Bool {
    if isSearch(owner) { return true }
    guard let field, owner?.bundleIdentifier == "com.apple.campo",
      ["AXTextField", "AXSearchField", "AXComboBox"].contains(string(field, kAXRoleAttribute)),
      (attribute(field, kAXFocusedAttribute) as? Bool) == true,
      !secure(field)
    else { return false }
    return [
      kAXIdentifierAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXTitleAttribute,
    ].contains {
      string(field, $0).range(
        of: "Spotlight|聚焦搜索|聚焦搜尋", options: [.caseInsensitive, .regularExpression]) != nil
    }
  }
  static func secure(_ e: AXUIElement?) -> Bool {
    guard let e else { return false }
    return string(e, kAXSubroleAttribute) == "AXSecureTextField"
      || string(e, kAXRoleAttribute) == "AXSecureTextField"
  }
  struct Focus {
    var app: NSRunningApplication?
    var field: AXUIElement?
    var search: Bool
    var token: String
    var name: String
    var hidden: Bool
  }
  static func activeWindow(_ app: NSRunningApplication) -> AXUIElement? {
    let root = AXUIElementCreateApplication(app.processIdentifier)
    if let w = element(root, kAXFocusedWindowAttribute) { return w }
    guard app.isActive, let w = element(root, kAXMainWindowAttribute),
      pid(w) == app.processIdentifier,
      attribute(w, kAXMinimizedAttribute) as? Bool != true
    else { return nil }
    return w
  }

  // A sheet may outlive its parent editor or be replaced by
  // another document's question at exactly the same coordinates.
  static func modal(_ f: Focus, positions: Bool = false) -> (ref: String, buttons: [Object])? {
    guard !f.hidden, !f.search, let app = f.app, !isSelfMe(app.bundleIdentifier ?? ""),
      let win = activeWindow(app) else { return nil }
    let role = string(win, kAXRoleAttribute)
    let panel: AXUIElement
    if role == "AXSheet" || attribute(win, "AXModal") as? Bool == true
      || ["AXDialog", "AXSystemDialog", "AXAlert"].contains(string(win, kAXSubroleAttribute)) {
      panel = win
    } else if let sheet = (attribute(win, "AXSheets") as? [AXUIElement])?.first {
      panel = sheet
    } else { return nil }
    var id = Hasher()
    id.combine(app.processIdentifier)
    id.combine(CFHash(panel))
    id.combine(string(panel,kAXTitleAttribute))
    var buttons: [Object] = []
    for item in children(panel).prefix(24) {
      let r = string(item, kAXRoleAttribute)
      if r == "AXButton" || r == "AXStaticText" {
        id.combine(r)
        let title = label(item)
        id.combine(title)
        if positions, r == "AXButton", !title.isEmpty, pid(item) == app.processIdentifier,
          attribute(item, kAXEnabledAttribute) as? Bool != false, let box = axRect(item),
          !box.isEmpty, axRect(panel)?.contains(CGPoint(x:box.midX,y:box.midY)) == true {
          buttons.append(["label":title,"x":box.midX,"y":box.midY])
        }
      }
    }
    return (String(id.finalize()), buttons)
  }
  static func focus() -> Focus {
    let front =
      app(element(system, kAXFocusedApplicationAttribute))
      ?? NSWorkspace.shared.frontmostApplication
    let rawField =
      element(system, kAXFocusedUIElementAttribute)
      ?? front.flatMap {
        element(AXUIElementCreateApplication($0.processIdentifier), kAXFocusedUIElementAttribute)
      }
    var field = rawField
    // A web view may expose the generic container as system focus and
    // report the actual active descendant only on its own application.
    if let front, let rawField, pid(rawField) == front.processIdentifier, !secure(rawField),
      ["AXGroup", "AXWebArea", "AXScrollArea", "AXWindow", "AXUnknown"].contains(
        string(rawField, kAXRoleAttribute))
    {
      let root = AXUIElementCreateApplication(front.processIdentifier)
      for holder in [rawField, root] {
        if let current = element(holder, kAXFocusedUIElementAttribute),
          pid(current) == front.processIdentifier, secure(current) || editable(current)
        {
          field = current
          break
        }
      }
    }
    let focused = app(field)
    let search = spotlightField(field, focused)
    let active = search ? focused : front
    let name = active?.localizedName ?? "Desktop"
    let appID = active?.bundleIdentifier ?? ""
    let window = active.flatMap {
      element(AXUIElementCreateApplication($0.processIdentifier), kAXFocusedWindowAttribute)
    }
    let title = window.map { string($0, kAXTitleAttribute) } ?? ""
    // A click in the text HUD can transiently leave our app frontmost.
    // Its own windows are filtered from capture and never accept injected input.
    let ours = isSelfMe(appID)
    // An AX child can materialize while the pointer travels. The app and
    // window haven't changed if a missing child acquires the same owner.
    // Other-process focus remains a hard boundary, including system search.
    let owner = active?.processIdentifier ?? 0
    let fieldOwner = pid(field)
    let token = "\(owner):\(fieldOwner>0 ? fieldOwner : owner):\(title.hashValue):\(spaceGeneration):\(window.map { CFHash($0) } ?? 0)"
    return Focus(
      app: active, field: field, search: search, token: token,
      name: search ? "Spotlight" : (ours ? "Desktop" : name),
      hidden: secure(field)
        || (!ours && (sensitive(appID, name, title) || (appID == "com.apple.campo" && !search))))
  }
  // Resolve only icons actually visible at the corresponding screen pixels.
  // These hints never include a path or a list of installed applications.
  static func launchers(_ bounds: CGRect, width: Int, height: Int) -> [Object] {
    guard
      let dock = NSRunningApplication.runningApplications(withBundleIdentifier: "com.apple.dock")
        .first
    else { return [] }
    let a = AXUIElementCreateApplication(dock.processIdentifier)
    AXUIElementSetMessagingTimeout(a, 0.1)
    guard let bar = (attribute(a, kAXChildrenAttribute) as? [AXUIElement])?.first,
      let children = attribute(bar, kAXChildrenAttribute) as? [AXUIElement]
    else { return [] }
    var out = [Object]()
    for icon in children.prefix(76) {
      guard string(icon, kAXSubroleAttribute) == "AXApplicationDockItem", let r = axRect(icon),
        r.width > 8, r.height > 8
      else { continue }
      let point = CGPoint(x: r.midX, y: r.midY)
      guard bounds.contains(point), let top = at(point), CFEqual(top, icon) else { continue }
      let name = label(icon)
      guard !name.isEmpty, !sensitive("", name) else { continue }
      var visible: Object = [
        "name": name, "x": Int((point.x - bounds.minX) * CGFloat(width) / bounds.width),
        "y": Int((point.y - bounds.minY) * CGFloat(height) / bounds.height),
      ]
      if let url = attribute(icon, kAXURLAttribute) as? URL, url.isFileURL {
        visible["aliases"] = alternateNames(url)
        visible["dockRef"] = dockRef(icon)
      }
      if let running = attribute(icon, "AXIsApplicationRunning") as? Bool {
        visible["running"] = running
      }
      out.append(visible)
    }
    return out
  }
  // Spotlight can move a result to make room for suggestions or Siri.
  // Return only the current visible, selected application row, never the
  // entire results list (which can include user files and browser history).
  static func visibleSearchApp(_ focus: Focus, bounds: CGRect, width: Int, height: Int) -> Object? {
    guard focus.search, let field = focus.field, let window = element(field, kAXWindowAttribute),
      spotlightField(field, app(field))
    else { return nil }
    var count = 0
    func visit(_ node: AXUIElement, _ depth: Int) -> Object? {
      guard depth < 11, count < 100 else { return nil }
      count += 1
      let identifier = string(node, kAXIdentifierAttribute)
      if identifier.hasPrefix("Identifier:ResultCell,") {
        guard identifier.hasSuffix(",Bundle:com.apple.applications"),
          attribute(node, kAXSelectedAttribute) as? Bool == true, let r = axRect(node),
          r.width > 0, r.height > 0
        else { return nil }
        let center = CGPoint(x: r.midX, y: r.midY)
        guard bounds.contains(center) else { return nil }
        var hit = at(center)
        for _ in 0..<4 {
          guard let e = hit else { return nil }
          if CFEqual(node, e) {
            let name = resultLabel(node)
            guard !name.isEmpty, !sensitive("", name) else { return nil }
            return [
              "name": name, "x": Int((center.x - bounds.minX) * CGFloat(width) / bounds.width),
              "y": Int((center.y - bounds.minY) * CGFloat(height) / bounds.height),
            ]
          }
          hit = element(e, kAXParentAttribute)
        }
        return nil
      }
      if let children = attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
        for child in children.prefix(36) {
          if count >= 100 { break }
          if let result = visit(child, depth + 1) { return result }
        }
      }
      return nil
    }
    return visit(window, 0)
  }
  // Resolve in global, top-left screen coordinates, including negative
  // origins. Only visible windows in the active Space count as evidence.
  static func foregroundRect(_ f: Focus, _ catalog: SCShareableContent) -> CGRect? {
    if f.search { return f.field.flatMap(axRect) }
    guard let app = f.app, !isSelfMe(app.bundleIdentifier ?? ""), app.isActive,
      app.activationPolicy == .regular else { return nil }
    let windows = catalog.windows.filter {
      $0.owningApplication?.processID == app.processIdentifier && $0.windowLayer == 0
        && $0.frame.width >= 64 && $0.frame.height >= 40
    }
    if let rect = activeWindow(app).flatMap(axRect), rect.width >= 64, rect.height >= 40 {
      return windows.first(where: { matchesRect($0.frame, rect) })?.frame
        ?? windows.first(where: { $0.frame.contains(CGPoint(x: rect.midX, y: rect.midY)) })?.frame
    }
    return windows.count == 1 ? windows[0].frame : nil
  }
  static func primaryScreen(_ rect: CGRect, _ displays: [CGRect], preferred: CGRect) -> CGRect? {
    var largest: CGFloat = 0
    var result: CGRect?
    for display in displays {
      let intersection = rect.intersection(display)
      if intersection.isEmpty { continue }
      let area = intersection.width * intersection.height
      if area > largest || (area == largest && matchesRect(display, preferred)) {
        largest = area
        result = display
      }
    }
    return result
  }
  static func frame(_ bounds: CGRect, follow: Bool) async throws -> Object {
    // Don't return a transition animation to the planner, including when
    // the active app and its title happen to be identical across Spaces.
    if ProcessInfo.processInfo.systemUptime - spaceChangedAt < 0.14 { throw fail("changed") }
    let before = focus()
    let stamp = visualStamp()
    if secure(before.field) || ["com.apple.securityagent","com.apple.usernotificationcenter"].contains(before.app?.bundleIdentifier?.lowercased() ?? "") {
      throw fail("system_prompt")
    }
    guard !before.hidden else { throw fail("private") }
    // Start exposing the active accessibility tree during the first
    // observation. Do not defer this until after a costly visual proposal.
    if !before.search, let app = before.app, assisted[app.processIdentifier] == nil {
      await exposeControls(before, needsEditor:false)
    }
    let catalog = try await SCShareableContent.excludingDesktopWindows(
      false, onScreenWindowsOnly: true)
    guard let display = catalog.displays.first(where: { matchesRect($0.frame, bounds) }) else {
      throw fail("screen")
    }
    let front = foregroundRect(before, catalog)
    if follow, let front,
      let target = primaryScreen(front, catalog.displays.map(\.frame), preferred: bounds),
      !matchesRect(target, bounds)
    {
      guard focus().token == before.token, stamp == visualStamp() else { throw fail("changed") }
      return ["foregroundDisplay": payloadRect(target)]
    }
    let hide = catalog.windows.filter { w in
      guard let a = w.owningApplication else { return false }
      return (a.bundleIdentifier == "com.apple.campo" && !before.search)
        || sensitive(a.bundleIdentifier, a.applicationName, w.title ?? "")
    }
    let filter = SCContentFilter(display: display, excludingWindows: hide)
    if #available(macOS 14.2, *) { filter.includeMenuBar = true }
    let options = SCStreamConfiguration()
    let scale = min(1, 1440 / bounds.width, 1080 / bounds.height)
    options.width = Int(bounds.width * scale) / 2 * 2
    options.height = Int(bounds.height * scale) / 2 * 2
    options.showsCursor = false
    let image = try await SCScreenshotManager.captureImage(
      contentFilter: filter, configuration: options)
    let after = focus()
    guard !after.hidden && after.token == before.token && stamp == visualStamp() else {
      throw fail("changed")
    }
    guard
      let data = NSBitmapImageRep(cgImage: image).representation(
        using: .jpeg, properties: [.compressionFactor: 0.80]), data.count < 2_800_000
    else { throw fail("screen") }
    var result: Object = [
      "width": image.width, "height": image.height, "bounds": payloadRect(bounds),
      "launchers": launchers(bounds, width: image.width, height: image.height),
      "jpeg": data.base64EncodedString(), "application": after.name, "stamp": stamp,
      "focus": after.token, "search": after.search, "held": holdingInput(),
      "editing": after.field.map { editable($0) } ?? false,
    ]
    if let field = after.field, !after.search, editable(field), pid(field) == after.app?.processIdentifier {
      result["editorRef"] = "\(pid(field)):\(CFHash(field))"
      result["multiline"] = multiline(field)
    }
    if let sheet = modal(after, positions:true) {
      result["dialogRef"] = sheet.ref
      result["dialogButtons"] = sheet.buttons
    }
    let rows = visibleMenu(bounds, after)
    if !rows.isEmpty {
      result["menu"] = rows.map { $0.descriptor(bounds, image.width, image.height) }
    }
    if !after.search, let app = after.app, !isSelfMe(app.bundleIdentifier ?? "") {
      result["aliases"] = alternateNames(app.bundleURL)
      let surface = windowSurface(after, bounds)
      if let rect = surface?.rect ?? front, rect.intersects(bounds) {
        result["windowBounds"] = payloadRect(rect.intersection(bounds))
        if let field = after.field, editable(field), let box = axRect(field), box.intersects(rect) {
          result["editorBounds"] = payloadRect(box.intersection(rect))
        }
      }
      if let surface {
        result["windowRef"] = surface.ref
        result["windowArea"] = payloadRect(surface.rect)
        result["workArea"] = payloadRect(visibleArea(bounds))
      }
    }
    if after.search {
      result["selectedApp"] = visibleSearchApp(
        after, bounds: bounds, width: image.width, height: image.height)
    }
    return result
  }
  static func at(_ p: CGPoint) -> AXUIElement? {
    var e: AXUIElement?
    guard AXUIElementCopyElementAtPosition(system, Float(p.x), Float(p.y), &e) == .success else {
      return nil
    }
    return e
  }
  // Electron exposes the web accessibility tree on demand. Request it only
  // for an ordinary frontmost app about to be used, never for background apps.
  // A renderer can replace its accessibility tree while the app stays alive.
  // Retry discovery only when another real editor request still lacks a field.
  static var assisted: [pid_t: TimeInterval] = [:]
  static var readyBy = [pid_t: TimeInterval]()
  static func exposeControls(_ f: Focus, needsEditor: Bool) async {
    guard let app = f.app, app.activationPolicy == .regular, !f.search, !f.hidden,
      !sensitive(app.bundleIdentifier ?? "", f.name)
    else { return }
    let owner = app.processIdentifier
    let clock = ProcessInfo.processInfo.systemUptime
    if assisted[owner] == nil || (clock - (assisted[owner] ?? 0) > 4 && f.field.map(editable) != true) {
      assisted[owner] = clock
      let root = AXUIElementCreateApplication(owner)
      AXUIElementSetMessagingTimeout(root, 0.12)
      let key = "AXManualAccessibility" as CFString
      _ = string(root, kAXRoleAttribute)
      if attribute(root, "AXManualAccessibility") as? Bool != true,
        AXUIElementSetAttributeValue(root, key, kCFBooleanTrue) == .success
      {
        readyBy[owner] = ProcessInfo.processInfo.systemUptime + 2.55
      } else {
        // Chromium's app implementation handles this request before
        // forwarding it to AppKit. Observe the resulting focus, not its return code.
        let mode = "AXEnhancedUserInterface"
        if attribute(root, mode) as? Bool != true {
          let status = AXUIElementSetAttributeValue(root, mode as CFString, kCFBooleanTrue)
          if status == .success || status == .notImplemented {
            readyBy[owner] = ProcessInfo.processInfo.systemUptime + 2.35
          }
        }
      }
    }
    // Electron debounces accessibility requests for two seconds. Do not
    // block clicks. Wait only for a missing editor within this one warmup.
    guard needsEditor, let deadline = readyBy.removeValue(forKey: owner) else { return }
    while ProcessInfo.processInfo.systemUptime < deadline && !Task.isCancelled {
      let now = focus()
      if now.hidden || now.app?.processIdentifier != owner || now.field.map(editable) == true {
        return
      }
      try? await Task.sleep(for: .milliseconds(70))
    }
  }
  // Match both of the app's supported languages even if a headless helper
  // and the user's Dock use different locales. No inventory, path or alias
  // from these local lookups is sent to the model.
  static var knownNames = [URL: [String]]()
  static func alternateNames(_ url: URL?) -> [String] {
    guard let url, url.isFileURL, url.pathExtension == "app" else { return [] }
    if let cached = knownNames[url] { return cached }
    let bundle = Bundle(url: url)
    var names = [
      url.deletingPathExtension().lastPathComponent,
      bundle?.infoDictionary?["CFBundleDisplayName"] as? String,
      bundle?.infoDictionary?["CFBundleName"] as? String,
      bundle?.localizedInfoDictionary?["CFBundleDisplayName"] as? String,
      bundle?.localizedInfoDictionary?["CFBundleName"] as? String,
    ]
    if let resources = bundle?.resourceURL {
      for locale in ["zh-Hans", "zh_CN", "en", "en_US"] {
        let file = resources.appendingPathComponent(locale + ".lproj/InfoPlist.strings")
        guard let size = try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize, size < 131072,
          let data = try? Data(contentsOf: file),
          let values = try? PropertyListSerialization.propertyList(
            from: data, options: [], format: nil) as? [String: Any]
        else { continue }
        names.append(values["CFBundleName"] as? String)
        names.append(values["CFBundleDisplayName"] as? String)
      }
    }
    let result = Array(Set(names.compactMap { $0 }.filter { !$0.isEmpty && $0.count <= 80 }))
    if knownNames.count > 128 { knownNames.removeAll() }
    knownNames[url] = result
    return result
  }
  // For rendered widgets which have no AX child of their own, bind the
  // coordinate to the actual front window. Neither a guessed PID nor a
  // background window is a substitute for a visible foreground target.
  static func surface(_ f: Focus, _ point: CGPoint) -> AXUIElement? {
    guard let app = f.app, app.activationPolicy == .regular, !f.search, !f.hidden,
      !sensitive(app.bundleIdentifier ?? "", f.name),
      let window = element(
        AXUIElementCreateApplication(app.processIdentifier), kAXFocusedWindowAttribute),
      let rect = axRect(window), rect.contains(point),
      let records = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [Object]
    else { return nil }
    for row in records {
      guard row[kCGWindowLayer as String] as? Int == 0,
        (row[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
        let data = row[kCGWindowBounds as String] as? NSDictionary,
        let visible = CGRect(dictionaryRepresentation: data as CFDictionary),
        visible.contains(point)
      else { continue }
      return row[kCGWindowOwnerPID as String] as? pid_t == app.processIdentifier
        && matchesRect(rect, visible) ? window : nil
    }
    return nil
  }
  // A web button can hit as its label or image on one observation and as
  // the button on the next. Compare the owning control, never the glyph.
  static func control(_ raw: AXUIElement, _ point: CGPoint) -> AXUIElement {
    var node = raw
    for _ in 0..<5 {
      let role = string(node, kAXRoleAttribute)
      if [
        "AXTab", "AXTabButton", "AXButton", "AXLink", "AXMenuItem", "AXCheckBox", "AXRadioButton",
        "AXPopUpButton",
        "AXTextField", "AXTextArea",
      ].contains(role) {
        return node
      }
      guard ["AXStaticText", "AXGroup", "AXImage", "AXUnknown", "AXGenericElement"].contains(role),
        !secure(node), let parent = element(node, kAXParentAttribute), pid(parent) == pid(raw),
        let rect = axRect(parent), rect.contains(point)
      else { break }
      node = parent
    }
    return raw
  }
  static func matchesDraft(_ text: String, _ f: Focus) -> Bool {
    guard !text.isEmpty, !f.search, !f.hidden, let field = f.field,
      pid(field) == f.app?.processIdentifier, editable(field)
    else { return false }
    return (attribute(field, kAXValueAttribute) as? String) == text
  }
  static func supportsFocus(_ e: AXUIElement) -> Bool {
    var ok = DarwinBoolean(false)
    return AXUIElementIsAttributeSettable(e, kAXFocusedAttribute as CFString, &ok) == .success
      && ok.boolValue
  }
  static func editable(_ e: AXUIElement) -> Bool {
    guard !secure(e) else { return false }
    let role = string(e, kAXRoleAttribute)
    var ok = DarwinBoolean(false)
    AXUIElementIsAttributeSettable(e, kAXValueAttribute as CFString, &ok)
    guard attribute(e, kAXEnabledAttribute) as? Bool != false,
      attribute(e, "AXReadOnly") as? Bool != true
    else { return false }
    // Web editors can expose a caret and editable text but not permit
    // overwriting AXValue. We type as keystrokes, never by replacing AXValue.
    let editor = ["AXTextArea", "AXTextField", "AXComboBox", "AXSearchField"].contains(role)
    if editor && ok.boolValue { return true }
    let rich =
      attribute(e, "AXEditable") as? Bool == true
      || attribute(e, "AXIsEditable") as? Bool == true
      || attribute(e, "AXDOMContentEditable") as? Bool == true
    let caret = attribute(e, kAXSelectedTextRangeAttribute) != nil
    if !editor && !rich {
      return ["AXGroup", "AXGenericElement"].contains(role) && ok.boolValue && caret
        && attribute(e, kAXFocusedAttribute) as? Bool == true
    }
    return rich || caret || attribute(e, "AXInsertionPointLineNumber") != nil
  }
  static func multiline(_ field: AXUIElement) -> Bool {
    if secure(field) || !editable(field) { return false }
    if let supports = attribute(field, "AXMultiline") as? Bool { return supports }
    return string(field, kAXRoleAttribute) == "AXTextArea"
  }

  static func inWebArea(_ field: AXUIElement) -> Bool {
    var parent = element(field, kAXParentAttribute)
    for _ in 0..<24 {
      guard let node = parent, pid(node) == pid(field), !secure(node) else { return false }
      let role = string(node, kAXRoleAttribute)
      if role == "AXWebArea" { return true }
      if ["AXWindow", "AXSheet"].contains(role) { return false }
      parent = element(node, kAXParentAttribute)
    }
    return false
  }
  // Code editors and web text areas may report a successful AX range
  // edit without inserting any text. Only a bound multiline control can
  // receive a line break. Never turn a line break into a general hotkey.
  static func codeDocument(_ field: AXUIElement) -> Bool {
    guard multiline(field), string(field, kAXRoleAttribute) == "AXTextArea" else { return false }
    var parent = element(field, kAXParentAttribute)
    for _ in 0..<8 {
      guard let node = parent, pid(node) == pid(field), !secure(node),
        !["AXWindow", "AXWebArea", "AXSheet", "AXDialog", "AXButton", "AXForm"].contains(string(node, kAXRoleAttribute))
      else { return false }
      if string(node, kAXSubroleAttribute) == "AXCodeStyleGroup" { return true }
      parent = element(node, kAXParentAttribute)
    }
    return false
  }

  static func webTextArea(_ field: AXUIElement) -> Bool {
    guard string(field, kAXRoleAttribute) == "AXTextArea", multiline(field), inWebArea(field),
      attribute(field, "AXDOMContentEditable") as? Bool != true,
      attribute(field, "AXReadOnly") as? Bool != true else { return false }
    // Do not use a line-break shortcut on a field advertising a send action.
    return ![kAXTitleAttribute,kAXDescriptionAttribute,kAXHelpAttribute,"AXPlaceholderValue","AXKeyShortcuts"].contains {
      String(string(field,$0).prefix(260)).range(
        of:#"(?i)send|submit|publish|发送|提交|发布|发出|回车键确认"#,
        options:.regularExpression) != nil
    }
  }

  static func keyboard(_ code: CGKeyCode, _ flags: CGEventFlags = [], _ text: String? = nil) throws
  {
    try AwakenHost.check()
    guard let down = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: false)
    else { throw fail("target") }
    down.flags = flags
    up.flags = flags
    if let text {
      let chars = Array(text.utf16)
      down.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars)
      up.keyboardSetUnicodeString(stringLength: chars.count, unicodeString: chars)
    }
    if flags.contains(.maskCommand) {
      guard let press = CGEvent(keyboardEventSource: nil, virtualKey: 55, keyDown: true),
        let release = CGEvent(keyboardEventSource: nil, virtualKey: 55, keyDown: false)
      else { throw fail("target") }
      press.flags = .maskCommand
      release.flags = []
      press.post(tap: .cgSessionEventTap)
      down.post(tap: .cgSessionEventTap)
      up.post(tap: .cgSessionEventTap)
      release.post(tap: .cgSessionEventTap)
    } else {
      down.post(tap: .cgSessionEventTap)
      up.post(tap: .cgSessionEventTap)
    }
  }
  // Pixel-only rich editors (e.g. custom Chromium surfaces) sometimes
  // leave AX focus on a container. Only accept the exact point just clicked
  // by this helper inside the same unoccluded, focused, ordinary window.
  static var editorClick: (point: CGPoint, token: String, stamp: String, time: TimeInterval)?
  static func visualField(_ f: Focus, _ anchor: CGPoint?) -> Bool {
    guard let p = anchor, let click = editorClick, click.point == p, click.token == f.token,
      click.stamp == visualStamp(),
      ProcessInfo.processInfo.systemUptime - click.time < 60, !f.hidden, !f.search,
      !IsSecureEventInputEnabled(),
      let owner = f.app, owner.activationPolicy == .regular,
      NSWorkspace.shared.frontmostApplication?.processIdentifier == owner.processIdentifier,
      let w = surface(f, p), attribute(w, "AXModal") as? Bool != true,
      let box = axRect(w), p.y > box.minY + 30
    else { return false }
    let field = f.field ?? w
    let node = at(p) ?? w
    let passive: Set<String> = [
      "AXGroup", "AXGenericElement", "AXWebArea", "AXScrollArea", "AXUnknown", "AXWindow",
      "AXLayoutArea", "AXDocument", "AXTextArea", "AXTextField",
    ]
    let role = string(node, kAXRoleAttribute)
    let fieldRole = string(field, kAXRoleAttribute)
    // Some canvas editors expose only a focusable graphic or text node.
    // A graphic merely under the cursor is not a keyboard target. Require
    // the actual focused node, confirmed again on every text chunk.
    let customFocus = ["AXImage", "AXStaticText", "AXCanvas"].contains(fieldRole)
      && CFEqual(field, node) && attribute(field, kAXFocusedAttribute) as? Bool == true
      && axRect(field)?.contains(p) == true
    guard pid(field) == owner.processIdentifier, pid(node) == owner.processIdentifier,
      !secure(field), !secure(node), !secure(control(node, p)),
      passive.contains(fieldRole) || customFocus,
      attribute(field, "AXReadOnly") as? Bool != true,
      attribute(field, kAXEnabledAttribute) as? Bool != false,
      attribute(node, kAXEnabledAttribute) as? Bool != false
    else { return false }
    if let r = axRect(field), !r.insetBy(dx: -4, dy: -4).contains(p) { return false }
    return passive.contains(role) || role == "AXStaticText" || customFocus
  }
  static func type(_ text: String, _ owner: pid_t, search: Bool, anchor: CGPoint? = nil, editor: AXUIElement? = nil, documentText: Bool = false) throws {
    let lines = text.contains("\n")
    // Only a content event can cross the pixel-only path. Never manufacture
    // a Return key (or paste into a new target) to represent these line feeds.
    let visualDocument = documentText && anchor != nil && !search && lines &&
      editor.map { !editable($0) && !["AXTextField","AXComboBox","AXSearchField"].contains(string($0,kAXRoleAttribute)) } == true
    guard !text.isEmpty, text.utf16.count <= 500,
      !lines || (!search && (editor.map(multiline) == true || visualDocument)),
      !text.unicodeScalars.contains(where: { $0.value != 10 && CharacterSet.controlCharacters.contains($0) })
    else { throw fail("protected") }
    let initialStamp = visualStamp()
    // Plain text editors may reject a whole Unicode event beginning with
    // LF. Insert such text with AX in an ordinary native text area. Never
    // fall through to a keyboard shortcut after attempting a range edit.
    let document = lines && editor.map(codeDocument) == true
    let web = lines && !document && editor.map(webTextArea) == true
    if text.first == "\n", !document, !web, !visualDocument, let editor, writable(editor, kAXSelectedTextAttribute),
      axRect(editor)?.isEmpty == false
    {
      let current = focus()
      guard !holdingInput(), !IsSecureEventInputEnabled(), !current.hidden, visualStamp() == initialStamp,
        let same = current.field, CFEqual(editor, same), pid(same) == owner, multiline(same)
      else { throw fail("aim_moved") }
      guard AXUIElementSetAttributeValue(editor, kAXSelectedTextAttribute as CFString, text as CFString) == .success
      else { throw fail("changed") }
      return
    }
    // CGEvent has a short Unicode payload. Split on grapheme boundaries, never use the clipboard.
    var emitted = false
    var chunk = ""
    func send() throws {
      guard initialStamp == visualStamp() else { throw fail("intervened") }
      let f = focus()
      guard !f.hidden, f.app?.processIdentifier == owner, f.search == search,
        !IsSecureEventInputEnabled(),
        (pid(f.field) == owner && f.field.map({ !secure($0) && (editable($0) || search) }) == true)
          || visualField(f, anchor)
      else { throw fail(emitted ? "focus_changed" : "aim_moved") }
      if let editor {
        guard let same = f.field, CFEqual(editor, same), !holdingInput() else { throw fail(emitted ? "focus_changed" : "aim_moved") }
      }
      // An LF at the start of an event can make the entire event disappear.
      // Keep regular Unicode chunks intact. For a leading LF use the
      // editor's insertion gesture, checking the binding on each break.
      if (document || web) && chunk.first == "\n" {
        guard let current = f.field, document ? codeDocument(current) : webTextArea(current),
          !advertisesReturn(current, nil), !holdingInput(), !IsSecureEventInputEnabled(),
          visualStamp() == initialStamp else { throw fail(emitted ? "focus_changed" : "aim_moved") }
        emitted = true
        try keyboard(36, web ? .maskShift : [])
        chunk.removeFirst()
        if chunk.isEmpty { return }
        return try send()
      }
      if anchor != nil && !(f.field.map(editable) ?? false) {
        guard visualField(f, anchor), !holdingInput() else { throw fail(emitted ? "focus_changed" : "aim_moved") }
        // A canvas can process key events directly. A single multi-character
        // event exposes only the last character to keyboard-only listeners.
        // Preserve graphemes, including literal line feeds. A line feed is
        // text here, never a Return key that could trigger a form submission.
        for character in chunk {
          try AwakenHost.check()
          guard visualStamp() == initialStamp, !holdingInput(),
            NSWorkspace.shared.frontmostApplication?.processIdentifier == owner,
            !IsSecureEventInputEnabled() else { throw fail("intervened") }
          emitted = true
          try keyboard(0, [], String(character))
        }
      } else {
        emitted = true
        try keyboard(0, [], chunk)
      }
      chunk = ""
    }
    guard !text.contains(where: {String($0).utf16.count > 18}) else { throw fail("protected") }
    for ch in text {
      if chunk.utf16.count + String(ch).utf16.count > 18 {
        // Avoid splitting immediately before a newline where possible.
        if ch == "\n", chunk.count>1, let last=chunk.last, last != "\n", String(last).utf16.count<18 {
          chunk.removeLast()
          try send()
          chunk.append(last)
        } else { try send() }
      }
      chunk.append(ch)
    }
    if !chunk.isEmpty { try send() }
  }
  static func applicationsWindow(_ w: AXUIElement) -> Bool {
    if let url = URL(string: string(w, kAXDocumentAttribute)), url.isFileURL {
      return url.path == "/Applications"
    }
    let name = string(w, kAXTitleAttribute)
    return [
      FileManager.default.displayName(atPath: "/Applications"), "Applications", "应用程序", "應用程式",
    ].contains(name)
  }
  static func systemSearch(_ query: String, bounds: CGRect, replacing: Bool) async throws {
    guard
      query.range(
        of: #"^[\p{L}\p{N}][\p{L}\p{M}\p{N} ._+()\-]{0,62}$"#, options: .regularExpression) != nil,
      focus().search == replacing
    else { throw fail("search") }
    let currentStamp = visualStamp()
    // The search UI can be disabled, remapped or slow to start. Only
    // open Apple's visible search surface, never resolve or launch a query.
    let shortcut =
      (UserDefaults(suiteName: "com.apple.symbolichotkeys")?.dictionary(
        forKey: "AppleSymbolicHotKeys")?["64"] as? Object)
    let keys = (shortcut?["value"] as? Object)?["parameters"] as? [Int]
    let standard =
      shortcut?["enabled"] as? Bool != false && (keys == nil || keys?.suffix(2) == [49, 1_048_576])
    if standard && !replacing { try keyboard(49, .maskCommand) }
    if standard || replacing {
      for _ in 0..<15 {
        try await Task.sleep(for: .milliseconds(60))
        guard visualStamp() == currentStamp else { throw fail("intervened") }
        let f = focus()
        if f.search, let field = f.field, spotlightField(field, app(field)), !secure(field),
          axRect(field).map({ bounds.intersects($0) }) == true,
          ["AXTextField", "AXSearchField", "AXComboBox"].contains(string(field, kAXRoleAttribute))
        {
          guard !holdingInput(), !IsSecureEventInputEnabled(), visualStamp() == currentStamp else {
            throw fail("intervened")
          }
          try keyboard(0, .maskCommand)
          guard visualStamp() == currentStamp, let now = focus().field, CFEqual(now, field) else {
            throw fail("focus_changed")
          }
          try type(query, pid(field), search: true)
          return
        }
      }
    }
    // No query was sent. Return control to the planner with a new screen.
    // Never open another application or select a file as a fallback.
    throw fail("search")
  }
  static func finderItem(_ row: AXUIElement) -> (node: AXUIElement, name: String)? {
    let children = (attribute(row, kAXChildrenAttribute) as? [AXUIElement]) ?? []
    for child in [row] + children.prefix(8) {
      guard let url = attribute(child, kAXURLAttribute) as? URL, url.isFileURL,
        url.pathExtension == "app"
      else { continue }
      let title = string(child, "AXFilename")
      let name = title.isEmpty ? label(child) : title
      if !name.isEmpty { return (child, name) }
    }
    return nil
  }
  static func label(_ e: AXUIElement) -> String {
    let role = string(e, kAXRoleAttribute)
    let keys =
      [kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute]
      + (role == "AXStaticText" ? [kAXValueAttribute] : [])
    for k in keys {
      let raw = string(e, k)
      if !raw.isEmpty { return String(raw.prefix(120)) }
    }
    return ""
  }
  static func resultLabel(_ e: AXUIElement) -> String {
    let children = (attribute(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []
    for child in children.prefix(12) where string(child, kAXRoleAttribute) == "AXStaticText" {
      let name = label(child)
      if !name.isEmpty { return name }
    }
    return label(e)
  }
  static func searchApp(_ e: AXUIElement) -> Bool {
    let identifier = string(e, kAXIdentifierAttribute)
    if identifier.hasPrefix("Identifier:ResultCell,") {
      return identifier.hasSuffix(",Bundle:com.apple.applications")
    }
    var stack: [(AXUIElement, Int)] = [(e, 0)]
    var count = 0
    while !stack.isEmpty && count < 36 {
      let (node, depth) = stack.removeFirst()
      count += 1
      if let url = attribute(node, kAXURLAttribute) as? URL,
        url.isFileURL && url.pathExtension == "app"
      {
        return true
      }
      if (label(node) + " " + string(node, kAXRoleDescriptionAttribute)).range(
        of: #"(?i)(^|[ ,，•·—])(?:application|app|应用程序|应用|App Store 应用程序)(?:$|[ ,，•·—])"#,
        options: .regularExpression) != nil
      {
        return true
      }
      if depth < 2, let kids = attribute(node, kAXChildrenAttribute) as? [AXUIElement] {
        stack += kids.prefix(10).map { ($0, depth + 1) }
      }
    }
    return false
  }
  // AppKit routes wheel and coordinate clicks through the window server.
  // Resolve the frontmost target again immediately before dispatch. Never
  // retry a PID event this way: it could have already acted on the app.
  static func route(_ events: [CGEvent], at point: CGPoint, stamp: String, verified: () -> Bool)
    async throws
  {
    guard verified(), !holdingInput(), visualStamp() == stamp,
      let original = CGEvent(source: nil)?.location
    else { throw fail("focus_changed") }
    func movement() -> UInt32 {
      CGEventSource.counterForEventType(.hidSystemState, eventType: .mouseMoved)
    }
    func idle() -> Bool {
      ![CGMouseButton.left, .right, .center].contains {
        CGEventSource.buttonState(.combinedSessionState, button: $0)
      }
    }
    let moves = movement()
    guard idle() && visualStamp() == stamp else { throw fail("intervened") }
    for ev in events {
      ev.location = point
      ev.flags = []
      ev.post(tap: .cgSessionEventTap)
    }
    // Some macOS versions move the system cursor to the synthetic
    // event location. Only undo that exact move if the user is idle.
    if original != point {
      // The first sample can be between our own mouse-down and mouse-up.
      // Wait for the pair to settle, never for a physical click to finish.
      for _ in 0..<16 {
        try await Task.sleep(for: .milliseconds(3))
        guard movement() == moves, visualStamp() == stamp, !holdingInput(),
          let current = CGEvent(source: nil)?.location
        else { break }
        if !idle() || current == original { continue }
        if abs(current.x - point.x) < 1 && abs(current.y - point.y) < 1 {
          CGWarpMouseCursorPosition(original)
        }
        break
      }
    }
  }

  static func children(_ e: AXUIElement) -> [AXUIElement] {
    (attribute(e, kAXChildrenAttribute) as? [AXUIElement]) ?? []
  }
  // Only the normal, unmodified Command-Q item of the foreground app.
  // Resolve it again at dispatch, never send a generic shortcut to a new window.
  static func quitMenu(_ f: Focus) -> AXUIElement? {
    guard !f.hidden, !f.search, let front = f.app, front.activationPolicy == .regular,
      !sensitive(front.bundleIdentifier ?? "", f.name),
      front.bundleIdentifier != "com.apple.finder",
      NSWorkspace.shared.frontmostApplication?.processIdentifier == front.processIdentifier
    else { return nil }
    let root = AXUIElementCreateApplication(front.processIdentifier)
    if let w = element(root, kAXFocusedWindowAttribute),
      attribute(w, "AXModal") as? Bool == true
        || !((attribute(w, "AXSheets") as? [AXUIElement]) ?? []).isEmpty
    {
      return nil
    }
    guard let bar = element(root, kAXMenuBarAttribute) else { return nil }
    for item in children(bar).prefix(2) {
      guard let menu = children(item).first else { continue }
      for cmd in children(menu).reversed().prefix(6) {
        guard string(cmd, kAXRoleAttribute) == "AXMenuItem",
          string(cmd, "AXMenuItemCmdChar").lowercased() == "q",
          (attribute(cmd, "AXMenuItemCmdModifiers") as? NSNumber)?.intValue == 0,
          attribute(cmd, kAXEnabledAttribute) as? Bool == true,
          pid(cmd) == front.processIdentifier
        else { continue }
        return cmd
      }
    }
    return nil
  }
  static var dockMenu:
    (item: AXUIElement, name: String, owner: NSRunningApplication?, time: TimeInterval)?
  // Identity lasts only as long as this helper. A quit can destroy the icon,
  // move its neighbours or replace it with a recent-app icon.
  static func dockRef(_ icon: AXUIElement) -> String? {
    guard string(icon, kAXSubroleAttribute) == "AXApplicationDockItem",
      let url = attribute(icon, kAXURLAttribute) as? URL, url.isFileURL,
      url.pathExtension.lowercased() == "app"
    else { return nil }
    return "\(pid(icon)):\(url.standardizedFileURL.path.hashValue)"
  }
  // Bind actual menu rows to the object that opened them. Accessibility can
  // list items from closed submenus. Never expose those in the current frame.
  static func menuState(_ node: AXUIElement) -> Bool? {
    if let mark = attribute(node, "AXMenuItemMarkChar") as? String { return !mark.isEmpty }
    return attribute(node, kAXValueAttribute) as? Bool
  }
  struct MenuRow {
    let node: AXUIElement
    let path: [String]
    let owner: String
    let icon: Bool
    let submenu: Bool
    let point: CGPoint
    let checked: Bool?
    @MainActor func descriptor(_ bounds: CGRect, _ width: Int, _ height: Int) -> Object {
      var result: Object = [
        "label": label(node), "path": path, "owner": owner,
        "submenu": submenu, "x": Int((point.x - bounds.minX) * CGFloat(width) / bounds.width),
        "y": Int((point.y - bounds.minY) * CGFloat(height) / bounds.height),
      ]
      result["checked"] = checked
      return result
    }
  }
  static func visibleMenu(_ bounds: CGRect, _ f: Focus, matching item: AXUIElement? = nil)
    -> [MenuRow]
  {
    var result = [MenuRow]()
    let until = ProcessInfo.processInfo.systemUptime + 0.14
    var visited = 0
    func walk(_ node: AXUIElement, _ path: [String], _ owner: String, _ icon: Bool) {
      guard path.count < 5, ProcessInfo.processInfo.systemUptime < until else { return }
      for row in children(node).prefix(64) {
        visited += 1
        guard visited <= 90, ProcessInfo.processInfo.systemUptime < until else { return }
        if string(row, kAXRoleAttribute) != "AXMenuItem" { continue }
        let name = label(row)
        if name.isEmpty || name.count > 160 || secure(row) { continue }
        let submenu = children(row).first { string($0, kAXRoleAttribute) == "AXMenu" }
        if let sub = submenu, let rect = axRect(sub), !rect.isEmpty, rect.intersects(bounds) {
          walk(sub, path + [name], owner, icon)
        }
        if let item, !CFEqual(row, item) { continue }
        guard let r = axRect(row), r.width > 1, r.height > 1,
          attribute(row, kAXEnabledAttribute) as? Bool != false
        else { continue }
        let p = CGPoint(x: r.midX, y: r.midY)
        guard bounds.contains(p), let raw = at(p), CFEqual(control(raw, p), row) else { continue }
        result.append(
          MenuRow(
            node: row, path: path, owner: owner, icon: icon, submenu: submenu != nil, point: p,
            checked: menuState(row)))
      }
    }
    if let c = dockMenu, ProcessInfo.processInfo.systemUptime - c.time < 55, label(c.item) == c.name
    {
      for menu in children(c.item) where string(menu, kAXRoleAttribute) == "AXMenu" {
        walk(menu, [], c.name, true)
      }
    }
    if result.isEmpty, let node = f.field, let app = f.app, pid(node) == app.processIdentifier {
      let role = string(node, kAXRoleAttribute)
      if role == "AXMenu" { walk(node, [], f.name, false) }
      if role == "AXMenuItem", let menu = element(node, kAXParentAttribute) {
        walk(menu, [], f.name, false)
      }
    }
    return result
  }
  // Local lookups return only one on-screen position. They do not enumerate
  // names or text from other windows, change focus or press the control.
  static func locate(_ kind: String, _ f: Focus, _ name: String, _ bounds: CGRect) -> Object {
    guard !f.search, !f.hidden else { return [:] }
    func position(_ e: AXUIElement) -> Object? {
      guard let r = axRect(e), r.width > 1, r.height > 1 else { return nil }
      let p = CGPoint(x: r.midX, y: r.midY)
      guard bounds.contains(p), let raw = at(p), CFEqual(control(raw, p), e) else { return nil }
      return ["label": label(e), "x": p.x, "y": p.y]
    }
    guard kind == "entry", let a = f.app, a.activationPolicy == .regular, f.name == name,
      !sensitive(a.bundleIdentifier ?? "", name),
      let w = activeWindow(a),
      attribute(w, "AXModal") as? Bool != true
    else { return [:] }
    let end = ProcessInfo.processInfo.systemUptime + 0.16
    var pending = [w]
    var visited = 0
    var found: Object?
    let names = [name] + alternateNames(a.bundleURL)
    while let e = pending.popLast() {
      visited += 1
      guard visited < 120, ProcessInfo.processInfo.systemUptime < end else { return [:] }
      let role = string(e, kAXRoleAttribute)
      if secure(e) || role == "AXSheet" || role == "AXWebArea" { return [:] }
      if role == "AXButton" && attribute(e, kAXEnabledAttribute) as? Bool != false {
        let text = label(e).lowercased().filter { !$0.isWhitespace }
        if ["进入", "登录", "登入", "enter", "login", "signin"].contains(text)
          || names.contains(where: { name in
            let suffix = name.lowercased().filter { !$0.isWhitespace }
            return text == "进入" + suffix || text == "登录" + suffix || text == "enter" + suffix
          })
        {
          guard found == nil, let pt = position(e) else { return [:] }
          found = pt
        }
      } else if ["AXWindow", "AXGroup", "AXSplitGroup", "AXScrollArea"].contains(role) {
        pending.append(contentsOf: children(e).prefix(100))
      }
    }
    return found ?? [:]
  }

  // Only application-supplied metadata may advertise Return. Never read the
  // draft as a hint. In particular, Shift/Ctrl+Enter is a different binding.
  static func advertisesReturn(_ field: AXUIElement?, _ button: AXUIElement?) -> Bool {
    guard let field, editable(field) else { return false }
    let fields = [field, button].compactMap { $0 }
    let hints = fields.flatMap { item in
      [
        kAXTitleAttribute, kAXDescriptionAttribute, kAXHelpAttribute, "AXPlaceholderValue",
        "AXKeyShortcuts",
      ]
      .map { String(string(item, $0).prefix(180)).lowercased().filter { !$0.isWhitespace } }
    }
    if hints.contains(where: {
      $0.range(
        of:
          #"(ctrl|control|cmd|command|shift|option|alt|⌘|⇧|⌥|⌃)\+?(enter|return|回车|↵)|回车换行|enterfornewline|don.tpress|不发送|不是发送|禁用"#,
        options: .regularExpression) != nil
    }) {
      return false
    }
    return hints.contains {
      $0.range(
        of:
          #"(?:^|[，。,:;(（、]|按|press)(?:enter|return|回车|↵)(?:键)?(?:即可|以|to)?(?:发送|send)|^(?:发送(?:消息)?|send(?:message)?)[(（\[]?(?:回车|enter|return|↵)[)）\]]?$"#,
        options: .regularExpression) != nil
    }
  }
  static func ordinaryKeys(_ f: Focus) -> Bool {
    guard !f.hidden, !f.search, let front = f.app, front.activationPolicy == .regular,
      !isSelfMe(front.bundleIdentifier ?? ""), !IsSecureEventInputEnabled(),
      NSWorkspace.shared.frontmostApplication?.processIdentifier == front.processIdentifier,
      let w = activeWindow(front), attribute(w, "AXModal") as? Bool != true,
      ((attribute(w, "AXSheets") as? [AXUIElement]) ?? []).isEmpty
    else { return false }
    return true
  }
  // One undoable edit in the same writable control. No global Delete key.
  static func clearEditor(_ origin: Focus, _ stamp: String) async throws {
    guard let field = origin.field, editable(field), pid(field) == origin.app?.processIdentifier,
      ordinaryKeys(origin), !holdingInput(), stamp == visualStamp(),
      ["AXTextArea","AXTextField"].contains(string(field,kAXRoleAttribute)),
      attribute(field,kAXSelectedTextRangeAttribute) != nil
    else { throw fail("not_actionable") }
    func verify() throws {
      try AwakenHost.check()
      let now = focus()
      guard now.token == origin.token, let current = now.field, CFEqual(current,field),
        ordinaryKeys(now), editable(current), !holdingInput(), visualStamp() == stamp
      else { throw fail("intervened") }
    }
    try verify()
    try keyboard(0, .maskCommand)
    for _ in 0..<8 {
      try await Task.sleep(for: .milliseconds(32))
      try verify()
      var range = CFRange()
      if let value = attribute(field,kAXSelectedTextRangeAttribute),
        CFGetTypeID(value as CFTypeRef) == AXValueGetTypeID(),
        AXValueGetValue(value as! AXValue,.cfRange,&range),
        range.location == 0, range.length > 0 {
        if let count = attribute(field,"AXNumberOfCharacters") as? Int, count > range.length { continue }
        try verify()
        try keyboard(51)
        return
      }
    }
    // Virtual documents can keep an empty text input for the caret while
    // rendering the entire selection separately. Zero is not an empty-file
    // receipt. Require a document, recheck the original binding, then rely on
    // a new observation of the displayed document to verify this edit.
    if let count = attribute(field,"AXNumberOfCharacters") as? Int, count == 0 {
      if codeDocument(field) && !advertisesReturn(field, nil) {
        try verify()
        try keyboard(51)
      }
      return
    }
    throw fail("changed")
  }
  // Bound to the active native window. Do not traverse documents, read hidden
  // tabs, or use a title to rediscover a tab after its neighbours have moved.
  struct TabTarget {
    let node: AXUIElement
    let strip: AXUIElement
    let close: AXUIElement?
    let ref: String
    let title: String
    let active: Bool
    let box: CGRect
    func point(_ closing: Bool) -> CGPoint? {
      if closing {
        guard let close, let r = axRect(close) else { return nil }
        return CGPoint(x: r.midX, y: r.midY)
      }
      return CGPoint(x: box.midX, y: box.midY)
    }
    var data: Object {
      var row: Object = [
        "ref": ref, "title": title, "selected": active, "x": box.midX, "y": box.midY,
      ]
      if let p = point(true) { row["close"] = ["x": p.x, "y": p.y] }
      return row
    }
  }
  static func nativeTabs(_ f: Focus, _ bounds: CGRect) -> [TabTarget] {
    guard let app = f.app, !f.search, !f.hidden, app.isActive,
      let w = activeWindow(app), let rect = axRect(w), modal(f) == nil
    else { return [] }
    // Full-screen toolbars may have their own backing window above the
    // content rectangle. Only follow this focused window's AX descendants.
    let clip = attribute(w, "AXFullScreen") as? Bool == true ? bounds : bounds.intersection(rect)
    var pending = [w]
    var targets: [TabTarget] = []
    var seen = Set<AXUIElement>()
    let until = ProcessInfo.processInfo.systemUptime + 0.16
    for _ in 0..<120 {
      guard let node = pending.popLast() else { break }
      if !seen.insert(node).inserted { continue }
      if ProcessInfo.processInfo.systemUptime > until { return [] }
      let role = string(node, kAXRoleAttribute)
      if role != "AXTabGroup" {
        if ["AXWindow", "AXGroup", "AXToolbar", "AXSplitGroup"].contains(role) {
          pending.append(contentsOf: children(node).prefix(30))
        }
        continue
      }
      // A tab strip can contain groups of tabs, including other strips.
      // Follow structural wrappers only. Never look inside a tab's document.
      var strip = [(node, 0)]
      var remaining = 150
      while let (group, depth) = strip.popLast() {
        for tab in children(group).prefix(60) {
          if !seen.insert(tab).inserted { continue }
          remaining -= 1
          if remaining < 0 || ProcessInfo.processInfo.systemUptime > until { return [] }
          let role = string(tab, kAXRoleAttribute)
          if ["AXGroup", "AXTabGroup", "AXScrollArea", "AXSplitGroup"].contains(role) {
            if depth < 6 && attribute(tab, "AXHidden") as? Bool != true {
              strip.append((tab, depth + 1))
            }
            continue
          }
          guard
            (string(tab, kAXSubroleAttribute) == "AXTabButton"
              || ["AXTab", "AXTabButton"].contains(role)),
            let box = axRect(tab), !box.isEmpty, clip.contains(CGPoint(x: box.midX, y: box.midY)),
            pid(tab) == app.processIdentifier,
            attribute(tab, kAXEnabledAttribute) as? Bool != false,
            attribute(tab, "AXHidden") as? Bool != true
          else { continue }
          let title = label(tab)
          guard !title.isEmpty, !sensitive("", "", title) else { continue }
          let buttons = children(tab).prefix(10).filter { item in
            guard string(item, kAXRoleAttribute) == "AXButton", let r = axRect(item),
              !r.isEmpty, pid(item) == pid(tab),
              attribute(item, kAXEnabledAttribute) as? Bool != false,
              attribute(item, "AXHidden") as? Bool != true,
              box.contains(CGPoint(x: r.midX, y: r.midY)),
              clip.contains(CGPoint(x: r.midX, y: r.midY))
            else { return false }
            return string(item, kAXSubroleAttribute) == "AXCloseButton"
              || ["close", "close tab", "关闭", "关闭标签页", "关闭标签", "關閉", "關閉分頁"].contains(
                label(item).lowercased())
          }
          let active =
            (attribute(tab, kAXSelectedAttribute) as? Bool) == true
            || (attribute(tab, kAXValueAttribute) as? Bool) == true
          targets.append(
            TabTarget(
              node: tab, strip: node, close: buttons.count == 1 ? buttons[0] : nil,
              ref: "\(pid(tab)):\(CFHash(w)):\(CFHash(tab))", title: title, active: active, box: box
            ))
        }
      }
    }
    return targets.sorted { a, b in
      a.box.minY.rounded() == b.box.minY.rounded()
        ? a.box.minX < b.box.minX : a.box.minY < b.box.minY
    }
  }
  // A top-level event hit can be a container covering the whole window.
  // Do not click that container. Only invoke the exact tab control resolved
  // from the native strip, with the same unobscured owning surface.
  static func tabVisible(_ f: Focus, _ point: CGPoint, _ button: AXUIElement, _ strip: AXUIElement) -> Bool {
    guard let raw = at(point), pid(raw) == pid(button), !secure(raw) else { return false }
    let hit = control(raw, point)
    if CFEqual(hit, button) { return true }
    // A separate full-screen toolbar can expose a transparent hit group
    // next to its tab group. Require the *same* container and geometry.
    // Press the revalidated AX control, never the overlay or a screen pixel.
    if let app = f.app, let w = activeWindow(app),
      attribute(w, "AXFullScreen") as? Bool == true,
      let area = axRect(strip), area.contains(point),
      CFEqual(raw, strip) || (string(raw,kAXRoleAttribute) == "AXGroup"
        && axRect(raw).map({ matchesRect($0, area) }) == true
        && element(strip,kAXParentAttribute).map({ parent in
          children(parent).contains(where: { CFEqual($0, raw) })
        }) == true) {
      return true
    }
    guard
      ["AXWindow", "AXGroup", "AXToolbar", "AXTabGroup"].contains(string(hit, kAXRoleAttribute)),
      let window = surface(f, point),
      let owner = element(button, kAXWindowAttribute), CFEqual(window, owner)
    else { return false }
    return true
  }
  // Keep only opaque identities of windows previously seen in this session.
  static var recentWindows: [String: (Surface, TimeInterval)] = [:]

  // AXWindows is scoped to the active Space for some apps. A live AX
  // window may disappear from it while another Space is full-screen.
  // Reconcile the exact cached window with the window server, including
  // off-screen windows. Never choose a new window by title or by app alone.
  static func returnTarget(_ surface: Surface) throws -> (NSRunningApplication, AXUIElement) {
    guard let w = surface.window, let target = app(w),
      target.processIdentifier == surface.pid, !target.isTerminated,
      target.activationPolicy == .regular, string(w, kAXRoleAttribute) == "AXWindow"
    else { throw fail("surface_missing") }
    guard !sensitive(target.bundleIdentifier ?? "", target.localizedName ?? "", string(w, kAXTitleAttribute)),
      attribute(w, kAXMinimizedAttribute) as? Bool != true
    else { throw fail("surface_ineligible") }
    let root = AXUIElementCreateApplication(surface.pid)
    if (attribute(root, kAXWindowsAttribute) as? [AXUIElement])?.contains(where: { CFEqual($0, w) }) != true {
      guard [kAXFocusedWindowAttribute, kAXMainWindowAttribute].contains(where: { key in
        element(root, key).map { CFEqual($0, w) } == true
      }), let area = axRect(w),
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, surface.number) as? [Object],
        rows.contains(where: { row in
          guard row[kCGWindowOwnerPID as String] as? pid_t == surface.pid,
            row[kCGWindowNumber as String] as? CGWindowID == surface.number,
            row[kCGWindowLayer as String] as? Int == 0,
            let data = row[kCGWindowBounds as String] as? NSDictionary,
            let rect = CGRect(dictionaryRepresentation: data as CFDictionary)
          else { return false }
          return matchesRect(rect, area)
        })
      else { throw fail("surface_unverified") }
    }
    return (target, w)
  }
  // Compare only values requested by the planner with visible static text.
  // No browser internals, background content, form fields or clipboard.
  static func visibleReadings(_ values: [String], _ f: Focus, _ bounds: CGRect) -> [String?] {
    guard let app = f.app, let root = activeWindow(app), !values.isEmpty, values.count <= 6,
      values.allSatisfy({ !$0.isEmpty && $0.utf16.count <= 300 })
    else { return [] }
    func fold(_ value: String) -> String {
      String(value.map { "‐‑‒–—−﹣－".contains($0) ? Character("-") : $0 })
    }
    let needed = values.map(fold)
    var found = values.map { _ in Set<String>() }
    let until = ProcessInfo.processInfo.systemUptime + 0.22
    var stack = [root]
    var budget = 260
    while let item = stack.popLast() {
      budget -= 1
      if budget < 0 || ProcessInfo.processInfo.systemUptime > until { break }
      let role = string(item, kAXRoleAttribute)
      if [
        "AXSecureTextField", "AXTextArea", "AXTextField", "AXToolbar", "AXTabGroup", "AXMenu",
        "AXButton",
      ].contains(role) {
        continue
      }
      guard attribute(item, "AXHidden") as? Bool != true else { continue }
      if role != "AXStaticText" {
        stack.append(contentsOf: children(item).prefix(60).reversed())
        continue
      }
      guard let r = axRect(item), !r.isEmpty, bounds.contains(r), !secure(item) else { continue }
      let value = string(item, kAXValueAttribute)
      if value.isEmpty || value.utf16.count > 4096 { continue }
      let text = fold(value) as NSString
      for i in needed.indices {
        let range = text.range(of: needed[i], options: .literal)
        guard range.location != NSNotFound, range.length > 0 else { continue }
        let p = CGPoint(x: r.midX, y: r.midY)
        guard surface(f, p) != nil, let hit = at(p), pid(hit) == app.processIdentifier, !secure(hit)
        else { continue }
        var offset = 0
        while offset < text.length {
          let match = text.range(
            of: needed[i], options: .literal,
            range: NSRange(location: offset, length: text.length - offset))
          if match.location == NSNotFound { break }
          let exact = (value as NSString).substring(with: match)
          if fold(exact) == needed[i] { found[i].insert(exact) }
          offset = NSMaxRange(match)
        }
      }
    }
    return found.map { $0.count == 1 ? $0.first : nil }
  }
  static func surfaceAction(
    _ operation: String, _ a: Object, _ f: Focus, _ bounds: CGRect, _ stamp: String
  ) throws -> Object {
    let kind = a["kind"] as? String
    guard !f.search, !f.hidden, !holdingInput(), let app = f.app, app.isActive,
      !isSelfMe(app.bundleIdentifier ?? ""), modal(f) == nil
    else { throw fail("not_actionable") }
    let now = ProcessInfo.processInfo.systemUptime
    if operation == "visualTarget" && kind == "checkReadings", let values = a["values"] as? [String]
    {
      guard let s = windowSurface(f, bounds), s.ref == a["owner"] as? String else {
        throw fail("aim_moved")
      }
      let found = visibleReadings(values, f, bounds)
      guard focus().token == f.token, visualStamp() == stamp else { throw fail("aim_moved") }
      return ["values": found.map { $0 as Any? ?? NSNull() }]
    }
    if operation == "visualTarget" && kind == "inspectSurface" {
      guard let s = windowSurface(f, bounds), s.window != nil else { return [:] }
      recentWindows = recentWindows.filter { now - $0.value.1 < 180 }
      if recentWindows.count >= 8, let victim = recentWindows.min(by: { $0.value.1 < $1.value.1 }) {
        recentWindows.removeValue(forKey: victim.key)
      }
      recentWindows[s.ref] = (s, now)
      let tabs = nativeTabs(f, bounds)
      guard focus().token == f.token, visualStamp() == stamp else { throw fail("aim_moved") }
      return ["owner": s.ref, "tabs": tabs.map { $0.data }]
    }
    guard operation == "visualInput", let owner = a["owner"] as? String else {
      throw fail("not_actionable")
    }
    if kind == "returnWindow" {
      guard let (surface, seen) = recentWindows[owner], now - seen < 180
      else { throw fail("surface_expired") }
      let (target, w) = try returnTarget(surface)
      guard focus().token == f.token, stamp == visualStamp(), !holdingInput()
      else { throw fail("aim_moved") }
      try AwakenHost.check()
      _ = target.activate(options: [])
      _ = AXUIElementPerformAction(w, kAXRaiseAction as CFString)
      return ["stamp": stamp]
    }
    guard kind == "useTab", let id = a["ref"] as? String, let name = a["title"] as? String,
      let closing = a["closing"] as? Bool, let p = a["point"] as? Object,
      let x = p["x"] as? Double, let y = p["y"] as? Double,
      windowSurface(f, bounds)?.ref == owner,
      let t = nativeTabs(f, bounds).first(where: { $0.ref == id && $0.title == name }),
      let button = closing ? t.close : t.node, let pos = t.point(closing),
      abs(pos.x - x) < 2, abs(pos.y - y) < 2
    else { throw fail("surface_changed") }
    guard tabVisible(f, pos, button, t.strip) else { throw fail("surface_obscured") }
    guard focus().token == f.token, stamp == visualStamp(), !holdingInput()
    else { throw fail("aim_moved") }
    try AwakenHost.check()
    let result = AXUIElementPerformAction(button, kAXPressAction as CFString)
    guard result == .success || result == .cannotComplete else { throw fail("changed") }
    return ["stamp": stamp]
  }
  static func hasTabs(_ window: AXUIElement) -> Bool {
    var pending = [window]
    let deadline = ProcessInfo.processInfo.systemUptime + 0.10
    for _ in 0..<80 {
      guard let node = pending.popLast(), ProcessInfo.processInfo.systemUptime < deadline else {
        return false
      }
      let role = string(node, kAXRoleAttribute)
      if role == "AXTabGroup", let rect = axRect(node), !rect.isEmpty { return true }
      if ["AXWindow", "AXGroup", "AXToolbar", "AXSplitGroup"].contains(role) {
        pending.append(contentsOf: children(node).prefix(30))
      }
    }
    return false
  }
  static func shortcut(_ key: String, _ f: Focus) -> (CGKeyCode, CGEventFlags)? {
    guard ordinaryKeys(f) else { return nil }
    switch key {
    case "ShiftTab": return (48, .maskShift)
    case "PageUp": return (116, [])
    case "PageDown": return (121, [])
    case "SelectAll", "Undo", "Redo":
      guard let e = f.field, editable(e), pid(e) == f.app?.processIdentifier else { return nil }
      if key == "SelectAll" { return (0, .maskCommand) }
      return (6, key == "Redo" ? [.maskCommand, .maskShift] : .maskCommand)
    default:
      // These chords have unrelated meanings in editors and embedded views.
      // Only a live tab group in the active window can advertise tab navigation.
      guard let app = f.app, let win = activeWindow(app), hasTabs(win) else { return nil }
      switch key {
      case "NewTab": return (17, .maskCommand)
      case "NextTab": return (48, .maskControl)
      case "PreviousTab": return (48, [.maskControl, .maskShift])
      case "Back": return (33, .maskCommand)
      case "Forward": return (30, .maskCommand)
      default: return nil
      }
    }
  }

  static let keypadCodes: [Character: CGKeyCode] = [
    "0": 82, "1": 83, "2": 84, "3": 85, "4": 86, "5": 87, "6": 88, "7": 89, "8": 91, "9": 92,
    "+": 69, "-": 78, "*": 67, "/": 75, ".": 65, "=": 81,
  ]
  // Only expose local button facts. Names and positions are bound to this
  // exact window, never to an application identifier or a named keypad.
  static func visibleButtons(_ f: Focus, _ bounds: CGRect) -> (String, [String])? {
    guard ordinaryKeys(f), let app = f.app, let win = activeWindow(app),
      let area = axRect(win), area.intersects(bounds), f.field.map(editable) != true
    else { return nil }
    var labels = [String]()
    var identities = [String]()
    var nodes = [win]
    var visited = 0
    let until = ProcessInfo.processInfo.systemUptime + 0.45
    while let node = nodes.popLast(), visited < 180, ProcessInfo.processInfo.systemUptime < until {
      if AwakenHost.cancelled || secure(node) { return nil }
      visited += 1
      let role = string(node, kAXRoleAttribute)
      if role == "AXButton" {
        guard let r = axRect(node), area.intersects(r),
          bounds.contains(CGPoint(x: r.midX, y: r.midY)),
          attribute(node, kAXEnabledAttribute) as? Bool != false
        else { continue }
        let name = label(node).trimmingCharacters(in: .whitespacesAndNewlines)
        if name.isEmpty || name.count > 48 { continue }
        labels.append(name)
        identities.append("\(CFHash(node)):\(r):\(name)")
      } else if [
        "AXWindow", "AXGroup", "AXSplitGroup", "AXScrollArea", "AXLayoutArea", "AXUnknown",
        "AXGrid", "AXRow", "AXCell",
      ].contains(role) {
        nodes.append(contentsOf: children(node).prefix(100))
      }
    }
    guard !labels.isEmpty else { return nil }
    return ("\(app.processIdentifier)|\(CFHash(win))|\(identities.hashValue)|\(area)", labels)
  }
  static func observedExit(_ application: NSRunningApplication, stamp: String) async -> Object {
    for _ in 0..<16 {
      if application.isTerminated || stamp != visualStamp() || Task.isCancelled
        || AwakenHost.cancelled
      {
        break
      }
      try? await Task.sleep(for: .milliseconds(50))
    }
    return ["stamp": stamp, "exited": application.isTerminated]
  }
  static func handle(_ operation: String, _ request: Object) async throws -> Object {
    watchEscape()
    guard AXIsProcessTrusted(), CGPreflightPostEventAccess(), CGPreflightScreenCaptureAccess()
    else { throw fail("permission") }
    guard let bounds = decodeRect(request["display"]) else { throw fail("screen") }
    AXUIElementSetMessagingTimeout(system, 0.28)
    if operation == "visualDisplay" {
      // Placement only, including while the voice link is idle. Never
      // request a screenshot, a window title or an editor's contents here.
      guard let app = NSWorkspace.shared.frontmostApplication, app.isActive,
        !isSelfMe(app.bundleIdentifier ?? ""), let win = activeWindow(app),
        let rect = axRect(win), rect.width >= 64, rect.height >= 40
      else { return [:] }
      let options = NSScreen.screens.compactMap { screen -> CGRect? in
        guard let id = screen.deviceDescription[NSDeviceDescriptionKey("NSScreenNumber")] as? NSNumber
        else { return nil }
        return CGDisplayBounds(id.uint32Value)
      }
      guard let target = primaryScreen(rect, options, preferred:bounds),
        !matchesRect(target,bounds), app.isActive else { return [:] }
      return ["foregroundDisplay":payloadRect(target)]
    }
    if operation == "visualFrame" {
      return try await frame(bounds, follow: request["follow"] as? Bool == true)
    }
    // A menu can dismiss itself or switch focus without closing its window.
    // Recheck just the original surface, never capture the app behind it.
    if operation == "visualTarget", let probe = request["action"] as? Object,
      probe["kind"] as? String == "windowClosed", let token = probe["ref"] as? String
    {
      let ids = token.split(separator: ":")
      guard ids.count == 2, let pid = pid_t(ids[0]), pid > 0,
        let id = CGWindowID(ids[1]), id != kCGNullWindowID,
        let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, id) as? [Object]
      else { return ["closed": false] }
      return [
        "closed": !rows.contains {
          $0[kCGWindowOwnerPID as String] as? pid_t == pid
            && $0[kCGWindowIsOnscreen as String] as? Bool == true
        }
      ]
    }
    var f = focus()
    guard !f.hidden, f.token == request["focus"] as? String else { throw fail("aim_moved") }
    guard let stamp = request["stamp"] as? String, stamp == visualStamp() else {
      throw fail("intervened")
    }
    guard let action = request["action"] as? Object, let kind = action["kind"] as? String else {
      throw fail("target")
    }
    let point = (action["point"] as? Object).flatMap { data -> CGPoint? in
      guard let x = data["x"] as? Double, let y = data["y"] as? Double else { return nil }
      return CGPoint(x: x, y: y)
    }
    if let point, !bounds.contains(point) { throw fail("target") }
    if operation == "visualTarget" && (kind == "type" || kind == "click" || kind == "doubleClick") {
      await exposeControls(f, needsEditor: kind == "type")
      guard visualStamp() == stamp else { throw fail("intervened") }
    }
    f = focus()
    guard f.token == request["focus"] as? String, !f.hidden else { throw fail("aim_moved") }
    try AwakenHost.check()
    if ["inspectSurface","useTab","returnWindow","checkReadings"].contains(kind) {
      return try surfaceAction(operation,action,f,bounds,stamp)
    }
    if action["focusOnly"] as? Bool == true {
      guard kind == "click", let point else { throw fail("not_actionable") }
      return try await focusVisibleWindow(operation, request, f, bounds, point, stamp)
    }
    if kind == "window" {
      return try await operateWindow(operation, request, action, f, bounds, stamp)
    }
    if operation == "visualTarget", kind == "prepareEditor" {
      await exposeControls(f, needsEditor: false)
      return [:]
    }
    if operation == "visualTarget", kind == "entry" {
      return locate(kind, f, action["name"] as? String ?? "", bounds)
    }
    if kind == "key", action["key"] as? String == "KeySequence" {
      guard let text = action["text"] as? String, !text.isEmpty, text.utf8.count <= 48,
        text.allSatisfy({ keypadCodes[$0] != nil }),
        let (proof, labels) = visibleButtons(f, bounds),
        let front = f.app, let original = activeWindow(front)
      else { throw fail("not_actionable") }
      if operation == "visualTarget" {
        return [
          "fence": proof, "application": f.name, "label": "", "role": "ControlGroup",
          "buttonLabels": labels,
          "editable": false, "protected": false, "search": false, "launcher": false,
        ]
      }
      guard proof == request["fence"] as? String else { throw fail("aim_moved") }
      for c in text {
        let now = focus()
        guard !Task.isCancelled, stamp == visualStamp(), !holdingInput(), now.token == f.token,
          ordinaryKeys(now),
          now.field.map(editable) != true, let window = activeWindow(front),
          CFEqual(window, original),
          let code = keypadCodes[c]
        else { throw fail("intervened") }
        try keyboard(code, .maskNumericPad, String(c))
        try await Task.sleep(for: .milliseconds(19))
      }
      return ["stamp": stamp]
    }
    if kind == "key", action["key"] as? String == "QuitApp" {
      guard let item = quitMenu(f), let target = f.app else { throw fail("target") }
      let name = label(item)
      let id = "\(target.processIdentifier)|AXMenuItem|\(name)|cmdQ"
      if operation == "visualTarget" {
        return [
          "fence": id, "application": f.name, "aliases": alternateNames(target.bundleURL),
          "label": name,
          "role": "AXMenuItem", "editable": false, "protected": false, "search": false,
          "launcher": false,
        ]
      }
      guard id == request["fence"] as? String, focus().token == f.token, stamp == visualStamp(),
        !holdingInput()
      else { throw fail("changed") }
      let pressed = AXUIElementPerformAction(item, kAXPressAction as CFString)
      guard pressed == .success || pressed == .cannotComplete || target.isTerminated else {
        throw fail("changed")
      }
      return await observedExit(target, stamp: stamp)
    }
    let editorPoint = (action["editorPoint"] as? Object).flatMap { data -> CGPoint? in
      guard let x = data["x"] as? Double, let y = data["y"] as? Double else { return nil }
      let p = CGPoint(x: x, y: y)
      return bounds.contains(p) ? p : nil
    }
    let rawHit = point.flatMap(at)
    let anchored = kind == "type" && visualField(f, editorPoint)
    let e =
      rawHit ?? (point == nil ? f.field : point.flatMap { surface(f, $0) })
      ?? (anchored ? editorPoint.flatMap { surface(f, $0) } : nil)
    let visualEditor =
      kind == "type" && !f.search && !(f.field.map(editable) ?? false)
      && anchored
    if kind != "search" && e == nil { throw fail("not_actionable") }
    let owner = app(e)
    let ownerID = owner?.bundleIdentifier ?? ""
    let search =
      isSearch(owner)
      || (f.search && ownerID == "com.apple.campo" && pid(e) == f.app?.processIdentifier)
    let dock = ownerID == "com.apple.dock"
    var role = ""
    var name = ""
    var canType = false
    var launcher = false
    var hit = e
    if let e, kind != "search" {
      guard !secure(e), !sensitive(ownerID, owner?.localizedName ?? ""),
        ownerID != "com.apple.campo" || search
      else {
        throw fail("protected")
      }
      if let point {
        if !dock && !search { hit = control(e, point) }
        for _ in 0..<4 {
          guard let node = hit else { break }
          guard !secure(node) else { throw fail("protected") }
          let base = string(node, kAXRoleAttribute)
          role = string(node, kAXSubroleAttribute)
          if role.isEmpty || role == "AXUnknown" || base == "AXMenuItem" { role = base }
          if ["AXWindow", "AXApplication"].contains(base) {
            role = base
            break
          }
          if let rect = axRect(node), !rect.contains(point) { break }
          if ownerID == "com.apple.finder", let w = element(node, kAXWindowAttribute),
            applicationsWindow(w),
            let item = finderItem(node), let area = axRect(item.node),
            area.insetBy(dx: -32, dy: -4).contains(point)
          {
            name = item.name
            hit = item.node
            launcher = true
            role = "AXApplicationIcon"
            break
          }
          let s = label(node)
          if !s.isEmpty && name.isEmpty { name = s }
          canType = editable(node)
          if dock {
            launcher = role == "AXApplicationDockItem"
            break
          }
          if search {
            launcher = searchApp(node)
            if launcher {
              let title = resultLabel(node)
              if !title.isEmpty { name = title }
              break
            }
            if ["AXRow", "AXCell"].contains(role) { break }
          } else if canType || !name.isEmpty
            || [
              "AXTab", "AXTabButton", "AXButton", "AXLink", "AXMenuItem", "AXCheckBox",
              "AXCloseButton", "AXRadioButton",
              "AXPopUpButton", "AXWebArea", "AXToolbar", "AXImage",
            ].contains(role)
          {
            break
          }
          guard let parent = element(node, kAXParentAttribute),
            !["AXWindow", "AXApplication"].contains(string(parent, kAXRoleAttribute))
          else { break }
          hit = parent
        }
      } else {
        role = string(e, kAXRoleAttribute)
        name = label(e)
        canType = editable(e) || search || visualEditor
        guard !isSelfMe(ownerID), pid(e) == f.app?.processIdentifier else {
          throw fail("aim_moved")
        }
        if kind == "type" && !canType { throw fail("target") }
        if let r = axRect(e), !r.intersects(bounds) { throw fail("aim_moved") }
      }
      if dock && kind != "move" && !launcher && role != "AXMenuItem" { throw fail("protected") }
      if search && point != nil && kind != "move" && !launcher { throw fail("protected") }
    }
    let draft = action["expectedDraft"] as? String
    func draftVerified(_ text: String, _ focus: Focus) -> Bool {
      if let field = focus.field, editable(field) { return matchesDraft(text, focus) }
      return action["verifiedPixels"] as? Bool == true && visualField(focus, editorPoint)
    }
    let returnOnly = kind == "key" && action["key"] as? String == "SubmitDraft"
    let useReturn = action["useReturn"] as? Bool == true
    if returnOnly && !useReturn { throw fail("protected") }
    let validDraft =
      draft.map {
        draftVerified($0, f) && (kind == "click" || returnOnly) && !dock && !search
          && pid(e) == f.app?.processIdentifier
      } ?? false
    if draft != nil && !validDraft { throw fail("draft") }
    let canReturn =
      validDraft && matchesDraft(draft ?? "", f) && ordinaryKeys(f)
      && advertisesReturn(f.field, returnOnly ? nil : hit)
    let fieldCheck = action["fieldCheck"] as? String
    let valueMatches =
      fieldCheck.map { value in
        guard canType, let node = hit, editable(node), pid(node) == f.app?.processIdentifier,
          let current = attribute(node, kAXValueAttribute) as? String
        else { return false }
        return current == value
      } ?? false
    let findField =
      canType
      && (role == "AXSearchField"
        || hit.map { string($0, kAXSubroleAttribute) == "AXSearchField" } == true
        || name.range(
          of: #"查找|页内搜索|find in|^find$|search in"#, options: [.caseInsensitive, .regularExpression])
          != nil)
    if kind == "key" && action["key"] as? String == "ClearEditor" {
      guard !search, !dock, ordinaryKeys(f), point == nil, canType,
        ["AXTextArea","AXTextField"].contains(role), !findField else { throw fail("not_actionable") }
    } else if kind == "key", let key = action["key"] as? String,
      !["Find", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "SubmitDraft"]
        .contains(key),
      shortcut(key, f) == nil
    {
      throw fail("not_actionable")
    }
    let visual =
      visualEditor
      || (point.map { p in
        !dock && !search && !launcher && !canType && pid(e) == f.app?.processIdentifier
          && (name.isEmpty
            || [
              "AXWindow", "AXGroup", "AXApplication", "AXWebArea", "AXScrollArea", "AXImage",
              "AXUnknown", "AXStaticText", "AXGenericElement", "AXLayoutArea", "AXDocument", "AXCanvas",
            ].contains(role))
          && surface(f, p) != nil
      } ?? false)
    if action["requireRunning"] as? Bool == true {
      guard dock, launcher, let hit,
        attribute(hit, "AXIsApplicationRunning") as? Bool == true
      else { throw fail("aim_moved") }
    }
    let row = role == "AXMenuItem" ? visibleMenu(bounds, f, matching: hit).first : nil
    let boundMenu = row?.icon == true ? row?.owner : nil
    if dock && role == "AXMenuItem" && boundMenu == nil { throw fail("aim_moved") }
    if let required = action["dockOwner"] as? String, required != boundMenu {
      throw fail("changed")
    }
    // Spotlight on macOS 26 exposes a selected application row as disabled.
    // Only the row itself supports Return. Never relax the check for another
    // result, an arbitrary disabled button or even a different selected item.
    let selectedLaunch: Bool = {
      guard kind == "click" || kind == "doubleClick", launcher, search, f.search,
        let node = hit, pid(node) == f.app?.processIdentifier,
        let expected = action["selectedLaunch"] as? String, !expected.isEmpty,
        expected == name, expected == resultLabel(node), !sensitive("", name),
        let field = f.field, spotlightField(field, app(field)),
        attribute(node, kAXSelectedAttribute) as? Bool == true,
        let box = axRect(node), let point, box.contains(point)
      else { return false }
      let identifier = string(node, kAXIdentifierAttribute)
      return identifier.hasPrefix("Identifier:ResultCell,")
        && identifier.hasSuffix(",Bundle:com.apple.applications")
    }()
    if action["selectedLaunch"] != nil && !selectedLaunch { throw fail("aim_moved") }
    if ["click", "doubleClick", "rightClick", "hold"].contains(kind), let node = hit,
      attribute(node, kAXEnabledAttribute) as? Bool == false && !selectedLaunch
    {
      throw fail("not_actionable")
    }
    let inlineState: Bool? = {
      guard ["AXCheckBox", "AXSwitch", "AXRadioButton"].contains(role), let hit,
        let value = attribute(hit, kAXValueAttribute)
      else { return nil }
      // Web views can expose the binary AX value as a string.
      if let n = value as? NSNumber {
        if n == 0 { return false }
        if n == 1 { return true }
      }
      if let text = value as? String {
        if text == "0" || text == "false" { return false }
        if text == "1" || text == "true" { return true }
      }
      return nil  // mixed or unavailable
    }()
    let area = hit.flatMap(axRect) ?? .zero
    let menuID =
      row.map { "\($0.owner)|\($0.path)|\($0.submenu)|\(String(describing:$0.checked))" } ?? ""
    let boundIcon = boundMenu != nil ? dockMenu?.item : (dock && launcher ? hit : nil)
    let ownerRef = boundIcon.flatMap { dockRef($0) } ?? ""
    // A bound form field must have the same identity when located by
    // point, focused for typing and read back for verification.
    let editorID = (canType || kind == "type") ? hit.map { String(CFHash($0)) } ?? "" : ""
    let fence =
      "\(editorID)|\(pid(e))|\(ownerRef)|\(menuID)|\(String(describing: inlineState))|\(role)|\(name)|\(Int(area.minX)),\(Int(area.minY)),\(Int(area.width)),\(Int(area.height))"
    if operation == "visualTarget" {
      var aliases: [String] = []
      if dock && launcher, let hit, kind == "rightClick" {
        aliases = alternateNames(attribute(hit, kAXURLAttribute) as? URL)
      } else if role == "AXMenuItem" && !dock {
        aliases = alternateNames(owner?.bundleURL)
      }
      var info: Object = [
        "aliases": aliases, "dockOwner": boundMenu ?? "",
        "fence": fence,
        "application": kind == "search" ? "Desktop" : owner?.localizedName ?? "Desktop",
        "label": name, "role": role, "editable": canType, "protected": false, "search": search,
        "webButton": role == "AXButton" && hit.map(inWebArea) == true,
        "multiline": canType && !search && hit.map(multiline) == true,
        "launcher": launcher, "visual": visual, "matchesDraft": validDraft,
        "canReturn": canReturn, "valueMatches": valueMatches, "findField": findField,
      ]
      if dock && launcher, let item = hit { info["ownerRef"] = dockRef(item) }
      if boundMenu != nil, let app = dockMenu { info["ownerRef"] = dockRef(app.item) }
      info["menuPath"] = row?.path
      info["checked"] = row?.checked ?? inlineState
      // This identity is independent of the changing value. The dispatch
      // fence above must continue to bind the original value as well.
      if inlineState != nil, let hit {
        info["toggleRef"] =
          "\(pid(e))|\(CFHash(hit))|\(role)|\(name)|\(area)"
      }
      info["submenu"] = row?.submenu
      return info
    }
    guard focus().token == f.token else { throw fail("aim_moved") }
    // No input has been attempted at this boundary. Keep it distinct from
    // a later AX error where we may have activated the target already.
    guard request["fence"] as? String == fence else { throw fail("aim_moved") }
    if let expected = action["choiceSurface"] as? String {
      guard kind == "click", let hit, pid(hit) == f.app?.processIdentifier,
        string(hit, kAXRoleAttribute) == "AXButton",
        attribute(hit, kAXEnabledAttribute) as? Bool != false,
        (modal(f)?.ref ?? "") == expected, !IsSecureEventInputEnabled()
      else { throw fail("aim_moved") }
    }
    guard visualStamp() == stamp, !holdingInput()
    else { throw fail("intervened") }
    if fieldCheck != nil && !valueMatches { throw fail("focus_changed") }
    if useReturn {
      let now = focus()
      guard canReturn, validDraft, let text = draft, now.token == f.token, matchesDraft(text, now),
        let first = f.field, let current = now.field, CFEqual(first, current),
        ordinaryKeys(now), advertisesReturn(current, returnOnly ? nil : hit)
      else { throw fail("not_actionable") }
      guard stamp == visualStamp(), !holdingInput() else { throw fail("intervened") }
      try keyboard(36)
      return ["stamp": stamp]
    }
    switch kind {
    case "search":
      try await systemSearch(
        action["text"] as? String ?? "", bounds: bounds,
        replacing: action["replaceSearch"] as? Bool == true)
    case "type":
      try type(action["text"] as? String ?? "", pid(e), search: search, anchor: editorPoint, editor: f.field,
        documentText: visualEditor && action["documentText"] as? Bool == true)
    case "key":
      if action["key"] as? String == "ClearEditor" {
        try await clearEditor(f, stamp)
        break
      }
      if let key = action["key"] as? String,
        !["Find", "Escape", "Tab", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].contains(key)
      {
        guard let pair = shortcut(key, f), focus().token == f.token, visualStamp() == stamp,
          !holdingInput()
        else { throw fail("not_actionable") }
        try keyboard(pair.0, pair.1)
        break
      }
      if action["key"] as? String == "Find" {
        guard !search, !dock, f.app?.activationPolicy == .regular else { throw fail("protected") }
        try keyboard(3, .maskCommand)
        break
      }
      guard let key = action["key"] as? String,
        ["Tab", "Escape", "ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].contains(key),
        let code = keyCode(key)
      else { throw fail("protected") }
      try keyboard(code)
    case "move", "click", "rightClick", "doubleClick", "scroll", "drag", "hold":
      guard let point, let e else { throw fail("target") }
      // The aim overlay has already reached the actual target. Use its
      // accessible press action when possible. Keep clicks and drags local to the app.
      let pressed = kind == "click" || kind == "doubleClick"
      let node = hit ?? e
      let pressable = (attribute(node, kAXEnabledAttribute) as? Bool != false)
      var actions: CFArray?
      AXUIElementCopyActionNames(node, &actions)
      try AwakenHost.check()
      if kind == "rightClick" && dock {
        dockMenu = nil
        let iconURL = attribute(node, kAXURLAttribute) as? URL
        let target = iconURL.flatMap { url in
          NSWorkspace.shared.runningApplications.first { $0.bundleURL == url }
        }
        guard launcher, pressable, ((actions as? [String]) ?? []).contains(kAXShowMenuAction),
          AXUIElementPerformAction(node, kAXShowMenuAction as CFString) == .success
        else { throw fail("target") }
        dockMenu = (node, name, target, ProcessInfo.processInfo.systemUptime)
      } else if kind == "click" || kind == "move", let row, row.submenu {
        // A process-directed pointer move need not open a native menu.
        // Expand a verified parent, never activate a leaf on hover.
        guard pressable, CFEqual(node, row.node),
          let branch = children(node).first(where: { string($0, kAXRoleAttribute) == "AXMenu" })
        else { throw fail("aim_moved") }
        let path = row.path + [label(node)]
        if let rect = axRect(branch), !rect.isEmpty, rect.intersects(bounds),
          visibleMenu(bounds, f).contains(where: { $0.owner == row.owner && $0.path == path })
        {
          return ["stamp": stamp]
        }
        guard stamp == visualStamp(), focus().token == f.token, !holdingInput(),
          let now = at(point), CFEqual(control(now, point), node)
        else { throw fail("aim_moved") }
        let actionName =
          ((actions as? [String]) ?? []).contains(kAXShowMenuAction)
          ? kAXShowMenuAction : kAXPressAction
        try AwakenHost.check()
        guard AXUIElementPerformAction(node, actionName as CFString) == .success else {
          throw fail("changed")
        }
      } else if selectedLaunch {
        // Spotlight uses a non-pressable result cell even for an active app.
        // Activate ONLY the verified selected application under the pointer.
        guard !name.isEmpty, !sensitive("", name), let field = f.field,
          spotlightField(field, app(field)),
          focus().token == f.token, visualStamp() == stamp, !holdingInput(),
          (attribute(node, kAXSelectedAttribute) as? Bool) == true,
          resultLabel(node) == name, searchApp(node)
        else { throw fail("aim_moved") }
        try keyboard(36)
      } else if pressed && launcher && role == "AXApplicationIcon" && kind == "doubleClick" {
        guard let item = element(node, kAXParentAttribute),
          string(item, kAXRoleAttribute) == "AXGroup",
          AXUIElementPerformAction(item, "AXOpen" as CFString) == .success
        else { throw fail("target") }
      } else if pressed && canType && !search && kind == "click"
        && string(node, kAXRoleAttribute) == "AXTextField"
        && (attribute(node, kAXFocusedAttribute) as? Bool) != true && supportsFocus(node)
      {
        guard
          AXUIElementSetAttributeValue(node, kAXFocusedAttribute as CFString, kCFBooleanTrue)
            == .success
        else { throw fail("target") }
      } else if pressed && pressable && !visual && (kind == "click" || launcher)
        && ((actions as? [String]) ?? []).contains(kAXPressAction)
      {
        guard AXUIElementPerformAction(node, kAXPressAction as CFString) == .success else {
          throw fail("changed")
        }
      } else {
        guard pressable, !dock else { throw fail("not_actionable") }
        let dest = pid(e)
        guard dest > 0 else { throw fail("not_actionable") }
        // AXWindowNumber is optional. AppKit may ignore PID-directed events
        // if the actual window number is absent. Resolve only the hit window.
        let windowID: Int64? = {
          guard let w = element(e, kAXWindowAttribute) else { return nil }
          if let id = attribute(w, "AXWindowNumber") as? Int64, id > 0 { return id }
          guard let expected = axRect(w),
            let records = CGWindowListCopyWindowInfo(
              [.optionOnScreenOnly, .excludeDesktopElements],
              kCGNullWindowID) as? [Object]
          else { return nil }
          for record in records {
            guard record[kCGWindowOwnerPID as String] as? pid_t == dest,
              let id = record[kCGWindowNumber as String] as? UInt32,
              let data = record[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: data as CFDictionary),
              rect.contains(point), matchesRect(expected, rect)
            else { continue }
            return Int64(id)
          }
          return nil
        }()
        func post(_ event: CGEvent, _ at: CGPoint? = nil) {
          event.flags = []
          event.location = at ?? point
          if let wid = windowID {
            event.setIntegerValueField(.mouseEventWindowUnderMousePointer, value: wid)
            event.setIntegerValueField(
              .mouseEventWindowUnderMousePointerThatCanHandleThisEvent, value: wid)
          }
          event.postToPid(dest)
        }
        func route(_ events: [CGEvent]) async throws {
          try await AwakenDesktop.route(events, at: point, stamp: stamp) {
            let now = focus()
            guard dest == f.app?.processIdentifier, !now.hidden, now.token == f.token,
              draft.map({ draftVerified($0, now) }) ?? true
            else { return false }
            if let actual = at(point) {
              return !secure(actual)
                && (CFEqual(actual, e) || CFEqual(control(actual, point), node))
            }
            guard rawHit == nil, let window = surface(now, point) else { return false }
            return CFEqual(window, e)
          }
        }
        if kind == "rightClick" {
          guard !search, !secure(node),
            let down = CGEvent(
              mouseEventSource: nil,
              mouseType: .rightMouseDown, mouseCursorPosition: point, mouseButton: .right),
            let up = CGEvent(
              mouseEventSource: nil, mouseType: .rightMouseUp,
              mouseCursorPosition: point, mouseButton: .right)
          else { throw fail("target") }
          for event in [down, up] {
            event.setIntegerValueField(.mouseEventButtonNumber, value: 1)
            event.setIntegerValueField(.mouseEventClickState, value: 1)
          }
          try await route([down, up])
        } else if kind == "drag" || kind == "hold" {
          guard !dock, !search, !launcher, !secure(node), dest == f.app?.processIdentifier,
            let win = element(e, kAXWindowAttribute), let front = f.app,
            let top = activeWindow(front), CFEqual(win, top),
            let startNode = at(point), !secure(startNode), pid(startNode) == dest,
            CFEqual(startNode, e) || CFEqual(control(startNode, point), node)
          else { throw fail("not_actionable") }
          var finish: CGPoint?
          if kind == "drag" {
            guard let end = action["end"] as? Object, let x = end["x"] as? Double,
              let y = end["y"] as? Double
            else { throw fail("not_actionable") }
            let final = CGPoint(x: x, y: y)
            guard bounds.contains(final), let e2 = at(final), pid(e2) == dest, !secure(e2),
              let w2 = element(e2, kAXWindowAttribute), CFEqual(win, w2)
            else { throw fail("not_actionable") }
            if let expected = action["dropFence"] as? String {
              let canvas = visual && !canType && ["AXWebArea", "AXCanvas", "AXLayoutArea"].contains(role)
                && expected == fence && area.contains(point) && area.contains(final)
              guard canvas || [
                "AXRow", "AXCell", "AXTab", "AXTabButton", "AXOutlineItem", "AXListItem", "AXIcon",
              ].contains(role) else { throw fail("not_actionable") }
              var probe = request
              probe["action"] = ["kind": "move", "point": end] as Object
              let other = try await handle("visualTarget", probe)
              guard other["fence"] as? String == expected,
                let destinationRole = other["role"] as? String,
                (canvas ? (other["visual"] as? Bool == true && destinationRole == role) : [
                  "AXRow", "AXCell", "AXTab", "AXTabButton", "AXOutlineItem", "AXListItem",
                  "AXIcon", "AXList", "AXOutline", "AXTable",
                ].contains(destinationRole)),
                other["launcher"] as? Bool == false, other["search"] as? Bool == false
              else { throw fail("not_actionable") }
            } else {
              guard ["AXSlider", "AXTextArea", "AXTextField", "AXScrollBar"].contains(role),
                area.contains(final),
                CFEqual(control(e2, final), node) || CFEqual(e2, node)
              else { throw fail("not_actionable") }
            }
            finish = final
          }
          let before = gestureValue(node, role)
          try await gesture(at: point, end: finish, focus: f, stamp: stamp)
          if finish != nil, let before {
            for _ in 0..<4 {
              try await Task.sleep(for: .milliseconds(35))
              guard visualStamp() == stamp else { throw fail("intervened") }
              if let after = gestureValue(node, role), after != before {
                return ["stamp": stamp, "verified": true]
              }
            }
          }
        } else if kind == "scroll" {
          guard let y = action["deltaY"] as? Int, abs(y) <= 1000,
            let ev = CGEvent(
              scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 2, wheel1: Int32(-y),
              wheel2: 0, wheel3: 0)
          else { throw fail("target") }
          try await route([ev])
        } else {
          var clicks: [CGEvent] = []
          for i in 1...(kind == "doubleClick" ? 2 : 1) {
            let types: [CGEventType] = pressed ? [.leftMouseDown, .leftMouseUp] : [.mouseMoved]
            for t in types {
              guard
                let ev = CGEvent(
                  mouseEventSource: nil, mouseType: t, mouseCursorPosition: point,
                  mouseButton: .left)
              else { throw fail("target") }
              ev.setIntegerValueField(.mouseEventClickState, value: Int64(i))
              if pressed && !search && !launcher && dest == f.app?.processIdentifier {
                clicks.append(ev)
              } else {
                post(ev)
              }
            }
          }
          if !clicks.isEmpty { try await route(clicks) }
        }
      }
    default: throw fail("target")
    }
    if kind == "click", visual, !dock, !search, let point {
      editorClick = (point, focus().token, stamp, ProcessInfo.processInfo.systemUptime)
    } else if kind != "type" {
      editorClick = nil
    }
    if kind == "click", action["observeExit"] as? Bool == true, boundMenu != nil,
      let marker = dockMenu, let target = marker.owner
    {
      dockMenu = nil
      return await observedExit(target, stamp: stamp)
    }
    try await Task.sleep(for: .milliseconds(["type", "key", "search"].contains(kind) ? 70 : 32))
    guard visualStamp() == stamp else { throw fail("intervened") }
    return ["stamp": stamp]
  }
}

// Operate only the foreground surface on the shared display. AX can be
// missing even for a visible window. A single ordinary on-screen surface is
// sufficient to identify it, but not to invent accessibility controls.
extension AwakenDesktop {
  struct Surface {
    let pid: pid_t
    let number: CGWindowID
    let rect: CGRect
    let window: AXUIElement?
    var ref: String { "\(pid):\(number)" }
  }
  static func visibleArea(_ display: CGRect) -> CGRect {
    let y = CGDisplayBounds(CGMainDisplayID()).height
    func flip(_ r: CGRect) -> CGRect {
      CGRect(x: r.minX, y: y - r.maxY, width: r.width, height: r.height)
    }
    guard let screen = NSScreen.screens.first(where: { matchesRect(flip($0.frame), display) })
    else { return display }
    return display.intersection(flip(screen.visibleFrame)).integral
  }
  // Targeting an editor in another visible window is a two-stage action.
  // First raise that exact surface, without pressing the control underneath.
  // A fresh frame and separate field check are required to insert anything.
  static func focusVisibleWindow(
    _ operation: String, _ request: Object, _ f: Focus, _ bounds: CGRect,
    _ point: CGPoint, _ stamp: String
  ) async throws -> Object {
    guard !f.search, !f.hidden, bounds.contains(point), let hit = at(point), !secure(hit),
      let owner = app(hit), owner.activationPolicy == .regular,
      let name = owner.localizedName, !sensitive(owner.bundleIdentifier ?? "", name),
      let window = element(hit,kAXWindowAttribute) ?? (string(hit,kAXRoleAttribute) == "AXWindow" ? hit : nil),
      pid(window) == owner.processIdentifier, attribute(window, "AXModal") as? Bool != true,
      string(window,kAXSubroleAttribute) == "AXStandardWindow",
      let area = axRect(window), area.contains(point),
      let records = CGWindowListCopyWindowInfo([.optionOnScreenOnly,.excludeDesktopElements],kCGNullWindowID) as? [Object],
      let row = records.first(where: { r in
        guard r[kCGWindowLayer as String] as? Int == 0,
          (r[kCGWindowAlpha as String] as? Double ?? 1) > 0.01,
          let data = r[kCGWindowBounds as String] as? NSDictionary,
          let rect = CGRect(dictionaryRepresentation:data as CFDictionary) else {return false}
        return rect.contains(point)
      }),
      row[kCGWindowOwnerPID as String] as? pid_t == owner.processIdentifier,
      let number = row[kCGWindowNumber as String] as? CGWindowID,
      let data = row[kCGWindowBounds as String] as? NSDictionary,
      let rect = CGRect(dictionaryRepresentation:data as CFDictionary), matchesRect(area,rect),
      !sensitive(owner.bundleIdentifier ?? "",name,row[kCGWindowName as String] as? String ?? ""),
      !owner.isActive || activeWindow(owner).map({ !CFEqual($0,window) }) == true
    else { throw fail("not_actionable") }
    let ref = "\(owner.processIdentifier):\(number)"
    let fence = "raise|\(ref)|\(rect)"
    if operation == "visualTarget" {
      return ["role":"WindowSurface","label":name,"application":name,"focusRef":ref,
        "protected":false,"editable":false,"search":false,"launcher":false,"fence":fence]
    }
    guard operation == "visualInput", request["fence"] as? String == fence,
      focus().token == f.token, !holdingInput(), visualStamp() == stamp,
      let current = at(point),pid(current)==owner.processIdentifier,!secure(current)
    else { throw fail("aim_moved") }
    try AwakenHost.check()
    _ = AXUIElementPerformAction(window,kAXRaiseAction as CFString)
    if !owner.isActive { _ = owner.activate(options: []) }
    return ["stamp":stamp]
  }
  static func windowSurface(_ f: Focus, _ bounds: CGRect) -> Surface? {
    guard let app = f.app, app.activationPolicy == .regular, app.isActive, !f.search, !f.hidden,
      !sensitive(app.bundleIdentifier ?? "", f.name),
      let rows = CGWindowListCopyWindowInfo(
        [.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [Object]
    else { return nil }
    let owner = app.processIdentifier
    let w = activeWindow(app)
    let ax = w.flatMap(axRect)
    var candidates: [Surface] = []
    for r in rows
    where r[kCGWindowOwnerPID as String] as? pid_t == owner
      && r[kCGWindowLayer as String] as? Int == 0
    {
      guard let id = r[kCGWindowNumber as String] as? UInt32,
        let data = r[kCGWindowBounds as String] as? NSDictionary,
        let rect = CGRect(dictionaryRepresentation: data as CFDictionary),
        rect.width >= 64, rect.height >= 40, (r[kCGWindowAlpha as String] as? Double ?? 1) > 0
      else { continue }
      if let ax, !matchesRect(ax, rect) { continue }
      guard bounds.intersects(rect),
        !sensitive(app.bundleIdentifier ?? "", f.name, r[kCGWindowName as String] as? String ?? "")
      else { return nil }
      candidates.append(Surface(pid: owner, number: id, rect: rect, window: ax != nil ? w : nil))
    }
    guard candidates.count == 1 else { return nil }
    return candidates.first
  }
  static func surfaceRect(_ s: Surface) -> CGRect? {
    guard let rows = CGWindowListCopyWindowInfo(.optionIncludingWindow, s.number) as? [Object],
      let row = rows.first, row[kCGWindowOwnerPID as String] as? pid_t == s.pid,
      row[kCGWindowIsOnscreen as String] as? Bool == true,
      let data = row[kCGWindowBounds as String] as? NSDictionary
    else { return nil }
    return CGRect(dictionaryRepresentation: data as CFDictionary)
  }
  // Resolve a real menu item instead of blindly sending Command-W. A generic
  // Close is considered only if the app exposes no window close button and
  // no competing tab/document command.
  static func windowCloseItem(_ s: Surface, menuOnly: Bool) -> (AXUIElement, String)? {
    if !menuOnly, let win = s.window, let button = element(win, kAXCloseButtonAttribute),
      pid(button) == s.pid, attribute(button, kAXEnabledAttribute) as? Bool != false,
      let r = axRect(button), r.intersects(s.rect)
    {
      return (button, "closeButton")
    }
    let app = AXUIElementCreateApplication(s.pid)
    guard let bar = element(app, kAXMenuBarAttribute) else { return nil }
    var generic: AXUIElement?
    var tabbed = false
    for top in children(bar).prefix(18) {
      guard let menu = children(top).first else { continue }
      for item in children(menu).prefix(80) {
        guard string(item, kAXRoleAttribute) == "AXMenuItem",
          pid(item) == s.pid
        else { continue }
        let title = label(item).lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        if title.range(of: #"关闭.*(标签|文稿|选项卡)|close.*(tab|document)"#, options: .regularExpression)
          != nil
        {
          tabbed = true
        }
        guard attribute(item, kAXEnabledAttribute) as? Bool == true else { continue }
        if ["close window", "关闭窗口", "关闭当前窗口", "關閉視窗"].contains(title) {
          return (item, "closeWindowItem")
        }
        if ["关闭", "close", "關閉"].contains(title),
          string(item, "AXMenuItemCmdChar").lowercased() == "w",
          (attribute(item, "AXMenuItemCmdModifiers") as? NSNumber)?.intValue == 0
        {
          generic = item
        }
      }
    }
    if !tabbed, let generic { return (generic, "closeItem") }
    return nil
  }
  static func writable(_ node: AXUIElement, _ attr: String) -> Bool {
    var ok: DarwinBoolean = false
    return AXUIElementIsAttributeSettable(node, attr as CFString, &ok) == .success && ok.boolValue
  }
  static func setRect(_ win: AXUIElement, _ r: CGRect, move: Bool) -> AXError {
    var p = r.origin
    var z = r.size
    let v = move ? AXValueCreate(.cgPoint, &p) : AXValueCreate(.cgSize, &z)
    guard let v else { return .illegalArgument }
    return AXUIElementSetAttributeValue(
      win, (move ? kAXPositionAttribute : kAXSizeAttribute) as CFString, v)
  }
  static var restoreFrames: [String: (CGRect, CGRect)] = [:]
  static func operateWindow(
    _ op: String, _ request: Object, _ action: Object, _ f: Focus, _ bounds: CGRect, _ stamp: String
  ) async throws -> Object {
    guard let verb = action["windowOp"] as? String,
      let s = windowSurface(f, bounds), s.ref == action["windowRef"] as? String,
      let origin = decodeRect(action["origin"]), matchesRect(s.rect, origin),
      NSWorkspace.shared.frontmostApplication?.processIdentifier == s.pid
    else { throw fail("aim_moved") }
    let win = s.window
    if let win {
      guard attribute(win, "AXModal") as? Bool != true,
        ((attribute(win, "AXSheets") as? [AXUIElement]) ?? []).isEmpty,
        !["AXDialog", "AXSystemDialog", "AXFloatingWindow"].contains(
          string(win, kAXSubroleAttribute)),
        attribute(win, "AXFullScreen") as? Bool != true
      else { throw fail("not_actionable") }
    }
    var press: AXUIElement?
    var method = verb
    let available = visibleArea(bounds)
    var target = origin
    switch verb {
    case "closeWindow":
      guard let pair = windowCloseItem(s, menuOnly: action["menuOnly"] as? Bool == true) else {
        throw fail("not_actionable")
      }
      (press, method) = pair
    case "minimizeWindow":
      guard let win, let b = element(win, kAXMinimizeButtonAttribute), pid(b) == s.pid,
        attribute(b, kAXEnabledAttribute) as? Bool != false
      else { throw fail("not_actionable") }
      press = b
    case "moveWindow", "resizeWindow":
      let move = verb == "moveWindow"
      guard let win, let dst = decodeRect(action["destination"]),
        writable(win, move ? kAXPositionAttribute : kAXSizeAttribute),
        dst.width >= 64, dst.height >= 40, bounds.insetBy(dx: -2, dy: -2).contains(dst),
        move ? dst.size == origin.size : dst.origin == origin.origin
      else { throw fail("not_actionable") }
      target = dst
    case "maximizeWindow", "restoreWindow":
      guard let win, writable(win, kAXPositionAttribute), writable(win, kAXSizeAttribute)
      else { throw fail("not_actionable") }
      if verb == "maximizeWindow" {
        target = available
      } else {
        guard let (saved, full) = restoreFrames[s.ref], matchesRect(full, origin),
          bounds.contains(saved)
        else { throw fail("not_actionable") }
        target = saved
      }
    default: throw fail("protected")
    }
    let fence = "\(s.ref)|\(method)|\(origin)|\(target)"
    if op == "visualTarget" {
      return [
        "application": f.name, "role": "WindowControl", "label": verb,
        "editable": false, "launcher": false, "protected": false, "search": false, "fence": fence,
      ]
    }
    guard request["fence"] as? String == fence, focus().token == f.token,
      let latest = windowSurface(f, bounds), latest.ref == s.ref, matchesRect(latest.rect, origin)
    else { throw fail("aim_moved") }
    guard !holdingInput(), visualStamp() == stamp else { throw fail("intervened") }
    if let press {
      // A timeout can still mean the action succeeded. Observe, never repeat.
      let result = AXUIElementPerformAction(press, kAXPressAction as CFString)
      if result == .actionUnsupported || result == .notImplemented { throw fail("not_actionable") }
    } else if let win {
      if verb == "maximizeWindow" || verb == "restoreWindow" {
        if !matchesRect(target, origin) {
          let grow = verb == "maximizeWindow"
          _ = setRect(win, target, move: grow)
          // The accessibility tree can report the new frame before the
          // compositor. Check the same AX object through this transition.
          try await Task.sleep(for: .milliseconds(45))
          guard visualStamp() == stamp, !holdingInput() else { throw fail("intervened") }
          guard focus().token == f.token, let app = f.app, app.isActive,
            let current = activeWindow(app), CFEqual(current, win), surfaceRect(s) != nil
          else { throw fail("focus_changed") }
          _ = setRect(win, target, move: !grow)
        }
      } else {
        // Keep the window and the visible pointer in motion together. A
        // programmatic AX move avoids dragging the user's physical pointer.
        let moving = verb == "moveWindow"
        let steps = NSWorkspace.shared.accessibilityDisplayShouldReduceMotion ? 1 : 10
        for i in 1...steps {
          guard visualStamp() == stamp, !holdingInput() else { throw fail("intervened") }
          guard let app = f.app, app.isActive, let current = activeWindow(app),
            CFEqual(win, current),
            !focus().hidden
          else { throw fail("focus_changed") }
          let t = CGFloat(i) / CGFloat(steps)
          func mix(_ a: CGFloat, _ b: CGFloat) -> CGFloat {
            (a + (b - a) * (1 - pow(1 - t, 3))).rounded()
          }
          let frame = CGRect(
            x: mix(origin.minX, target.minX), y: mix(origin.minY, target.minY),
            width: mix(origin.width, target.width), height: mix(origin.height, target.height))
          let status = setRect(win, frame, move: moving)
          if status != .success { break }
          if i < steps { try await Task.sleep(for: .milliseconds(14)) }
        }
      }
    }
    var gone = 0
    for _ in 0..<16 {
      try await Task.sleep(for: .milliseconds(46))
      guard visualStamp() == stamp else { throw fail("intervened") }
      let actual = surfaceRect(s)
      var verified = false
      if verb == "closeWindow" {
        gone = actual == nil ? gone + 1 : 0
        verified =
          gone >= 2 && win.flatMap { attribute($0, kAXMinimizedAttribute) as? Bool } != true
      } else if verb == "minimizeWindow", let win {
        verified = attribute(win, kAXMinimizedAttribute) as? Bool == true
      } else if let actual {
        verified = matchesRect(actual, target, tolerance: 3)
        if verified && verb == "maximizeWindow" && !matchesRect(origin, actual) {
          if restoreFrames.count >= 32 { restoreFrames.removeAll() }
          restoreFrames[s.ref] = (origin, actual)
        }
      }
      if verified {
        if verb != "maximizeWindow" { restoreFrames[s.ref] = nil }
        return ["stamp": stamp, "verified": true]
      }
    }
    return ["stamp": stamp, "verified": false]
  }
}

extension AwakenDesktop {
  // Never return the field value or selection to the planner or diagnostics.
  static func gestureValue(_ node: AXUIElement, _ role: String) -> String? {
    if ["AXSlider", "AXScrollBar"].contains(role) {
      return (attribute(node, kAXValueAttribute) as? NSNumber)?.stringValue
    }
    guard ["AXTextArea", "AXTextField"].contains(role),
      let v = attribute(node, kAXSelectedTextRangeAttribute), CFGetTypeID(v) == AXValueGetTypeID()
    else { return nil }
    var range = CFRange()
    guard AXValueGetValue(v as! AXValue, .cfRange, &range) else { return nil }
    return "\(range.location):\(range.length)"
  }
  // Chromium ignores PID-only drag events. Send a single balanced gesture to
  // the verified foreground surface; always release on cancellation.
  static func gesture(at start: CGPoint, end: CGPoint?, focus f: Focus, stamp: String) async throws
  {
    guard let original = CGEvent(source: nil)?.location, let owner = f.app,
      let window = activeWindow(owner),
      let down = CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: start,
        mouseButton: .left),
      let up = CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: start,
        mouseButton: .left)
    else { throw fail("not_actionable") }
    func moves() -> UInt32 {
      CGEventSource.counterForEventType(.hidSystemState, eventType: .mouseMoved)
    }
    let initial = moves()
    func valid() -> Bool {
      if AwakenHost.cancelled { return false }
      guard !Task.isCancelled, visualStamp() == stamp, !holdingInput(), owner.isActive,
        let w = activeWindow(owner), CFEqual(window, w)
      else { return false }
      let now = focus()
      return now.token == f.token && !now.hidden
    }
    var last = start
    func post(_ e: CGEvent) {
      e.flags = []
      e.location = last
      e.setIntegerValueField(.mouseEventClickState, value: 1)
      e.post(tap: .cgSessionEventTap)
    }
    guard valid(), let e = at(start), pid(e) == owner.processIdentifier, !secure(e),
      moves() == initial, !CGEventSource.buttonState(.combinedSessionState, button: .left)
    else { throw fail("aim_moved") }
    post(down)
    do {
      defer { post(up) }
      if let end {
        let count = min(21, max(10, Int(hypot(start.x - end.x, start.y - end.y) / 24)))
        for i in 1...count {
          try await Task.sleep(for: .milliseconds(11))
          guard valid() else { throw fail("intervened") }
          let t = CGFloat(i) / CGFloat(count)
          let p = CGPoint(x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t)
          guard
            let move = CGEvent(
              mouseEventSource: nil, mouseType: .leftMouseDragged,
              mouseCursorPosition: p, mouseButton: .left)
          else { throw fail("changed") }
          last = p
          post(move)
        }
        try await Task.sleep(for: .milliseconds(24))
      } else {
        for _ in 0..<14 {
          try await Task.sleep(for: .milliseconds(45))
          guard valid() else { throw fail("intervened") }
        }
      }
    }
    try await Task.sleep(for: .milliseconds(20))
    if initial == moves(), visualStamp() == stamp, !holdingInput(),
      let p = CGEvent(source: nil)?.location,
      abs(p.x - last.x) < 1, abs(p.y - last.y) < 1,
      !CGEventSource.buttonState(.combinedSessionState, button: .left)
    {
      CGWarpMouseCursorPosition(original)
    }
  }
}
