// macOS helper. Read a trusted local source, emit UTF-8 to a new sidecar.
// Never send a file to the Worker or an external conversion service.
import Foundation
import AppKit
import PDFKit

func fail(_ message: String) -> Never {
    FileHandle.standardError.write(Data((message + "\n").utf8))
    exit(1)
}

guard CommandLine.arguments.count == 2 else { fail("swift local/policy-text.swift <file.pdf|file.docx>") }
let url = URL(fileURLWithPath: CommandLine.arguments[1])
guard let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize,
      size > 0, size <= 4 * 1024 * 1024 else { fail("原本は4 MiB以内にしてください。") }
var text = ""
switch url.pathExtension.lowercased() {
case "pdf":
    guard let pdf = PDFDocument(url: url), !pdf.isLocked, pdf.allowsCopying else {
        fail("読み取り可能な PDF を指定してください。")
    }
    for index in 0..<pdf.pageCount {
        guard let page = pdf.page(at: index)?.string,
              !page.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else {
            fail("ページ \(index + 1) に抽出可能な本文がありません。原本を確認してください。")
        }
        if index > 0 { text += "\n\n" }
        text += page
    }
case "docx":
    guard let doc = try? NSAttributedString(url: url, options: [.documentType: NSAttributedString.DocumentType.officeOpenXML], documentAttributes: nil)
        else { fail("DOCX を読み取れません。") }
    text = doc.string
default:
    fail("PDF または DOCX を指定してください。")
}
guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty, text.utf8.count <= 400000
    else { fail("本文が空か、400 KB を超えています。") }
let output = url.appendingPathExtension("txt")
_ = umask(0o077)
do {
    try Data(text.utf8).write(to: output, options: .withoutOverwriting)
    print(output.path)
} catch {
    fail("保存先と同名ファイルの有無を確認してください。")
}
