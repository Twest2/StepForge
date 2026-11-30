// StepForge's macOS input hook. app/capture.js starts it while recording and
// reads the same lines the Windows hook prints:
//
//   CTX <title> <app> <ms>                  the window under the click
//   ELEM <label> <role> <id> <tab> <titlebar 0|1> <password 0|1> <app>
//   CLICK <x> <y> <left|right|middle|button-N> <ms>
//   KEY <name> <ms>                         shortcuts, Backspace, Escape, Enter
//   CHAR <code> <ms>                        typed text, only with --typed-text
//
// Text fields are base64 UTF-8, "-" when empty. Coordinates are global
// display points, the same units as Electron's screen module. Clicks need
// no permission; element names need Accessibility and keys need Input
// Monitoring, both granted to StepForge (macOS asks on behalf of the app).

import AppKit
import ApplicationServices

setvbuf(stdout, nil, _IOLBF, 0)

let captureTypedText = CommandLine.arguments.contains("--typed-text")
let systemWide = AXUIElementCreateSystemWide()
// An app that doesn't answer must not hold up the clicks behind it.
AXUIElementSetMessagingTimeout(systemWide, 0.3)
var tap: CFMachPort?

func nowMs() -> Int64 { Int64((Date().timeIntervalSince1970 * 1000).rounded()) }

func b64(_ text: String?) -> String {
  guard let text = text?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty else { return "-" }
  return Data(text.utf8).base64EncodedString()
}

func emit(_ line: String) {
  print(line)
}

func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

func string(_ element: AXUIElement, _ name: String) -> String? {
  guard let value = attribute(element, name) as? String else { return nil }
  let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
  return trimmed.isEmpty ? nil : trimmed
}

func child(_ element: AXUIElement, _ name: String) -> AXUIElement? {
  guard let value = attribute(element, name), CFGetTypeID(value) == AXUIElementGetTypeID() else { return nil }
  return (value as! AXUIElement)
}

// Accessibility roles in the words the Windows hook uses (UI Automation
// control types), which core/text-intel.js turns into "Click" / "Select".
let roleNames: [String: String] = [
  "AXButton": "button", "AXMenuButton": "button", "AXDisclosureTriangle": "button",
  "AXCheckBox": "check box", "AXRadioButton": "radio button",
  "AXPopUpButton": "combo box", "AXComboBox": "combo box",
  "AXTextField": "edit", "AXTextArea": "edit",
  "AXMenuItem": "menu item", "AXMenuBarItem": "menu item",
  "AXLink": "hyperlink", "AXStaticText": "text", "AXImage": "image",
  "AXRow": "list item", "AXCell": "list item", "AXList": "list", "AXTable": "table",
  "AXSlider": "slider", "AXIncrementor": "spinner", "AXToolbar": "tool bar",
  "AXWindow": "window", "AXGroup": "group", "AXWebArea": "document", "AXScrollArea": "pane",
]
let subroleNames: [String: String] = [
  "AXSearchField": "search box", "AXTabButton": "tab item", "AXSwitch": "toggle button",
  "AXOutlineRow": "tree item", "AXSecureTextField": "edit",
]

func roleName(_ role: String?, _ subrole: String?) -> String {
  if let subrole, let name = subroleNames[subrole] { return name }
  guard let role else { return "" }
  if let name = roleNames[role] { return name }
  // AXSomethingNew -> "something new"
  let bare = role.hasPrefix("AX") ? String(role.dropFirst(2)) : role
  return bare.replacingOccurrences(of: "([a-z])([A-Z])", with: "$1 $2", options: .regularExpression).lowercased()
}

// What the element is called: its title, its description, the label next to
// it, a field's placeholder, or the text it shows.
func label(_ element: AXUIElement) -> String? {
  if let title = string(element, kAXTitleAttribute) { return title }
  if let description = string(element, kAXDescriptionAttribute) { return description }
  if let labelElement = child(element, kAXTitleUIElementAttribute), let text = string(labelElement, kAXValueAttribute) { return text }
  if let placeholder = string(element, kAXPlaceholderValueAttribute) { return placeholder }
  let role = string(element, kAXRoleAttribute)
  if role == "AXStaticText" || role == "AXMenuItem" { return string(element, kAXValueAttribute) }
  // Links, rows and cells in web pages and lists keep their text in a child.
  if role == "AXLink" || role == "AXRow" || role == "AXCell" || role == "AXButton",
     let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] {
    for item in children.prefix(4) where string(item, kAXRoleAttribute) == "AXStaticText" {
      if let text = string(item, kAXValueAttribute) { return text }
    }
  }
  return nil
}

func appName(_ pid: pid_t) -> String? {
  NSRunningApplication(processIdentifier: pid)?.localizedName
}

// The top window under the point, from the window server: works without
// Accessibility. Its title needs Screen Recording, which recording needs anyway.
func windowUnder(_ point: CGPoint) -> (title: String?, app: String?)? {
  let own = ProcessInfo.processInfo.processIdentifier
  guard let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] else { return nil }
  for window in windows {
    guard (window[kCGWindowLayer as String] as? Int) == 0,
          (window[kCGWindowOwnerPID as String] as? pid_t) != own,
          let boundsDict = window[kCGWindowBounds as String] as? NSDictionary,
          let bounds = CGRect(dictionaryRepresentation: boundsDict),
          bounds.contains(point) else { continue }
    return (window[kCGWindowName as String] as? String, window[kCGWindowOwnerName as String] as? String)
  }
  return nil
}

// The ELEM line for the element at `point`, or nil without Accessibility.
func elementLine(at point: CGPoint) -> String? {
  var found: AXUIElement?
  guard AXUIElementCopyElementAtPosition(systemWide, Float(point.x), Float(point.y), &found) == .success,
        let element = found else { return nil }
  var pid: pid_t = 0
  AXUIElementGetPid(element, &pid)
  let role = string(element, kAXRoleAttribute)
  let subrole = string(element, kAXSubroleAttribute)
  let password = subrole == "AXSecureTextField"
  let name = password ? "Password" : label(element)
  return "ELEM \(b64(name)) \(b64(roleName(role, subrole))) \(b64(string(element, kAXIdentifierAttribute))) - 0 \(password ? 1 : 0) \(b64(appName(pid)))"
}

// The element under the cursor, kept fresh before any click, as the Windows
// hook's ElementLoop does: asking after the click would describe whatever a
// closed menu or dialog left underneath. A click uses it only when it was
// taken at the click's exact point, recently, and since the previous click.
struct Snapshot {
  let x: Int, y: Int, at: Int64, generation: Int, line: String
}
let snapshotLock = NSLock()
var snapshot: Snapshot?
var generation = 0

func rounded(_ point: CGPoint) -> (x: Int, y: Int) { (Int(point.x.rounded()), Int(point.y.rounded())) }

let snapshotQueue = DispatchQueue(label: "dev.stepforge.hook.elements")
let snapshotTimer = DispatchSource.makeTimerSource(queue: snapshotQueue)
snapshotTimer.schedule(deadline: .now(), repeating: .milliseconds(75))
snapshotTimer.setEventHandler {
  guard let point = CGEvent(source: nil)?.location else { return }
  snapshotLock.lock()
  let started = (at: nowMs(), generation: generation)
  snapshotLock.unlock()
  let line = elementLine(at: point)
  // Keep it only if the cursor stayed put while asking.
  let after = CGEvent(source: nil)?.location
  snapshotLock.lock()
  if let line, let after, rounded(after) == rounded(point) {
    let at = rounded(point)
    snapshot = Snapshot(x: at.x, y: at.y, at: started.at, generation: started.generation, line: line)
  } else {
    snapshot = nil
  }
  snapshotLock.unlock()
}

func onClick(_ type: CGEventType, _ event: CGEvent, _ at: Int64) {
  let point = event.location
  let (x, y) = rounded(point)
  snapshotLock.lock()
  let element = snapshot.flatMap { $0.x == x && $0.y == y && $0.generation == generation && at - $0.at < 300 ? $0.line : nil }
  generation += 1
  snapshot = nil
  snapshotLock.unlock()
  let window = windowUnder(point)
  let app = window?.app ?? NSWorkspace.shared.frontmostApplication?.localizedName
  emit("CTX \(b64(window?.title)) \(b64(app)) \(at)")
  if let element { emit(element) }
  emit("CLICK \(x) \(y) \(buttonName(type, event)) \(at)")
}

func buttonName(_ type: CGEventType, _ event: CGEvent) -> String {
  switch type {
  case .leftMouseDown: return "left"
  case .rightMouseDown: return "right"
  default:
    let number = event.getIntegerValueField(.mouseEventButtonNumber)
    return number == 2 ? "middle" : "button-\(number + 1)"
  }
}

let specialKeys: [Int64: String] = [
  36: "Enter", 76: "Enter", 48: "Tab", 49: "Space", 51: "Backspace", 53: "Escape", 117: "Delete",
  115: "Home", 119: "End", 116: "PageUp", 121: "PageDown",
  123: "Left", 124: "Right", 125: "Down", 126: "Up",
  122: "F1", 120: "F2", 99: "F3", 118: "F4", 96: "F5", 97: "F6",
  98: "F7", 100: "F8", 101: "F9", 109: "F10", 103: "F11", 111: "F12",
]

func typedText(_ event: CGEvent) -> String {
  var length = 0
  var chars = [UniChar](repeating: 0, count: 4)
  event.keyboardGetUnicodeString(maxStringLength: 4, actualStringLength: &length, unicodeString: &chars)
  return String(utf16CodeUnits: chars, count: length)
}

// A letter or digit key in the current keyboard layout, as the Windows hook
// names it ("T", "5"), or a named key.
func keyName(_ code: Int64, _ event: CGEvent) -> String? {
  if let name = specialKeys[code] { return name }
  guard let plain = event.copy() else { return nil }
  plain.flags = []
  let text = typedText(plain).uppercased()
  guard text.count == 1, let scalar = text.unicodeScalars.first,
        (0x30...0x39).contains(scalar.value) || (0x41...0x5A).contains(scalar.value) else { return nil }
  return text
}

func onKey(_ event: CGEvent, _ at: Int64) {
  let code = event.getIntegerValueField(.keyboardEventKeycode)
  let flags = event.flags
  // Command does on a Mac what Ctrl does on Windows; calling it Ctrl lets the
  // shortcut titles ("Ctrl+T" -> "Open new tab") apply unchanged.
  let command = flags.contains(.maskCommand) || flags.contains(.maskControl)
  if command {
    guard let name = keyName(code, event) else { return }
    var parts = ["Ctrl"]
    if flags.contains(.maskAlternate) { parts.append("Alt") }
    if flags.contains(.maskShift) { parts.append("Shift") }
    emit("KEY \((parts + [name]).joined(separator: "+")) \(at)")
  } else if code == 51 {
    emit("KEY Backspace \(at)")
  } else if code == 53 {
    emit("KEY Escape \(at)")
  } else if code == 36 || code == 76 {
    emit("KEY Enter \(at)")
  } else if captureTypedText {
    // Only reached when the user opted into typed-text capture.
    let text = typedText(event)
    if text.count == 1, let scalar = text.unicodeScalars.first, (0x20..<0x7F).contains(scalar.value) {
      emit("CHAR \(scalar.value) \(at)")
    }
  }
}

let callback: CGEventTapCallBack = { _, type, event, _ in
  let at = nowMs()
  switch type {
  case .tapDisabledByTimeout, .tapDisabledByUserInput:
    if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
  case .leftMouseDown, .rightMouseDown, .otherMouseDown:
    // The window server answers in a moment; Accessibility, which can
    // block on another app, only ever runs on the snapshot queue.
    onClick(type, event, at)
  case .keyDown:
    if event.getIntegerValueField(.keyboardEventAutorepeat) == 0 { onKey(event, at) }
  default:
    break
  }
  return Unmanaged.passUnretained(event)
}

func mask(_ types: [CGEventType]) -> CGEventMask {
  types.reduce(CGEventMask(0)) { $0 | (CGEventMask(1) << CGEventMask($1.rawValue)) }
}

func makeTap(_ events: CGEventMask) -> CFMachPort? {
  CGEvent.tapCreate(tap: .cgSessionEventTap, place: .headInsertEventTap, options: .listenOnly,
                    eventsOfInterest: events, callback: callback, userInfo: nil)
}

let clicks = mask([.leftMouseDown, .rightMouseDown, .otherMouseDown])
// Without Input Monitoring a tap that includes keys is refused; still record clicks.
tap = makeTap(clicks | mask([.keyDown]))
if tap == nil {
  tap = makeTap(clicks)
  if tap != nil { emit("NOKEYS") }
}
guard let activeTap = tap else {
  FileHandle.standardError.write("StepForge could not watch mouse clicks.\n".data(using: .utf8)!)
  exit(2)
}
CFRunLoopAddSource(CFRunLoopGetCurrent(), CFMachPortCreateRunLoopSource(kCFAllocatorDefault, activeTap, 0), .commonModes)
CGEvent.tapEnable(tap: activeTap, enable: true)
snapshotTimer.resume()

// Quit with StepForge: an orphan is re-parented to launchd.
let parent = getppid()
Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { _ in
  if getppid() != parent { exit(0) }
}

emit(AXIsProcessTrusted() ? "READY" : "READY NOAX")
CFRunLoopRun()
