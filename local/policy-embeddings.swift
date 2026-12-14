// Local stdin/stdout bridge. Only use assets already installed on this Mac.
import Foundation
import NaturalLanguage

guard #available(macOS 14.0, *),
      let model = NLContextualEmbedding(language: .japanese),
      model.hasAvailableAssets else { exit(1) }
try model.load()

let stop: Set<String> = ["から","まで","より","について","ます","です","する","いる","ある","場合","こと","あり","ください","でき","たい","ため","どの","どう","れる","られ","なり","ない","教え","この","その","必要","ありまし"]
func encode(_ text: String) throws -> [Double] {
    let result = try model.embeddingResult(for: text, language: .japanese)
    var total = [Double](repeating: 0, count: model.dimension)
    var weight = 0.0
    result.enumerateTokenVectors(in: text.startIndex..<text.endIndex) { vector, range in
        let token = String(text[range])
        if token.isEmpty || stop.contains(token) || token.range(of: #"^[ぁ-んー]$|^[\p{P}\s]+$"#, options: .regularExpression) != nil { return true }
        let scale = token.count == 1 ? 0.4 : 1.0
        for i in total.indices { total[i] += scale * vector[i] }
        weight += scale
        return true
    }
    return total.map { $0 / max(1, weight) }
}

// Subtract a fixed reference direction, never the mean of other users' documents.
let reference = try encode("規程の対象と利用条件を確認します。会社での取り扱いについて担当者に相談してください。申請の手順や期間を教えてください。")
func pooled(_ text: String) throws -> [Int] {
    let v = try encode(text)
    let scale = zip(v, reference).reduce(0.0) { $0 + $1.0 * $1.1 } / max(1e-10, reference.reduce(0) { $0+$1*$1 })
    let centered = zip(v, reference).map { $0 - $1 * scale }
    let peak = centered.reduce(0.000001) { max($0,abs($1)) }
    return centered.map { Int(($0 * 127 / peak).rounded()) }
}

while let line = readLine() {
    do {
        let batch = try JSONDecoder().decode([String].self, from: Data(line.utf8))
        let vectors = try batch.map(pooled)
        let data = try JSONEncoder().encode(vectors)
        FileHandle.standardOutput.write(data + Data([10]))
    } catch {
        FileHandle.standardOutput.write(Data("null\n".utf8))
    }
}
