import AppKit
import CryptoKit
import Darwin
import Foundation

// This process is shipped inside the app it can replace. Never accept the
// destination, an executable, or an installation command from the feed.
struct UpdateFailure: Error {
  let code: String
  init(_ code: String) { self.code = "UPDATE_" + code }
}
let files = FileManager.default
func run(_ command: String, _ arguments: [String], _ code: String) throws {
  let tool = Process()
  tool.executableURL = URL(fileURLWithPath: command)
  tool.arguments = arguments
  tool.standardInput = FileHandle.nullDevice
  tool.standardOutput = FileHandle.nullDevice
  tool.standardError = FileHandle.nullDevice
  try tool.run()
  tool.waitUntilExit()
  guard tool.terminationStatus == 0 else { throw UpdateFailure(code) }
}

func verifyImage(_ image: URL, _ expected: String) throws {
  let handle = try FileHandle(forReadingFrom: image)
  defer { try? handle.close() }
  var sha = SHA256()
  while let bytes = try handle.read(upToCount: 1024 * 1024), !bytes.isEmpty {
    sha.update(data: bytes)
  }
  guard sha.finalize().map({ String(format: "%02x", $0) }).joined() == expected else {
    throw UpdateFailure("CHECKSUM")
  }
}

func validApp(_ app: URL, version: String) throws {
  let info = app.appendingPathComponent("Contents/Info.plist")
  guard app.resolvingSymlinksInPath().path == app.path,
    let properties = try PropertyListSerialization.propertyList(
      from: Data(contentsOf: info), format: nil) as? [String: Any],
    properties["CFBundleIdentifier"] as? String == "ai.selfme.desktop",
    properties["CFBundleExecutable"] as? String == "SelfMe",
    properties["CFBundleShortVersionString"] as? String == version
  else {
    throw UpdateFailure("WRONG_BUNDLE")
  }
  try run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path], "SIGNATURE")
}

func stage(_ image: URL, _ destination: URL, _ version: String) throws {
  let mount = files.temporaryDirectory.appendingPathComponent("SelfMe-" + UUID().uuidString)
  try files.createDirectory(
    at: mount, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
  defer { _ = rmdir(mount.path) }
  try run(
    "/usr/bin/hdiutil",
    ["attach", "-readonly", "-nobrowse", "-noautoopen", "-mountpoint", mount.path, image.path],
    "MOUNT")
  defer { try? run("/usr/bin/hdiutil", ["detach", mount.path], "DETACH") }
  let source = mount.resolvingSymlinksInPath().appendingPathComponent("SelfMe.app")
  try validApp(source, version: version)
  try run("/usr/bin/ditto", [source.path, destination.path], "COPY")
  try validApp(destination, version: version)
}

// Launch through macOS, keeping normal system checks and any prompts.
func openApp(_ url: URL, receipt: String? = nil) -> Bool {
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.createsNewApplicationInstance = true
  if let data = ProcessInfo.processInfo.environment["SELFME_DATA_DIR"] {
    configuration.environment = ["SELFME_DATA_DIR": data]
  }
  var launched: NSRunningApplication?
  var finished = false
  NSWorkspace.shared.openApplication(at: url, configuration: configuration) { application, error in
    DispatchQueue.main.async {
      if error == nil { launched = application }
      finished = true
    }
  }
  let until = Date().addingTimeInterval(90)
  while !finished && Date() < until {
    RunLoop.main.run(until: Date().addingTimeInterval(0.1))
  }
  if let launched, launched.bundleURL?.resolvingSymlinksInPath().path == url.path {
    // A real renderer load acknowledges this exact installer. A user who
    // immediately quits a healthy new version must not be rolled back.
    guard let receipt else { return true }
    while files.fileExists(atPath: receipt) && !launched.isTerminated && Date() < until {
      RunLoop.main.run(until: Date().addingTimeInterval(0.1))
    }
    return !files.fileExists(atPath: receipt) || !launched.isTerminated
  }
  return NSRunningApplication.runningApplications(withBundleIdentifier: "ai.selfme.desktop")
    .contains {
      $0.bundleURL?.resolvingSymlinksInPath().path == url.path
    }
}

func install() throws {
  let arguments = CommandLine.arguments
  let helper = Bundle.main.executableURL?.resolvingSymlinksInPath()
  guard arguments.count == 5, let parent = pid_t(arguments[4]), parent > 1, parent == getppid(),
    let helper, let running = NSRunningApplication(processIdentifier: parent),
    let current = running.bundleURL?.resolvingSymlinksInPath(),
    running.bundleIdentifier == "ai.selfme.desktop",
    current.appendingPathComponent("Contents/Resources/update/SelfMeUpdate").path == helper.path,
    let previous = Bundle(url: current)?.object(forInfoDictionaryKey: "CFBundleShortVersionString")
      as? String,
    previous.compare(arguments[2], options: .numeric) == .orderedAscending
  else {
    throw UpdateFailure("WRONG_BUNDLE")
  }
  let image = URL(fileURLWithPath: arguments[1])
  let folder = current.deletingLastPathComponent()
  guard files.isWritableFile(atPath: folder.path), !current.path.contains("/AppTranslocation/")
  else {
    throw UpdateFailure("LOCATION")
  }
  let scratch = folder.appendingPathComponent(".selfme-update-" + UUID().uuidString)
  do {
    try files.createDirectory(
      at: scratch, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
  } catch { throw UpdateFailure("LOCATION") }
  var canClean = true
  defer { if canClean { try? files.removeItem(at: scratch) } }
  let next = scratch.appendingPathComponent("SelfMe.app")
  try validApp(current, version: previous)
  try verifyImage(image, arguments[3])
  try stage(image, next, arguments[2])
  FileHandle.standardOutput.write(Data("READY\n".utf8))
  guard readLine() == "INSTALL" else { return }
  let deadline = Date().addingTimeInterval(60)
  while kill(parent, 0) == 0 && Date() < deadline { Thread.sleep(forTimeInterval: 0.1) }
  guard kill(parent, 0) != 0 && errno == ESRCH else { return }
  // Both bundles must still be the same ones we prepared. Never remove
  // the original before the atomic swap, including on a read-only volume.
  try validApp(current, version: previous)
  do { try validApp(next, version: arguments[2]) } catch {
    _ = openApp(current)
    return
  }
  guard renamex_np(current.path, next.path, UInt32(RENAME_SWAP)) == 0 else {
    _ = openApp(current)
    return
  }
  canClean = false
  if openApp(current, receipt: image.path + ".attempt") {
    canClean = true
    return
  }
  // Failed launch. If even the reverse swap fails, keep the old copy.
  if renamex_np(current.path, next.path, UInt32(RENAME_SWAP)) == 0 {
    canClean = true
    _ = openApp(current)
  }
}

do { try install() } catch {
  let code = (error as? UpdateFailure)?.code ?? "UPDATE_PREPARE_FAILED"
  FileHandle.standardError.write(Data((code + "\n").utf8))
  exit(1)
}
