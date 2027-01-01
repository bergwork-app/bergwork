import Foundation
import Security
// kc <add|addopen|read|write> <service>: one generic password in the default keychain, never with a question to the user
let marker = MARKER
SecKeychainSetUserInteractionAllowed(false)
let command = CommandLine.arguments[1], service = CommandLine.arguments[2]
let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "token"]
func say(_ status: OSStatus, _ extra: String = "") -> Never {
    print("\(marker) \(command): \(status) \(SecCopyErrorMessageString(status, nil) as String? ?? "") \(extra)")
    exit(status == errSecSuccess ? 0 : 1)
}
func open() -> SecAccess? {
    var access: SecAccess?
    guard SecAccessCreate(service as CFString, nil, &access) == errSecSuccess, let access else { return nil }
    var list: CFArray?
    guard SecAccessCopyACLList(access, &list) == errSecSuccess, let acls = list as? [SecACL] else { return nil }
    for acl in acls {
        var apps: CFArray?, text: CFString?, prompt = SecKeychainPromptSelector()
        guard SecACLCopyContents(acl, &apps, &text, &prompt) == errSecSuccess else { continue }
        let rights = SecACLCopyAuthorizations(acl) as? [String] ?? []
        if rights.contains(kSecACLAuthorizationChangeACL as String) { continue }
        let status = SecACLSetContents(acl, nil, text ?? "" as CFString, [])
        print("  acl \(rights.count) rights -> any: \(status)")
    }
    return access
}
switch command {
case "add", "addopen":
    var item = query
    item[kSecValueData as String] = Data(repeating: 65, count: 3000)
    if command == "addopen" { item[kSecAttrAccess as String] = open() }
    say(SecItemAdd(item as CFDictionary, nil))
case "read":
    var find = query, out: CFTypeRef?
    find[kSecReturnData as String] = true
    let status = SecItemCopyMatching(find as CFDictionary, &out)
    say(status, "\((out as? Data)?.count ?? 0) bytes")
default: say(SecItemUpdate(query as CFDictionary, [kSecValueData as String: Data(repeating: 66, count: 2900)] as CFDictionary))
}
