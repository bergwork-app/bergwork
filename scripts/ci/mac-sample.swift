import AppKit
import CoreText
import PDFKit

// mac-sample <file.pdf>: a letter of two pages with real text, for the start test of the Mac package
// mac-sample --text <file.pdf>: the text of a file as another program reads it
if CommandLine.arguments[1] == "--text" {
    guard let document = PDFDocument(url: URL(fileURLWithPath: CommandLine.arguments[2])) else { print("unreadable"); exit(1) }
    print(document.string ?? "")
    exit(0)
}
var page = CGRect(x: 0, y: 0, width: 595, height: 842)
let context = CGContext(URL(fileURLWithPath: CommandLine.arguments[1]) as CFURL, mediaBox: &page, nil)!
for (number, line) in ["Invoice for the garden fence", "Second page of the letter"].enumerated() {
    context.beginPDFPage(nil)
    for (row, text) in [line, "Delivered on Monday", "Total 240 euros"].enumerated() {
        let font = CTFontCreateWithName("Helvetica" as CFString, 18, nil)
        let shown = CTLineCreateWithAttributedString(NSAttributedString(string: text, attributes: [.font: font]))
        context.textPosition = CGPoint(x: 72, y: 740 - row * 40)
        CTLineDraw(shown, context)
    }
    context.setFillColor(number == 0 ? .init(red: 0.9, green: 0.3, blue: 0.2, alpha: 1) : .init(gray: 0.5, alpha: 1))
    context.fill(CGRect(x: 72, y: 500, width: 200, height: 60))
    context.endPDFPage()
}
context.closePDF()
