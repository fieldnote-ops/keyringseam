import Foundation
import Security

struct Request: Decodable {
    let operation: String
    let service: String
    let account: String
    let label: String?
    let value: String?
}

let maxInputBytes = 65_536
let maxCredentialBytes = 16_384

func isBoundedSingleLine(_ value: String, maxBytes: Int) -> Bool {
    let count = value.lengthOfBytes(using: .utf8)
    return count > 0 && count <= maxBytes && !value.contains("\0") && !value.contains("\r") && !value.contains("\n")
}

func validate(_ request: Request) -> Bool {
    guard isBoundedSingleLine(request.service, maxBytes: 200) else { return false }
    guard isBoundedSingleLine(request.account, maxBytes: 200) else { return false }
    if let label = request.label, !isBoundedSingleLine(label, maxBytes: 300) { return false }
    if request.operation == "set" {
        guard let value = request.value, isBoundedSingleLine(value, maxBytes: maxCredentialBytes) else { return false }
    }
    return true
}

func response(_ status: OSStatus, _ fields: [String: Any] = [:]) -> String {
    var object = fields
    object["status"] = Int(status)
    let data = try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    return String(data: data, encoding: .utf8)!
}

func baseQuery(_ request: Request) -> [String: Any] {
    return [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: request.service,
        kSecAttrAccount as String: request.account,
    ]
}

func execute(_ request: Request) -> String {
    guard validate(request) else { return response(errSecParam) }
    var query = baseQuery(request)
    switch request.operation {
    case "has":
        query[kSecReturnAttributes as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        return response(status, ["found": status == errSecSuccess])
    case "get":
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        var item: CFTypeRef?
        let status = SecItemCopyMatching(query as CFDictionary, &item)
        guard status == errSecSuccess else { return response(status, ["found": false]) }
        guard let data = item as? Data, let value = String(data: data, encoding: .utf8) else {
            return response(errSecDecode)
        }
        return response(status, ["found": true, "value": value])
    case "set":
        guard let value = request.value, let data = value.data(using: .utf8) else {
            return response(errSecParam)
        }
        let update: [String: Any] = [kSecValueData as String: data]
        var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            query[kSecValueData as String] = data
            if let label = request.label { query[kSecAttrLabel as String] = label }
            query[kSecAttrAccessible as String] = kSecAttrAccessibleWhenUnlockedThisDeviceOnly
            query[kSecAttrSynchronizable as String] = false
            status = SecItemAdd(query as CFDictionary, nil)
            if status == errSecDuplicateItem {
                status = SecItemUpdate(baseQuery(request) as CFDictionary, update as CFDictionary)
            }
        }
        return response(status)
    case "unset":
        let status = SecItemDelete(query as CFDictionary)
        return response(status, ["deleted": status == errSecSuccess])
    default:
        return response(errSecParam)
    }
}

do {
    let input = try FileHandle.standardInput.read(upToCount: maxInputBytes + 1) ?? Data()
    guard input.count <= maxInputBytes else {
        print(response(errSecParam))
        exit(EXIT_FAILURE)
    }
    let request = try JSONDecoder().decode(Request.self, from: input)
    print(execute(request))
} catch {
    print(response(errSecParam))
}
