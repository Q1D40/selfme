import AppKit
import ApplicationServices
import Darwin
import ScreenCaptureKit

typealias Object = [String: Any]

func isSelfMe(_ identifier: String?) -> Bool {
  identifier == "ai.selfme.desktop" || identifier == "ai.selfme.desktop.dev"
}

struct ControlFailure: Error {
  var code: String
  var message: String
  init(_ code: String, _ message: String) {
    self.code = code
    self.message = message
  }
}

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
  var value: CFTypeRef?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func axRect(_ element: AXUIElement) -> CGRect? {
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

func payloadRect(_ rect: CGRect) -> Object {
  [
    "x": Double(rect.minX), "y": Double(rect.minY),
    "width": Double(rect.width), "height": Double(rect.height),
  ]
}

func decodeRect(_ value: Any?) -> CGRect? {
  guard let value = value as? Object, let x = value["x"] as? Double, let y = value["y"] as? Double,
    let width = value["width"] as? Double, let height = value["height"] as? Double,
    width > 0, height > 0
  else { return nil }
  return CGRect(x: x, y: y, width: width, height: height)
}

func matchesRect(_ a: CGRect, _ b: CGRect, tolerance: CGFloat = 2) -> Bool {
  abs(a.minX - b.minX) <= tolerance && abs(a.minY - b.minY) <= tolerance
    && abs(a.width - b.width) <= tolerance && abs(a.height - b.height) <= tolerance
}

func keyCode(_ key: String) -> CGKeyCode? {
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

// The input reader must be able to cancel a running gesture while the main
// actor is in a native call. Never queue cancellation behind that gesture.
final class InputFence: @unchecked Sendable {
  static let shared = InputFence()
  private let lock = NSLock()
  private var through = 0
  func cancel(_ id: Int) { lock.withLock { through = max(id, through) } }
  func cancelled(_ id: Int) -> Bool { lock.withLock { id <= through } }
}
@main struct AwakenHost {
  @MainActor static var requestID = 0
  @MainActor static var cancelled: Bool { InputFence.shared.cancelled(requestID) }
  @MainActor static func check() throws {
    if cancelled { throw ControlFailure("cancelled", "操作已停止。") }
  }
  @MainActor static func main() async {
    let lines = AsyncStream<String> { source in
      DispatchQueue.global().async {
        while let line = readLine() {
          if let command = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object,
            let id = command["cancelThrough"] as? Int
          {
            InputFence.shared.cancel(id)
          } else {
            source.yield(line)
          }
        }
        InputFence.shared.cancel(Int.max)
        source.finish()
      }
    }
    for await line in lines {
      guard let request = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? Object,
        let id = request["id"] as? Int, id > requestID
      else { continue }
      requestID = id
      var reply: Object = ["id": id]
      do {
        switch request["operation"] as? String {
        case "barrier":
          // Serial dispatch reaches this only after earlier handlers and their
          // deferred key/button releases have returned.
          guard let through = request["through"] as? Int, through < id,
            InputFence.shared.cancelled(through)
          else { throw ControlFailure("protocol", "Invalid barrier") }
          reply["value"] = ["through": through]
        case "identify":
          reply["value"] = ["protocol": 1, "service": "awaken"]
        case "permissions":
          reply["value"] = [
            "screen": CGPreflightScreenCaptureAccess(),
            "input": AXIsProcessTrusted() && CGPreflightPostEventAccess(),
          ]
        case let op? where ["visualDisplay", "visualFrame", "visualTarget", "visualInput"].contains(op):
          try check()
          reply["value"] = try await AwakenDesktop.handle(op, request)
        default: throw ControlFailure("operation", "未知操作。")
        }
        reply["ok"] = true
      } catch {
        reply["ok"] = false
        reply["code"] = (error as? ControlFailure)?.code ?? "native_error"
      }
      if let data = try? JSONSerialization.data(withJSONObject: reply) {
        FileHandle.standardOutput.write(data + Data("\n".utf8))
      }
    }
  }
}
