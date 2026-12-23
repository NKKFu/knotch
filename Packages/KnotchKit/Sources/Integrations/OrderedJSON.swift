import Foundation

/// JSON that preserves key order and the original text of numbers and strings.
/// Needed to edit other people's configuration without rewriting what is not ours.
public nonisolated indirect enum OrderedJSON: Equatable, Sendable {
    case object([Member])
    case array([OrderedJSON])
    /// Quoted literal, exactly as it was in the file.
    case string(String)
    /// Number, `true`, `false` or `null`.
    case literal(String)

    public struct Member: Equatable, Sendable {
        public var key: String
        public var value: OrderedJSON
    }
    public struct ParseError: Error {}

    public static func text(_ s: String) -> OrderedJSON { .string(quote(s)) }
    public static func dict(_ pairs: KeyValuePairs<String, OrderedJSON>) -> OrderedJSON {
        .object(pairs.map { Member(key: $0.key, value: $0.value) })
    }
    public static func int(_ n: Int) -> OrderedJSON { .literal(String(n)) }
    public static let yes = OrderedJSON.literal("true")

    static func quote(_ s: String) -> String {
        var out = "\""
        for c in s.unicodeScalars {
            switch c {
            case "\"": out += "\\\""
            case "\\": out += "\\\\"
            case "\n": out += "\\n"
            case "\t": out += "\\t"
            case "\r": out += "\\r"
            default: if c.value < 0x20 { out += String(format: "\\u%04x", c.value) } else { out.unicodeScalars.append(c) }
            }
        }
        return out + "\""
    }
    static func unquote(_ raw: String) -> String? {
        (try? JSONSerialization.jsonObject(with: Data(raw.utf8), options: .fragmentsAllowed)) as? String
    }

    public var stringValue: String? { if case .string(let raw) = self { Self.unquote(raw) } else { nil } }
    public var elements: [OrderedJSON]? { if case .array(let a) = self { a } else { nil } }
    public var members: [Member]? { if case .object(let m) = self { m } else { nil } }

    public subscript(_ key: String) -> OrderedJSON? {
        get { members?.first { $0.key == key }?.value }
        set {
            guard case .object(var m) = self else { return }
            if let i = m.firstIndex(where: { $0.key == key }) {
                if let newValue { m[i].value = newValue } else { m.remove(at: i) }
            } else if let newValue { m.append(Member(key: key, value: newValue)) }
            self = .object(m)
        }
    }

    // MARK: Reading

    public init(parsing data: Data) throws {
        guard let source = String(data: data, encoding: .utf8) else { throw ParseError() }
        var parser = Parser(scalars: Array(source.unicodeScalars))
        self = try parser.document()
    }

    private struct Parser {
        let scalars: [Unicode.Scalar]
        var i = 0

        mutating func document() throws -> OrderedJSON {
            if scalars.first == "\u{FEFF}" { i = 1 }
            let value = try value(depth: 0)
            skip()
            guard i == scalars.count else { throw ParseError() }
            return value
        }
        mutating func skip() { while i < scalars.count, " \n\r\t".unicodeScalars.contains(scalars[i]) { i += 1 } }
        mutating func expect(_ c: Unicode.Scalar) throws {
            skip()
            guard i < scalars.count, scalars[i] == c else { throw ParseError() }
            i += 1
        }
        mutating func peek() throws -> Unicode.Scalar {
            skip()
            guard i < scalars.count else { throw ParseError() }
            return scalars[i]
        }
        mutating func value(depth: Int) throws -> OrderedJSON {
            guard depth < 200 else { throw ParseError() }
            switch try peek() {
            case "{":
                i += 1
                var members: [Member] = []
                if try peek() == "}" { i += 1; return .object([]) }
                while true {
                    skip()
                    guard let key = OrderedJSON.unquote(try string()) else { throw ParseError() }
                    try expect(":")
                    members.append(Member(key: key, value: try value(depth: depth + 1)))
                    if try peek() == "," { i += 1; continue }
                    try expect("}")
                    return .object(members)
                }
            case "[":
                i += 1
                var items: [OrderedJSON] = []
                if try peek() == "]" { i += 1; return .array([]) }
                while true {
                    items.append(try value(depth: depth + 1))
                    if try peek() == "," { i += 1; continue }
                    try expect("]")
                    return .array(items)
                }
            case "\"": return .string(try string())
            default:
                let start = i
                while i < scalars.count, !",]} \n\r\t".unicodeScalars.contains(scalars[i]) { i += 1 }
                let raw = String(String.UnicodeScalarView(scalars[start..<i]))
                guard ["true", "false", "null"].contains(raw)
                        || raw.wholeMatch(of: /-?(0|[1-9][0-9]*)(\.[0-9]+)?([eE][+-]?[0-9]+)?/) != nil else { throw ParseError() }
                return .literal(raw)
            }
        }
        mutating func string() throws -> String {
            guard i < scalars.count, scalars[i] == "\"" else { throw ParseError() }
            let start = i
            i += 1
            while i < scalars.count {
                if scalars[i] == "\\" { i += 2; continue }
                if scalars[i] == "\"" { i += 1; return String(String.UnicodeScalarView(scalars[start..<i])) }
                i += 1
            }
            throw ParseError()
        }
    }

    // MARK: Writing

    public func serialized(indent: Int = 0) -> String {
        let pad = String(repeating: "  ", count: indent + 1), end = String(repeating: "  ", count: indent)
        switch self {
        case .string(let raw), .literal(let raw): return raw
        case .array(let items):
            if items.isEmpty { return "[]" }
            return "[\n" + items.map { pad + $0.serialized(indent: indent + 1) }.joined(separator: ",\n") + "\n\(end)]"
        case .object(let members):
            if members.isEmpty { return "{}" }
            return "{\n" + members.map { "\(pad)\(Self.quote($0.key)): \($0.value.serialized(indent: indent + 1))" }.joined(separator: ",\n") + "\n\(end)}"
        }
    }
}
