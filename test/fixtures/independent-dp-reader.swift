import Foundation
import LocalAuthentication
import Security

guard CommandLine.arguments.count == 3 else {
    print("{\"status\":-50,\"readable\":false}")
    exit(EXIT_FAILURE)
}

let context = LAContext()
context.interactionNotAllowed = true
let query: [String: Any] = [
    kSecClass as String: kSecClassGenericPassword,
    kSecAttrService as String: CommandLine.arguments[1],
    kSecAttrAccount as String: CommandLine.arguments[2],
    kSecAttrAccessGroup as String: "TU8DF2JWHF.org.fieldnote.keyringseam.broker",
    kSecUseDataProtectionKeychain as String: true,
    kSecUseAuthenticationContext as String: context,
    kSecReturnData as String: true,
    kSecMatchLimit as String: kSecMatchLimitOne,
]
var item: CFTypeRef?
let status = SecItemCopyMatching(query as CFDictionary, &item)
let readable = status == errSecSuccess && item is Data
print("{\"status\":\(status),\"readable\":\(readable)}")
