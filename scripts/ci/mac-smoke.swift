import AppKit
import PDFKit

// mac-smoke <app bundle> <pdf|image|projects>: start the packaged app in light and in dark appearance, wait until its
// own window shows content and keep pictures of the window and of the screen (menu bar) in out/.
// PDF and Image open a generated two-colour document, so an empty editor or an error never passes.
// mac-smoke --check: the same test on a window of this program, before the long builds.

func fail(_ text: String) -> Never {
    print("::error::\(text)")
    exit(1)
}

@discardableResult
func run(_ tool: String, _ arguments: [String]) throws -> Int32 {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: tool)
    process.arguments = arguments
    try process.run()
    process.waitUntilExit()
    return process.terminationStatus
}

func picture(_ name: String) -> URL { URL(fileURLWithPath: "out/\(name).png") }

func twoColours() -> NSImage {
    let image = NSImage(size: NSSize(width: 600, height: 480))
    image.lockFocus()
    NSColor.magenta.setFill()
    NSRect(x: 0, y: 0, width: 300, height: 480).fill()
    NSColor.cyan.setFill()
    NSRect(x: 300, y: 0, width: 300, height: 480).fill()
    image.unlockFocus()
    return image
}

func document(_ kind: String) throws -> URL? {
    if kind == "projects" { return nil }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(kind == "pdf" ? "sample.pdf" : "sample.png")
    if kind == "pdf" {
        let doc = PDFDocument()
        doc.insert(PDFPage(image: twoColours())!, at: 0)
        guard doc.write(to: file) else { fail("Sample PDF not written") }
    } else {
        let bitmap = NSBitmapImageRep(data: twoColours().tiffRepresentation!)!
        try bitmap.representation(using: .png, properties: [:])!.write(to: file)
    }
    return file
}

/// Photograph one window; true when the document's two colours (Projects: many different tones) are visible.
func rendered(_ window: Int, _ output: URL, marker: Bool) throws -> Bool {
    guard try run("/usr/sbin/screencapture", ["-x", "-o", "-l", String(window), output.path]) == 0,
          let data = try? Data(contentsOf: output), let bitmap = NSBitmapImageRep(data: data),
          bitmap.pixelsWide >= 600, bitmap.pixelsHigh >= 350 else { return false }
    var pink = 0, cyan = 0, tones = Set<Int>()
    for y in stride(from: 0, to: bitmap.pixelsHigh, by: 10) {
        for x in stride(from: 0, to: bitmap.pixelsWide, by: 10) {
            guard let c = bitmap.colorAt(x: x, y: y)?.usingColorSpace(NSColorSpace.sRGB) else { continue }
            if c.redComponent > 0.75 && c.greenComponent < 0.35 && c.blueComponent > 0.75 { pink += 1 }
            if c.redComponent < 0.35 && c.greenComponent > 0.75 && c.blueComponent > 0.75 { cyan += 1 }
            tones.insert(Int(c.greenComponent * 255))
        }
    }
    return marker ? pink > 100 && cyan > 100 : tones.count > 20
}

func windows(of pid: Int32) -> [Int] {
    let all = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    return all.filter { $0[kCGWindowOwnerPID as String] as? Int32 == pid && $0[kCGWindowLayer as String] as? Int == 0 }
        .compactMap { $0[kCGWindowNumber as String] as? Int }
}

/// Wait until the content has been there for `hold` seconds without a break.
func waitForContent(_ pid: Int32, _ name: String, marker: Bool, seconds: Double, hold: Double, alive: () -> Bool) throws -> Bool {
    let deadline = Date().addingTimeInterval(seconds)
    var since: Date?
    while alive() && Date() < deadline {
        if try windows(of: pid).contains(where: { try rendered($0, picture(name), marker: marker) }) {
            since = since ?? Date()
            if Date().timeIntervalSince(since!) >= hold {
                NSRunningApplication(processIdentifier: pid)?.activate()
                Thread.sleep(forTimeInterval: 1)
                try run("/usr/sbin/screencapture", ["-x", picture("\(name)-screen").path])
                return true
            }
        } else { since = nil }
        Thread.sleep(forTimeInterval: 1)
    }
    try run("/usr/sbin/screencapture", ["-x", picture("\(name)-screen").path])
    return false
}

func stop(_ pid: Int32) {
    kill(pid, SIGTERM)
    for _ in 0..<20 where kill(pid, 0) == 0 { Thread.sleep(forTimeInterval: 0.5) }
    if kill(pid, 0) == 0 { kill(pid, SIGKILL) }
}

let arguments = CommandLine.arguments
if arguments.count == 2 && arguments[1] == "--check" {
    let program = NSApplication.shared
    program.setActivationPolicy(.regular)
    let window = NSWindow(contentRect: NSRect(x: 80, y: 80, width: 700, height: 500), styleMask: [.titled], backing: .buffered, defer: false)
    window.contentView = NSImageView(image: twoColours())
    window.makeKeyAndOrderFront(nil)
    RunLoop.main.run(until: Date().addingTimeInterval(3))
    guard try rendered(window.windowNumber, picture("check"), marker: true) else { fail("The start test cannot photograph a window here") }
    exit(0)
}
guard arguments.count == 3, let program = Bundle(url: URL(fileURLWithPath: arguments[1]))?.executableURL else {
    fail("mac-smoke <app bundle> <pdf|image|projects>")
}
let app = URL(fileURLWithPath: arguments[1])
let kind = arguments[2]
let file = try document(kind)

for look in ["light", "dark"] {
    // Read by every app at its start.
    try run("/usr/bin/defaults", look == "dark" ? ["write", "-g", "AppleInterfaceStyle", "Dark"] : ["delete", "-g", "AppleInterfaceStyle"])
    let child = Process()
    child.executableURL = program
    child.arguments = file.map { [$0.path] } ?? []
    try child.run()
    let shown = try waitForContent(child.processIdentifier, "\(kind)-\(look)", marker: file != nil, seconds: 100, hold: 8) { child.isRunning }
    if !child.isRunning { fail("\(kind) ended by itself (\(look)), status \(child.terminationStatus)") }
    stop(child.processIdentifier)
    if !shown { fail("No stable rendered window for \(kind) (\(look))") }
}

// Double-click in Finder: macOS sends the file as an event, not as an argument. Reported, not yet required.
if let file {
    try run("/usr/bin/open", ["-n", "-a", app.path, file.path])
    var pid: Int32?
    for _ in 0..<30 where pid == nil {
        Thread.sleep(forTimeInterval: 1)
        pid = NSWorkspace.shared.runningApplications.first { $0.executableURL?.resolvingSymlinksInPath() == program.resolvingSymlinksInPath() }?.processIdentifier
        RunLoop.main.run(until: Date().addingTimeInterval(0.1))
    }
    if let pid {
        let shown = try waitForContent(pid, "\(kind)-finder", marker: true, seconds: 40, hold: 3) { kill(pid, 0) == 0 }
        print(shown ? "Finder: document opened" : "::warning::\(kind) does not open a document passed by Finder")
        stop(pid)
    } else { print("::warning::\(kind) did not start through Finder") }
}
