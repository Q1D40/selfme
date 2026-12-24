import AppKit
import ApplicationServices
import CryptoKit
import ScreenCaptureKit

private let targetTitle = "SelfMe Computer Use Check"
private let otherTitle = "SelfMe Computer Use Check — Second Window"
private let sample = "SelfMe 中文输入"

private struct Permissions: Encodable {
  let screenCapture = CGPreflightScreenCaptureAccess()
  let accessibility = AXIsProcessTrusted()
  let postInput = CGPreflightPostEventAccess()

  var ready: Bool { screenCapture && accessibility && postInput }
}

private struct PermissionProbe: Encodable {
  let pid = ProcessInfo.processInfo.processIdentifier
  let permissions = Permissions()
}

private enum CheckFailure: LocalizedError {
  case inactiveWindow
  case invalid(String)

  var errorDescription: String? {
    switch self {
    case .inactiveWindow: return "The selected window is no longer focused."
    case .invalid(let message): return message
    }
  }
}

private func attribute(_ element: AXUIElement, _ key: String) -> CFTypeRef? {
  var result: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, key as CFString, &result) == .success else {
    return nil
  }
  return result
}

private func matches(_ element: AXUIElement, _ key: String, _ value: String) -> Bool {
  (attribute(element, key) as? String) == value
}

private func value(_ element: AXUIElement) -> String? {
  attribute(element, kAXValueAttribute) as? String
}

private func bounds(_ element: AXUIElement) -> CGRect? {
  guard let position = attribute(element, kAXPositionAttribute),
    let size = attribute(element, kAXSizeAttribute),
    CFGetTypeID(position) == AXValueGetTypeID(),
    CFGetTypeID(size) == AXValueGetTypeID()
  else { return nil }
  var point = CGPoint.zero
  var dimensions = CGSize.zero
  guard AXValueGetValue(position as! AXValue, .cgPoint, &point),
    AXValueGetValue(size as! AXValue, .cgSize, &dimensions),
    dimensions.width > 0, dimensions.height > 0
  else { return nil }
  return CGRect(origin: point, size: dimensions)
}

@MainActor
private struct Target {
  let process: pid_t
  let application: AXUIElement
  let window: AXUIElement

  init(process: pid_t, title: String) throws {
    self.process = process
    application = AXUIElementCreateApplication(process)
    let windows = attribute(application, kAXWindowsAttribute) as? [AXUIElement] ?? []
    let candidates = windows.filter { matches($0, kAXTitleAttribute, title) }
    guard candidates.count == 1, let window = candidates.first else {
      throw CheckFailure.invalid("The owned fixture window is not uniquely identifiable.")
    }
    self.window = window
  }

  func element(_ identifier: String) throws -> AXUIElement {
    var queue = [window]
    var index = 0
    while index < min(queue.count, 100) {
      let element = queue[index]
      index += 1
      if matches(element, kAXIdentifierAttribute, identifier) { return element }
      if let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
        queue.append(contentsOf: children.prefix(100 - queue.count))
      }
    }
    throw CheckFailure.invalid("The fixture does not expose the \(identifier) control.")
  }

  func verifyFocus() throws {
    guard NSWorkspace.shared.frontmostApplication?.processIdentifier == process,
      let focused = attribute(application, kAXFocusedWindowAttribute),
      CFEqual(focused, window)
    else { throw CheckFailure.inactiveWindow }
  }

  func enter(_ text: String) throws {
    let input = try element("proof-input")
    try verifyFocus()
    guard
      AXUIElementSetAttributeValue(input, kAXValueAttribute as CFString, text as CFString)
        == .success,
      value(input) == text
    else {
      throw CheckFailure.invalid("The fixture did not accept the Chinese text.")
    }
  }

  func activateButton() throws {
    let button = try element("proof-button")
    try verifyFocus()
    guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else {
      throw CheckFailure.invalid("The fixture did not accept the accessibility action.")
    }
  }

  func click(_ identifier: String, windowID: CGWindowID) throws {
    let control = try element(identifier)
    guard let controlBounds = bounds(control), let windowBounds = bounds(window),
      windowBounds.contains(controlBounds)
    else {
      throw CheckFailure.invalid("The control coordinates are outside the selected window.")
    }
    let point = CGPoint(x: controlBounds.midX, y: controlBounds.midY)
    guard
      let down = CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseDown, mouseCursorPosition: point,
        mouseButton: .left),
      let up = CGEvent(
        mouseEventSource: nil, mouseType: .leftMouseUp, mouseCursorPosition: point,
        mouseButton: .left)
    else {
      throw CheckFailure.invalid("Quartz could not create the fixture's mouse events.")
    }
    for event in [down, up] {
      event.setIntegerValueField(.mouseEventClickState, value: 1)
      event.setIntegerValueField(.mouseEventNumber, value: 0x534D)
    }
    try verifyFocus()
    guard let primaryDisplay = NSScreen.screens.first else {
      throw CheckFailure.invalid("No interactive display is available for the fixture.")
    }
    let cocoaPoint = NSPoint(x: point.x, y: primaryDisplay.frame.maxY - point.y)
    guard NSWindow.windowNumber(at: cocoaPoint, belowWindowWithWindowNumber: 0) == Int(windowID)
    else {
      throw CheckFailure.invalid("The coordinate is obscured by a different window.")
    }
    // These are the only desktop-wide events in the check. Both events
    // use the same coordinates in the foreground, topmost owned fixture.
    down.post(tap: .cghidEventTap)
    up.post(tap: .cghidEventTap)
  }

  func typeUnicode(_ text: String) throws {
    try verifyFocus()
    let input = try element("proof-input")
    guard attribute(input, kAXFocusedAttribute) as? Bool == true,
      let down = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: true),
      let up = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: false)
    else {
      throw CheckFailure.invalid("The fixture text field is not ready for keyboard input.")
    }
    Array(text.utf16).withUnsafeBufferPointer { units in
      down.keyboardSetUnicodeString(stringLength: units.count, unicodeString: units.baseAddress)
    }
    try verifyFocus()
    down.postToPid(process)
    up.postToPid(process)
  }
}

@MainActor
private final class GesturePad: NSView {
  var opaqueEditor: Bool { CommandLine.arguments.contains("pixel-fixture") }
  var value=""
  override var acceptsFirstResponder:Bool { opaqueEditor }
  override func keyDown(with event:NSEvent) {
    guard opaqueEditor else{return}
    value+=event.characters ?? ""
    needsDisplay=true
  }
  override func draw(_ dirtyRect:NSRect){
    if opaqueEditor{
      NSColor.textBackgroundColor.setFill()
      bounds.fill()
      ((value.isEmpty ? "Ask your AI assistant" : value) as NSString).draw(at:NSPoint(x:5,y:14),withAttributes:[.foregroundColor:NSColor.textColor,.font:NSFont.systemFont(ofSize:15)])
    }
  }
  var observed: ((String) -> Void)?
  override func scrollWheel(with event: NSEvent) {
    if event.scrollingDeltaY != 0 { observed?("Scroll received") }
  }
  override func rightMouseDown(with event: NSEvent) {
    if CommandLine.arguments.contains("quit-fixture") {
      let menu = NSMenu()
      let quit = NSMenuItem(title:"退出", action:#selector(quitFixture),keyEquivalent:"")
      quit.target = self
      menu.addItem(quit)
      menu.minimumWidth = 180
      menu.popUp(positioning:quit,at:NSPoint(x:30,y:22),in:self)
    } else { observed?("Context menu requested") }
  }
  @objc private func quitFixture() {
    guard CommandLine.arguments.contains("quit-fixture"), let marker = CommandLine.arguments.last else { return }
    try? String(getpid()).write(toFile:marker+".quit",atomically:true,encoding:.utf8)
    NSApplication.shared.terminate(nil)
  }
  override func mouseDown(with event: NSEvent) { if opaqueEditor{window?.makeFirstResponder(self)} }
  override func mouseDragged(with event: NSEvent) { observed?("Drag received") }
}

@MainActor
private final class Fixture: NSObject {
  private let primary = NSWindow(
    contentRect: NSRect(x: 120, y: 160, width: 500, height: 248),
    styleMask: [.titled, .closable], backing: .buffered, defer: false)
  private let secondary = NSWindow(
    contentRect: NSRect(x: 655, y: 160, width: 420, height: 200),
    styleMask: [.titled, .closable], backing: .buffered, defer: false)
  private let input = NSTextField(frame: NSRect(x: 24, y: 164, width: 452, height: 26))
  private let result = NSTextField(labelWithString: "Ready")
  private var activations = 0
  @objc private func normalQuit() {
    guard CommandLine.arguments.contains("command-fixture"), let marker = CommandLine.arguments.last else { return }
    try? String(getpid()).write(toFile:marker+".quit",atomically:true,encoding:.utf8)
    NSApplication.shared.terminate(nil)
  }
  private var tapped = ""
  @objc private func pressPad(_ button: NSButton) {
    guard CommandLine.arguments.contains("pad-fixture"), let marker = CommandLine.arguments.last else { return }
    tapped += button.title
    result.stringValue = tapped
    result.backgroundColor = tapped.count.isMultiple(of: 2) ? .systemGray : .systemBlue
    try? tapped.write(toFile: marker + ".keys", atomically: true, encoding: .utf8)
  }
  private var pixel:GesturePad?
  @objc private func sendPixel(){
    guard let field=pixel,let base=CommandLine.arguments.last else{return}
    let path=base+".sent"
    let previous=(try? String(contentsOfFile:path,encoding:.utf8)) ?? ""
    try? (previous+field.value).write(toFile:path,atomically:true,encoding:.utf8)
    field.value="";field.needsDisplay=true
  }
  @objc private func entered(_ button:NSButton) {
    guard CommandLine.arguments.contains("entry-fixture"),let marker = CommandLine.arguments.last else{return}
    button.isHidden=true
    result.stringValue="Local profile entered"
    try? String(getpid()).write(toFile:marker+".entered",atomically:true,encoding:.utf8)
  }

  func run(observer: Bool = false, readCommands: Bool = true) {
    let app = NSApplication.shared
    app.setActivationPolicy(.regular)
    primary.title = targetTitle
    input.setAccessibilityIdentifier("proof-input")
    primary.contentView?.addSubview(input)
    let button = NSButton(title: "Apply", target: self, action: #selector(apply))
    button.frame = NSRect(x: 24, y: 111, width: 116, height: 30)
    button.setAccessibilityIdentifier("proof-button")
    primary.contentView?.addSubview(button)
    let count = NSButton(title: "Count", target: self, action: #selector(countClick))
    count.frame = NSRect(x: 144, y: 111, width: 55, height: 30)
    primary.contentView?.addSubview(count)
    result.frame = NSRect(x: 24, y: 54, width: 452, height: 28)
    result.setAccessibilityIdentifier("proof-result")
    primary.contentView?.addSubview(result)
    let gestures = GesturePad(frame: NSRect(x: 200, y: 104, width: 276, height: 46))
    gestures.setAccessibilityElement(true)
    gestures.setAccessibilityRole(.group)
    gestures.setAccessibilityLabel("Gesture area")
    gestures.observed = { [weak self] text in self?.result.stringValue = text }
    primary.contentView?.addSubview(gestures)
    primary.initialFirstResponder = button
    secondary.title = otherTitle
    let other = NSTextField(labelWithString: "Fixture window without the selected controls")
    other.frame = NSRect(x: 24, y: 110, width: 375, height: 30)
    secondary.contentView?.addSubview(other)
    if readCommands { DispatchQueue.global().async {
      while let line = readLine() {
        DispatchQueue.main.async {
          switch line {
          case "focus-other": self.secondary.makeKeyAndOrderFront(nil)
          case "focus-primary": self.primary.makeKeyAndOrderFront(nil)
          case "shift-primary":
            let origin = self.primary.frame.origin
            self.primary.setFrameOrigin(NSPoint(x: origin.x + 40, y: origin.y - 20))
          case "cover-primary":
            self.secondary.setFrame(self.primary.frame, display: true)
            self.secondary.makeKeyAndOrderFront(nil)
          case "uncover-primary":
            self.secondary.setFrameOrigin(NSPoint(x: 655, y: 160))
          default: break
          }
        }
      }
      DispatchQueue.main.async { app.terminate(nil) }
    } }
    (observer ? secondary : primary).makeKeyAndOrderFront(nil)
    if observer { app.activate() }
    if CommandLine.arguments.contains("desktop-fixture"), let base = CommandLine.arguments.last {
      // A second window verifies that the next step observes the new window
      // rather than interpreting old coordinates in the new frame.
      if CommandLine.arguments.contains("command-fixture") {
        let bar = NSMenu()
        let appItem = NSMenuItem()
        bar.addItem(appItem)
        let menu = NSMenu(title:"Local Desk Check")
        let quit = NSMenuItem(title:"Quit Local Desk Check",action:#selector(normalQuit),keyEquivalent:"q")
        quit.target=self
        menu.addItem(quit)
        appItem.submenu=menu
        app.mainMenu=bar
      }
      if CommandLine.arguments.contains("pixel-fixture") {
        pixel=gestures
        gestures.setAccessibilityLabel("")
        let send=NSButton(title:"发送",target:self,action:#selector(sendPixel))
        send.frame=NSRect(x:150,y:10,width:250,height:30)
        primary.contentView?.addSubview(send)
        primary.makeFirstResponder(gestures)
      }
      if CommandLine.arguments.contains("entry-fixture") {
        let enter=NSButton(title:"进入 Local Desk Check",target:self,action:#selector(entered(_:)))
        enter.frame=NSRect(x:150,y:10,width:250,height:30)
        if CommandLine.arguments.contains("slow-entry") {
          // The owned application gets focused before its main panel exists.
          // The entry button arrives later still. Model a cold start on Dock click.
          var left = false
          var entered = false
          _ = NotificationCenter.default.addObserver(forName:NSApplication.didResignActiveNotification,object:app,queue:.main) { _ in
            left = true
          }
          _ = NotificationCenter.default.addObserver(forName:NSApplication.didBecomeActiveNotification,object:app,queue:.main) { _ in
            guard left && !entered else {return}
            entered = true
            self.primary.orderOut(nil)
            DispatchQueue.main.asyncAfter(deadline:.now()+1.27) {
              self.primary.makeKeyAndOrderFront(nil)
              DispatchQueue.main.asyncAfter(deadline:.now()+0.32) {
                self.primary.contentView?.addSubview(enter)
              }
            }
          }
        } else {primary.contentView?.addSubview(enter)}
      }
      let review = NSButton(title: "Review", target: self, action: #selector(openReview))
      review.frame = NSRect(x: 24, y: 12, width: 110, height: 30)
      primary.contentView?.addSubview(review)
      let complete = NSButton(title: "Finish review", target: self, action: #selector(finishReview))
      complete.frame = NSRect(x: 24, y: 42, width: 160, height: 30)
      secondary.contentView?.addSubview(complete)
      secondary.setFrameOrigin(NSPoint(x: 223, y: 250))
      if CommandLine.arguments.contains("pad-fixture") {
        primary.makeFirstResponder(nil)
        primary.contentView?.subviews.forEach { $0.removeFromSuperview() }
        result.frame = NSRect(x: 30, y: 158, width: 430, height: 60)
        result.font = .systemFont(ofSize: 40)
        result.drawsBackground = true
        primary.contentView?.addSubview(result)
        NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] event in
          guard let self, event.window == self.primary, let s=event.characters, s.count==1,
            "0123456789+-*/.=".contains(s) else {return event}
          self.tapped += s
          self.result.stringValue=self.tapped
          self.result.backgroundColor = .systemBlue
          try? self.tapped.write(toFile:base+".keys",atomically:true,encoding:.utf8)
          return nil
        }
        for (index, digit) in "01456789-*/.".enumerated() {
          let key=NSButton(title:String(digit),target:self,action:#selector(pressPad(_:)))
          key.frame=NSRect(x:8+40*index,y:18,width:38,height:35)
          key.bezelStyle = .regularSquare
          primary.contentView?.addSubview(key)
        }
        for (index, digit) in "2+3=".enumerated() {
          let key = NSButton(title: String(digit), target: self, action: #selector(pressPad(_:)))
          key.frame = NSRect(x: 30 + 100 * index, y: 76, width: 70, height: 48)
          key.bezelStyle = .regularSquare
          primary.contentView?.addSubview(key)
        }
      }
      let path = URL(fileURLWithPath:base)
      try? String(getpid()).write(to: path.appendingPathExtension("pid"),atomically:true,encoding:.utf8)
      let limit = Date().addingTimeInterval(35)
      Timer.scheduledTimer(withTimeInterval:0.1,repeats:true) { timer in
        if Date()>limit || FileManager.default.fileExists(atPath:path.appendingPathExtension("end").path) {
          timer.invalidate()
          DispatchQueue.main.async { NSApplication.shared.terminate(nil) }
        }
      }
    }
    if !readCommands {
      let marker = Bundle.main.bundleURL.deletingLastPathComponent().appendingPathComponent("hide-fixture")
      Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { timer in
        if FileManager.default.fileExists(atPath: marker.path) {
          timer.invalidate()
          DispatchQueue.main.async { NSApplication.shared.hide(nil) }
        }
      }
    }
    app.run()
  }

  @objc private func openReview() {
    secondary.makeKeyAndOrderFront(nil)
  }

  @objc private func finishReview() {
    result.stringValue = "Reviewed | " + result.stringValue
    secondary.orderOut(nil)
    primary.makeKeyAndOrderFront(nil)
  }

  @objc private func apply() {
    activations += 1
    result.stringValue = "Applied \(activations) | \(input.stringValue)"
  }

  @objc private func countClick() {
    activations += 1
    result.stringValue = "Counted \(activations) | \(input.stringValue)"
  }
}

@MainActor
private func awaitCondition(_ description: String, _ condition: () -> Bool) async throws {
  for _ in 0..<100 {
    if condition() { return }
    try await Task.sleep(for: .milliseconds(50))
  }
  throw CheckFailure.invalid("Timed out waiting for \(description).")
}

private struct Capture: Encodable {
  let width: Int
  let height: Int
  let digest: String
}

@MainActor
private func capture(_ target: SCWindow) async throws -> Capture {
  let filter = SCContentFilter(desktopIndependentWindow: target)
  let options = SCStreamConfiguration()
  options.width = Int(filter.contentRect.width * CGFloat(filter.pointPixelScale))
  options.height = Int(filter.contentRect.height * CGFloat(filter.pointPixelScale))
  options.ignoreShadowsSingleWindow = true
  options.showsCursor = false
  let image = try await SCScreenshotManager.captureImage(
    contentFilter: filter, configuration: options)
  guard let png = NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])
  else {
    throw CheckFailure.invalid("The selected fixture window did not return an image.")
  }
  return Capture(
    width: image.width, height: image.height,
    digest: SHA256.hash(data: png).map { String(format: "%02x", $0) }.joined())
}

private struct CheckReport: Encodable {
  let permissions: Permissions
  let before: Capture
  let after: Capture
  let chineseTextVerified: Bool
  let accessibilityClickVerified: Bool
  let coordinateClickVerified: Bool
  let keyboardInputVerified: Bool
  let backgroundClickRejected: Bool
  let backgroundTypingRejected: Bool
  let resumedAfterFreshObservation: Bool
}

@MainActor
private func verify() async throws -> CheckReport {
  let permissions = Permissions()
  guard permissions.ready else {
    throw CheckFailure.invalid("The current launch does not have all three macOS permissions.")
  }
  let fixture = Process()
  let control = Pipe()
  guard let executable = Bundle.main.executableURL else {
    throw CheckFailure.invalid("The executable for the owned fixture is unavailable.")
  }
  fixture.executableURL = executable
  fixture.arguments = ["fixture"]
  fixture.standardInput = control
  try fixture.run()
  defer {
    try? control.fileHandleForWriting.close()
    if fixture.isRunning { fixture.terminate() }
    fixture.waitUntilExit()
  }

  let process = fixture.processIdentifier
  var selected: Target?
  try await awaitCondition("the owned test window") {
    guard let target = try? Target(process: process, title: targetTitle) else { return false }
    selected = target
    return true
  }
  guard let selected else { throw CheckFailure.invalid("The test window is unavailable.") }
  guard let fixtureApp = NSRunningApplication(processIdentifier: process) else {
    throw CheckFailure.invalid("The test process has no interactive desktop session.")
  }
  _ = fixtureApp.activate()
  try await awaitCondition("foreground focus on the owned test window") {
    (try? selected.verifyFocus()) != nil
  }
  let windows = try await SCShareableContent.excludingDesktopWindows(
    true, onScreenWindowsOnly: true)
  guard
    let window = windows.windows.first(where: {
      $0.owningApplication?.processID == process && $0.title == targetTitle
    })
  else { throw CheckFailure.invalid("The owned window is unavailable to ScreenCaptureKit.") }
  let before = try await capture(window)
  try selected.enter(sample)
  try selected.activateButton()
  try await awaitCondition("the first real button result") {
    (try? selected.element("proof-result")).flatMap(value) == "Applied 1 | \(sample)"
  }
  let after = try await capture(window)
  guard before.digest != after.digest else {
    throw CheckFailure.invalid("The captured window did not reflect the displayed change.")
  }
  try selected.click("proof-button", windowID: window.windowID)
  try await awaitCondition("the Quartz click result") {
    (try? selected.element("proof-result")).flatMap(value) == "Applied 2 | \(sample)"
  }
  try selected.enter("")
  try selected.click("proof-input", windowID: window.windowID)
  let field = try selected.element("proof-input")
  try await awaitCondition("keyboard focus in the owned text field") {
    attribute(field, kAXFocusedAttribute) as? Bool == true
  }
  try selected.typeUnicode(sample)
  try await awaitCondition("Chinese text entering through Quartz keyboard events") {
    value(field) == sample
  }

  try control.fileHandleForWriting.write(contentsOf: Data("focus-other\n".utf8))
  try await awaitCondition("focus on the second owned window") {
    guard let other = try? Target(process: process, title: otherTitle) else { return false }
    return (try? other.verifyFocus()) != nil
  }
  do {
    try selected.click("proof-button", windowID: window.windowID)
    throw CheckFailure.invalid("An earlier click was accepted after focus moved.")
  } catch CheckFailure.inactiveWindow {}
  do {
    try selected.typeUnicode("Unexpected input")
    throw CheckFailure.invalid("Earlier input was accepted after focus moved.")
  } catch CheckFailure.inactiveWindow {}
  guard value(try selected.element("proof-result")) == "Applied 2 | \(sample)",
    value(try selected.element("proof-input")) == sample
  else {
    throw CheckFailure.invalid("The selected window changed after it lost focus.")
  }

  try control.fileHandleForWriting.write(contentsOf: Data("focus-primary\n".utf8))
  try await awaitCondition("focus returning to the selected window") {
    (try? selected.verifyFocus()) != nil
  }
  let refreshed = try Target(process: process, title: targetTitle)
  guard CFEqual(refreshed.window, selected.window) else {
    throw CheckFailure.invalid("The original window could not be reidentified.")
  }
  _ = try await capture(window)
  try refreshed.activateButton()
  try await awaitCondition("the resumed button result") {
    (try? refreshed.element("proof-result")).flatMap(value) == "Applied 3 | \(sample)"
  }
  return CheckReport(
    permissions: permissions, before: before, after: after,
    chineseTextVerified: true, accessibilityClickVerified: true,
    coordinateClickVerified: true, keyboardInputVerified: true, backgroundClickRejected: true,
    backgroundTypingRejected: true, resumedAfterFreshObservation: true)
}

@main
private struct ComputerUseCheck {
  @MainActor
  static func main() async {
    let args = CommandLine.arguments.dropFirst()
    do {
      switch args.first {
      case nil: Fixture().run(readCommands: false)
      case "fixture": Fixture().run()
      case "desktop-fixture": Fixture().run(readCommands: false)
      case "fixture-observer": Fixture().run(observer: true)
      case "desktop-state":
        let point = CGEvent(source: nil)?.location ?? .zero
        let pid = NSWorkspace.shared.frontmostApplication?.processIdentifier ?? 0
        try output(["pid": Double(pid), "x": point.x, "y": point.y], nil)
      case "permissions": try output(PermissionProbe(), args.dropFirst().first)
      case "verify": try output(try await verify(), args.dropFirst().first)
      default: throw CheckFailure.invalid("Expected permissions, verify or fixture.")
      }
    } catch {
      let message = (error as NSError).localizedDescription
      if let path = args.dropFirst().first { try? output(["error": message], path) }
      FileHandle.standardError.write(Data((message + "\n").utf8))
      exit(1)
    }
  }

  private static func output(_ value: some Encodable, _ path: String?) throws {
    let data = try JSONEncoder().encode(value)
    if let path {
      try data.write(to: URL(fileURLWithPath: path), options: .atomic)
    } else {
      FileHandle.standardOutput.write(data + Data("\n".utf8))
    }
  }
}
