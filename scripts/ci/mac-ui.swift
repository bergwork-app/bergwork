import AppKit
import ApplicationServices

// Uses an app on macOS the way a person does, through the accessibility tree, mouse and keyboard.
//   mac-ui check                      may this program do so here?
//   mac-ui <pid> tree                 every element with a name: role | name | value | frame
//   mac-ui <pid> wait <text> [seconds]     until an element's name or value contains the text
//   mac-ui <pid> gone <text> [seconds]     until none does
//   mac-ui <pid> click <text> [n] [clicks]   press the n-th match (1), by mouse in its middle
//   mac-ui <pid> at <x> <y> [clicks]  click at a point of the first window, from its top left corner
//   mac-ui <pid> drag <x> <y> <x> <y> the same with the button held
//   mac-ui <pid> key <cmd+shift+s>    mac-ui <pid> type <text>
//   mac-ui <pid> windows              frames of the app's windows
//   mac-ui <pid> onscreen             fails when the left, right or upper edge of the first window lies outside the screen
//   mac-ui <pid> buttons              middles of the three window buttons, from the top left corner of the window
// A text that starts with "=" must match the whole name.

func fail(_ text: String) -> Never { FileHandle.standardError.write(Data("\(text)\n".utf8)); exit(1) }

func attribute(_ element: AXUIElement, _ name: String) -> CFTypeRef? {
    var value: CFTypeRef?
    return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
}

struct Item { let role: String, names: [String], frame: CGRect }

func frame(_ element: AXUIElement) -> CGRect {
    var origin = CGPoint.zero, size = CGSize.zero
    if let value = attribute(element, kAXPositionAttribute) { AXValueGetValue(value as! AXValue, .cgPoint, &origin) }
    if let value = attribute(element, kAXSizeAttribute) { AXValueGetValue(value as! AXValue, .cgSize, &size) }
    return CGRect(origin: origin, size: size)
}

func items(_ element: AXUIElement, depth: Int = 0) -> [Item] {
    if depth > 60 { return [] }
    let names = [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, kAXHelpAttribute, "AXPlaceholderValue"]
        .compactMap { attribute(element, $0) as? String }.filter { !$0.isEmpty }
    let own = names.isEmpty ? [] : [Item(role: attribute(element, kAXRoleAttribute) as? String ?? "?", names: names, frame: frame(element))]
    // Sheets and dialogs are children of the window
    let children = attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    return own + children.flatMap { items($0, depth: depth + 1) }
}

func matches(_ app: AXUIElement, _ text: String) -> [Item] {
    let exact = text.hasPrefix("="), wanted = exact ? String(text.dropFirst()) : text
    return items(app).filter { item in item.names.contains { exact ? $0 == wanted : $0.contains(wanted) } }
}

func mouse(_ type: CGEventType, _ point: CGPoint, clicks: Int64 = 1) {
    let event = CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)!
    event.setIntegerValueField(.mouseEventClickState, value: clicks)
    event.post(tap: .cghidEventTap)
    usleep(40_000)
}

func click(_ point: CGPoint, _ clicks: Int = 1) {
    mouse(.mouseMoved, point)
    for n in 1...clicks { mouse(.leftMouseDown, point, clicks: Int64(n)); mouse(.leftMouseUp, point, clicks: Int64(n)) }
}

let codes: [String: CGKeyCode] = ["a": 0, "s": 1, "d": 2, "f": 3, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17,
    "o": 31, "p": 35, "n": 45, "m": 46, "enter": 36, "tab": 48, "space": 49, "delete": 51, "esc": 53, "left": 123, "right": 124, "down": 125, "up": 126]

func press(_ text: String) {
    var flags = CGEventFlags(), parts = text.split(separator: "+").map(String.init)
    guard let code = codes[parts.removeLast()] else { fail("unknown key \(text)") }
    for part in parts { flags.insert(["cmd": .maskCommand, "shift": .maskShift, "alt": .maskAlternate, "ctrl": .maskControl][part]!) }
    for down in [true, false] {
        let event = CGEvent(keyboardEventSource: nil, virtualKey: code, keyDown: down)!
        event.flags = flags
        event.post(tap: .cghidEventTap)
        usleep(30_000)
    }
}

var arguments = Array(CommandLine.arguments.dropFirst())
guard AXIsProcessTrusted() else { fail("This program may not control other apps here (Accessibility)") }
if arguments == ["check"] { print("accessibility: yes"); exit(0) }
guard arguments.count >= 2, let pid = Int32(arguments[0]) else { fail("mac-ui <pid> <command> …") }
let app = AXUIElementCreateApplication(pid), command = arguments[1]
arguments.removeFirst(2)
// WebKit builds its tree only for a program that asks for it
AXUIElementSetAttributeValue(app, "AXEnhancedUserInterface" as CFString, kCFBooleanTrue)
AXUIElementSetAttributeValue(app, "AXManualAccessibility" as CFString, kCFBooleanTrue)

func windowFrames() -> [CGRect] { (attribute(app, kAXWindowsAttribute) as? [AXUIElement] ?? []).map(frame) }
func number(_ n: Int, _ standard: Double) -> Double { arguments.count > n ? Double(arguments[n])! : standard }
func until(_ seconds: Double, _ done: () -> Bool) -> Bool {
    let end = Date().addingTimeInterval(seconds)
    repeat { if done() { return true }; usleep(300_000) } while Date() < end
    return done()
}
func inWindow(_ n: Int) -> CGPoint {
    guard let window = windowFrames().first else { fail("no window") }
    return CGPoint(x: window.minX + number(n, 0), y: window.minY + number(n + 1, 0))
}

switch command {
case "tree": for item in items(app) { print(item.role, item.names.joined(separator: " / ").replacingOccurrences(of: "\n", with: "⏎"), item.frame, separator: " | ") }
case "windows": for window in windowFrames() { print(Int(window.minX), Int(window.minY), Int(window.width), Int(window.height)) }
case "onscreen":
    guard let window = windowFrames().first else { fail("no window") }
    let screen = CGDisplayBounds(CGMainDisplayID())
    print(Int(window.minX), Int(window.minY), Int(window.width), Int(window.height), "of", Int(screen.width), Int(screen.height))
    if window.minX < 0 || window.maxX > screen.width || window.minY < 0 { exit(2) }
case "buttons":
    guard let window = (attribute(app, kAXWindowsAttribute) as? [AXUIElement])?.first else { fail("no window") }
    let corner = frame(window).origin
    for name in [kAXCloseButtonAttribute, kAXMinimizeButtonAttribute, kAXZoomButtonAttribute] {
        guard let button = attribute(window, name) else { fail("no \(name)") }
        let place = frame(button as! AXUIElement)
        print(Int(place.midX - corner.x), Int(place.midY - corner.y))
    }
case "wait": if !until(number(1, 20), { !matches(app, arguments[0]).isEmpty }) { fail("not there: \(arguments[0])") }
case "gone": if !until(number(1, 20), { matches(app, arguments[0]).isEmpty }) { fail("still there: \(arguments[0])") }
case "click":
    var hit: Item?
    let n = Int(number(1, 1))
    _ = until(20) { let all = matches(app, arguments[0]).filter { $0.frame.width > 0 && $0.role != "AXWindow" }; hit = all.count >= n ? all[n - 1] : nil; return hit != nil }
    guard let hit else { fail("nothing to click: \(arguments[0])") }
    click(CGPoint(x: hit.frame.midX, y: hit.frame.midY), Int(number(2, 1)))
case "at": click(inWindow(0), Int(number(2, 1)))
case "drag":
    let from = inWindow(0), to = inWindow(2)
    mouse(.mouseMoved, from); mouse(.leftMouseDown, from)
    for step in 1...12 { let t = Double(step) / 12; mouse(.leftMouseDragged, CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)) }
    mouse(.leftMouseUp, to)
case "key": press(arguments[0])
case "type":
    for character in arguments[0] {
        let text = Array(String(character).utf16)
        for down in [true, false] {
            let event = CGEvent(keyboardEventSource: nil, virtualKey: 0, keyDown: down)!
            event.flags = []
            event.keyboardSetUnicodeString(stringLength: text.count, unicodeString: text)
            event.post(tap: .cghidEventTap)
            usleep(20_000)
        }
    }
default: fail("unknown command \(command)")
}
