// Posts a left click, a right click and Cmd+T at <x> <y>, the way a person
// would, for tests/checks/test_macos.sh to check what the input hook prints.
import CoreGraphics
import Foundation

let args = CommandLine.arguments
guard args.count == 3, let x = Double(args[1]), let y = Double(args[2]) else {
  FileHandle.standardError.write("usage: post-events <x> <y>\n".data(using: .utf8)!)
  exit(2)
}
let source = CGEventSource(stateID: .hidSystemState)
let point = CGPoint(x: x, y: y)

func post(_ event: CGEvent?) {
  event?.post(tap: .cghidEventTap)
  usleep(60_000)
}

post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: point, mouseButton: .left))
// Rest on the target like a person does, so the hook's element snapshot is there.
usleep(300_000)
for (down, up, button) in [(CGEventType.leftMouseDown, CGEventType.leftMouseUp, CGMouseButton.left),
                           (.rightMouseDown, .rightMouseUp, .right)] {
  post(CGEvent(mouseEventSource: source, mouseType: down, mouseCursorPosition: point, mouseButton: button))
  post(CGEvent(mouseEventSource: source, mouseType: up, mouseCursorPosition: point, mouseButton: button))
  usleep(300_000)
}
// Escape closes the context menu the right click opened.
for (code, flags) in [(CGKeyCode(53), CGEventFlags()), (CGKeyCode(17), CGEventFlags.maskCommand)] {
  for keyDown in [true, false] {
    let key = CGEvent(keyboardEventSource: source, virtualKey: code, keyDown: keyDown)
    key?.flags = flags
    post(key)
  }
}
usleep(300_000)
