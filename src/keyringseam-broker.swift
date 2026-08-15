import Foundation
import LocalAuthentication
import Security

private let maxFrameBytes = 65_536
private let maxCredentialBytes = 16_384
private let accessGroup = "TU8DF2JWHF.org.fieldnote.keyringseam.broker"

private struct Request: Decodable {
    let id: String
    let operation: String
    let service: String
    let account: String
    let label: String?
    let value: String?
}

private enum BrokerIOError: Error {
    case truncatedFrame
    case oversizedFrame
}

private enum AuthenticationResult {
    case success(LAContext)
    case failure(OSStatus)
}

private func isBoundedSingleLine(_ value: String, maxBytes: Int) -> Bool {
    let count = value.lengthOfBytes(using: .utf8)
    return count > 0 && count <= maxBytes && !value.contains("\0") && !value.contains("\r") && !value.contains("\n")
}

private func validate(_ request: Request) -> Bool {
    guard isBoundedSingleLine(request.id, maxBytes: 128) else { return false }
    guard ["get", "has", "set", "unset"].contains(request.operation) else { return false }
    guard isBoundedSingleLine(request.service, maxBytes: 200) else { return false }
    guard isBoundedSingleLine(request.account, maxBytes: 200) else { return false }
    if let label = request.label, !isBoundedSingleLine(label, maxBytes: 300) { return false }
    if request.operation == "set" {
        guard let value = request.value, isBoundedSingleLine(value, maxBytes: maxCredentialBytes) else { return false }
    }
    return true
}

private func response(_ request: Request, status: OSStatus, fields: [String: Any] = [:]) -> Data {
    var object = fields
    object["id"] = request.id
    object["status"] = Int(status)
    return try! JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
}

private func baseQuery(_ request: Request) -> [String: Any] {
    return [
        kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: request.service,
        kSecAttrAccount as String: request.account,
        kSecAttrAccessGroup as String: accessGroup,
        kSecUseDataProtectionKeychain as String: true,
    ]
}

private func authenticationContext(interactionNotAllowed: Bool = false) -> LAContext {
    let context = LAContext()
    context.interactionNotAllowed = interactionNotAllowed
    context.localizedReason = "Allow KeyringSeam to use a managed credential"
    return context
}

private func authenticationStatus(_ error: Error?) -> OSStatus {
    guard let error = error as? LAError else { return errSecAuthFailed }
    switch error.code {
    case .userCancel, .systemCancel, .appCancel:
        return errSecUserCanceled
    case .notInteractive:
        return errSecInteractionNotAllowed
    default:
        return errSecAuthFailed
    }
}

private func authenticateUser() -> AuthenticationResult {
    let context = authenticationContext()
    var policyError: NSError?
    guard context.canEvaluatePolicy(.deviceOwnerAuthentication, error: &policyError) else {
        return .failure(authenticationStatus(policyError))
    }

    let completed = DispatchSemaphore(value: 0)
    let lock = NSLock()
    var result: AuthenticationResult = .failure(errSecAuthFailed)
    context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason: context.localizedReason) { success, error in
        lock.lock()
        result = success ? .success(context) : .failure(authenticationStatus(error))
        lock.unlock()
        completed.signal()
    }
    if completed.wait(timeout: .now() + 110) == .timedOut {
        context.invalidate()
        return .failure(errSecInteractionNotAllowed)
    }
    lock.lock()
    defer { lock.unlock() }
    return result
}

private func existenceStatus(_ request: Request) -> OSStatus {
    var query = baseQuery(request)
    query[kSecReturnAttributes as String] = true
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    query[kSecUseAuthenticationContext as String] = authenticationContext(interactionNotAllowed: true)
    var item: CFTypeRef?
    return SecItemCopyMatching(query as CFDictionary, &item)
}

private func accessControl() -> SecAccessControl? {
    var error: Unmanaged<CFError>?
    return SecAccessControlCreateWithFlags(
        nil,
        kSecAttrAccessibleWhenUnlockedThisDeviceOnly,
        [.userPresence],
        &error
    )
}

private func execute(_ request: Request) -> Data {
    guard validate(request) else { return response(request, status: errSecParam) }
    var query = baseQuery(request)

    switch request.operation {
    case "has":
        let status = existenceStatus(request)
        if status == errSecSuccess || status == errSecInteractionNotAllowed {
            return response(request, status: errSecSuccess, fields: ["found": true])
        }
        return response(request, status: status, fields: ["found": false])
    case "get":
        let status = existenceStatus(request)
        if status == errSecItemNotFound {
            return response(request, status: status, fields: ["found": false])
        }
        guard status == errSecSuccess || status == errSecInteractionNotAllowed else {
            return response(request, status: status, fields: ["found": false])
        }
        let authentication = authenticateUser()
        guard case .success(let context) = authentication else {
            if case .failure(let authStatus) = authentication {
                return response(request, status: authStatus, fields: ["found": false])
            }
            return response(request, status: errSecAuthFailed, fields: ["found": false])
        }
        query[kSecReturnData as String] = true
        query[kSecMatchLimit as String] = kSecMatchLimitOne
        query[kSecUseAuthenticationContext as String] = context
        var item: CFTypeRef?
        let readStatus = SecItemCopyMatching(query as CFDictionary, &item)
        guard readStatus == errSecSuccess else {
            return response(request, status: readStatus, fields: ["found": false])
        }
        guard let data = item as? Data, let value = String(data: data, encoding: .utf8) else {
            return response(request, status: errSecDecode)
        }
        return response(request, status: readStatus, fields: ["found": true, "value": value])
    case "set":
        guard let value = request.value, let data = value.data(using: .utf8) else {
            return response(request, status: errSecParam)
        }
        let authentication = authenticateUser()
        guard case .success(let context) = authentication else {
            if case .failure(let status) = authentication { return response(request, status: status) }
            return response(request, status: errSecAuthFailed)
        }
        query[kSecUseAuthenticationContext as String] = context
        let update: [String: Any] = [kSecValueData as String: data]
        var status = SecItemUpdate(query as CFDictionary, update as CFDictionary)
        if status == errSecItemNotFound {
            guard let control = accessControl() else {
                return response(request, status: errSecAuthFailed)
            }
            query.removeValue(forKey: kSecUseAuthenticationContext as String)
            query[kSecValueData as String] = data
            query[kSecAttrAccessControl as String] = control
            query[kSecAttrSynchronizable as String] = false
            if let label = request.label { query[kSecAttrLabel as String] = label }
            status = SecItemAdd(query as CFDictionary, nil)
        }
        return response(request, status: status)
    case "unset":
        let status = existenceStatus(request)
        if status == errSecItemNotFound {
            return response(request, status: status, fields: ["deleted": false])
        }
        guard status == errSecSuccess || status == errSecInteractionNotAllowed else {
            return response(request, status: status, fields: ["deleted": false])
        }
        let authentication = authenticateUser()
        guard case .success(let context) = authentication else {
            if case .failure(let authStatus) = authentication {
                return response(request, status: authStatus, fields: ["deleted": false])
            }
            return response(request, status: errSecAuthFailed, fields: ["deleted": false])
        }
        query[kSecUseAuthenticationContext as String] = context
        let deleteStatus = SecItemDelete(query as CFDictionary)
        return response(request, status: deleteStatus, fields: ["deleted": deleteStatus == errSecSuccess])
    default:
        return response(request, status: errSecParam)
    }
}

private func readExact(_ handle: FileHandle, count: Int) throws -> Data? {
    var output = Data()
    while output.count < count {
        let chunk = try handle.read(upToCount: count - output.count) ?? Data()
        if chunk.isEmpty {
            if output.isEmpty { return nil }
            throw BrokerIOError.truncatedFrame
        }
        output.append(chunk)
    }
    return output
}

private func readFrame(_ handle: FileHandle) throws -> Data? {
    guard let header = try readExact(handle, count: 4) else { return nil }
    let bytes = [UInt8](header)
    let length = (UInt32(bytes[0]) << 24)
        | (UInt32(bytes[1]) << 16)
        | (UInt32(bytes[2]) << 8)
        | UInt32(bytes[3])
    guard length > 0 && length <= maxFrameBytes else { throw BrokerIOError.oversizedFrame }
    return try readExact(handle, count: Int(length))
}

private func writeFrame(_ payload: Data, to handle: FileHandle) throws {
    guard payload.count > 0 && payload.count <= maxFrameBytes else { throw BrokerIOError.oversizedFrame }
    var length = UInt32(payload.count).bigEndian
    var frame = Data(bytes: &length, count: MemoryLayout<UInt32>.size)
    frame.append(payload)
    try handle.write(contentsOf: frame)
}

let input = FileHandle.standardInput
let output = FileHandle.standardOutput

do {
    while let payload = try readFrame(input) {
        let request = try JSONDecoder().decode(Request.self, from: payload)
        try writeFrame(execute(request), to: output)
    }
} catch {
    // The broker deliberately emits no diagnostic payload for a malformed frame.
    // Its parent observes EOF and fails the corresponding operation closed.
    exit(EXIT_FAILURE)
}
