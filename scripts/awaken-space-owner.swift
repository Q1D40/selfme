// Separate process for smoke-awaken-hud.mjs. No screen images, window
// titles, or user content are read. Only compare the two test processes.
import Cocoa

let host = Int(CommandLine.arguments[1])!
let app = NSApplication.shared
app.setActivationPolicy(.regular)
let window = NSWindow(
  contentRect: NSRect(x: 0, y: 0, width: 720, height: 475),
  styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
window.title = "SelfMe · Full-screen check"
window.collectionBehavior = [.fullScreenPrimary]
window.center()
window.makeKeyAndOrderFront(nil)
app.activate(ignoringOtherApps: true)

func check(_ phase: String, fullScreen: Bool) {
  let rows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
    kCGNullWindowID) as? [[String: Any]] ?? []
  guard window.isKeyWindow, window.styleMask.contains(.fullScreen) == fullScreen,
    let own = rows.firstIndex(where: { $0[kCGWindowNumber as String] as? Int == window.windowNumber })
  else { return }
  let layers = rows.prefix(own).compactMap { row -> Int? in
    guard row[kCGWindowOwnerPID as String] as? Int == host,
      let b = row[kCGWindowBounds as String] as? [String: Any],
      let width = b["Width"] as? Int, width > 50,
      let height = b["Height"] as? Int, height > 48
    else { return nil }
    return row[kCGWindowLayer as String] as? Int
  }
  let base = Int(CGWindowLevelForKey(.screenSaverWindow))
  if layers.contains(base + 2), layers.contains(base + 1) { print(phase) }
}
func later(_ time: Double, _ action: @escaping () -> Void) {
  DispatchQueue.main.asyncAfter(deadline: .now() + time, execute: action)
}
later(0.7) {
  check("windowed", fullScreen: false)
  window.toggleFullScreen(nil)
}
later(2.6) { check("entered", fullScreen: true) }
later(3.6) {
  check("settled", fullScreen: true)
  if window.styleMask.contains(.fullScreen) { window.toggleFullScreen(nil) }
}
later(5.5) {
  check("restored", fullScreen: false)
  app.terminate(nil)
}
app.run()
