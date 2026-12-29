import AppKit
import PDFKit

// Start the packaged executable. Check only a visible window belonging to that PID.
// A large two-colour marker distinguishes a rendered document from a tab or an error.
let app = URL(fileURLWithPath: CommandLine.arguments[1])
let kind = CommandLine.arguments[2]
let output = URL(fileURLWithPath: "out/\(kind).png")
let child = Process()
child.executableURL = Bundle(url: app)!.executableURL!
if kind != "projects" {
    let image = NSImage(size: NSSize(width: 600, height: 480))
    image.lockFocus()
    NSColor.magenta.setFill()
    NSRect(x: 0, y: 0, width: 300, height: 480).fill()
    NSColor.cyan.setFill()
    NSRect(x: 300, y: 0, width: 300, height: 480).fill()
    image.unlockFocus()
    let file = FileManager.default.temporaryDirectory.appendingPathComponent(kind == "pdf" ? "sample.pdf" : "sample.png")
    if kind == "pdf" {
        let doc = PDFDocument()
        doc.insert(PDFPage(image: image)!, at: 0)
        precondition(doc.write(to: file))
    } else {
        let bitmap = NSBitmapImageRep(data: image.tiffRepresentation!)!
        try bitmap.representation(using: .png, properties: [:])!.write(to: file)
    }
    child.arguments = [file.path]
}

func rendered(_ id: Int) throws -> Bool {
    let shot = Process()
    shot.executableURL = URL(fileURLWithPath: "/usr/sbin/screencapture")
    shot.arguments = ["-x", "-o", "-l", String(id), output.path]
    try shot.run()
    shot.waitUntilExit()
    guard shot.terminationStatus == 0, let bitmap = NSBitmapImageRep(contentsOf: output),
          bitmap.pixelsWide >= 600, bitmap.pixelsHigh >= 350 else { return false }
    var pink = 0, cyan = 0, tones = Set<Int>()
    for y in stride(from: 0, to: bitmap.pixelsHigh, by: 10) {
        for x in stride(from: 0, to: bitmap.pixelsWide, by: 10) {
            guard let c = bitmap.colorAt(x: x, y: y)?.usingColorSpace(.sRGB) else { continue }
            if c.redComponent > 0.75 && c.greenComponent < 0.35 && c.blueComponent > 0.75 { pink += 1 }
            if c.redComponent < 0.35 && c.greenComponent > 0.75 && c.blueComponent > 0.75 { cyan += 1 }
            tones.insert(Int(c.greenComponent * 255))
        }
    }
    return kind == "projects" ? tones.count > 20 : pink > 100 && cyan > 100
}

try child.run()
defer { if child.isRunning { child.terminate() } }
let deadline = Date().addingTimeInterval(100)
var first: Date?
while child.isRunning && Date() < deadline {
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
    var visible = false
    for w in windows where w[kCGWindowOwnerPID as String] as? Int32 == child.processIdentifier {
        guard w[kCGWindowLayer as String] as? Int == 0, let id = w[kCGWindowNumber as String] as? Int else { continue }
        if try rendered(id) { visible = true; break }
    }
    if visible {
        if let since = first, Date().timeIntervalSince(since) >= 4 && child.isRunning { break }
        first = first ?? Date()
    } else { first = nil }
    Thread.sleep(forTimeInterval: 1)
}
guard child.isRunning, let since = first, Date().timeIntervalSince(since) >= 4, Date() < deadline else {
    throw NSError(domain: "No stable rendered window for " + kind, code: 1)
}
