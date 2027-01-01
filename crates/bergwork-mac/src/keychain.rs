//! New secrets in the login keychain that every program of this user may read, as it is on Windows.
//!
//! By itself a secret belongs to the program that stored it. Without an Apple account the apps are only signed locally, and
//! macOS takes every new version for another program: after each update it asked for the password of the keychain. Measured
//! on macOS 15 on 2027-01-01 with two small programs: with the normal access list the second one is refused, with this one
//! it reads and writes without a question. The secret stays encrypted in the keychain. Once the apps are registered with
//! Apple, the normal list does and this file can go.

use std::ffi::c_void;
use std::ptr::{null, null_mut};

use objc2::rc::Retained;
use objc2::runtime::AnyObject;
use objc2_foundation::{NSArray, NSCopying, NSData, NSMutableDictionary, NSString};

type Ref = *const c_void;
const SUCCESS: i32 = 0;
const DUPLICATE: i32 = -25299;

#[link(name = "Security", kind = "framework")]
extern "C" {
    static kSecClass: &'static NSString;
    static kSecClassGenericPassword: &'static NSString;
    static kSecAttrService: &'static NSString;
    static kSecAttrAccount: &'static NSString;
    static kSecAttrAccess: &'static NSString;
    static kSecValueData: &'static NSString;
    static kSecACLAuthorizationChangeACL: &'static NSString;
    fn SecItemAdd(attributes: Ref, result: *mut Ref) -> i32;
    fn SecAccessCreate(descriptor: Ref, trusted: Ref, access: *mut Ref) -> i32;
    fn SecAccessCopyACLList(access: Ref, list: *mut Ref) -> i32;
    fn SecACLCopyAuthorizations(acl: Ref) -> Ref;
    fn SecACLSetContents(acl: Ref, applications: Ref, description: Ref, prompt: u16) -> i32;
}

/// Takes over a Core Foundation object the caller has to release
unsafe fn owned<T: objc2::Message>(reference: Ref) -> Option<Retained<T>> {
    Retained::from_raw(reference.cast_mut().cast())
}

/// An access list that lets every program read and use the secret. Who may change the list itself stays as macOS sets it.
unsafe fn open_to_all(name: &NSString) -> Result<Retained<AnyObject>, i32> {
    let name_ref: Ref = std::ptr::from_ref(name).cast();
    let mut access = null();
    let status = SecAccessCreate(name_ref, null(), &mut access);
    let access: Retained<AnyObject> = owned(access).filter(|_| status == SUCCESS).ok_or(status)?;
    let mut list = null();
    let status = SecAccessCopyACLList(Retained::as_ptr(&access).cast(), &mut list);
    let list: Retained<NSArray<AnyObject>> = owned(list).filter(|_| status == SUCCESS).ok_or(status)?;
    for acl in &list {
        let acl: Ref = Retained::as_ptr(&acl).cast();
        let rights: Option<Retained<NSArray<NSString>>> = owned(SecACLCopyAuthorizations(acl));
        if rights.is_some_and(|rights| rights.containsObject(kSecACLAuthorizationChangeACL)) {
            continue;
        }
        // No list of programs: all of them
        let status = SecACLSetContents(acl, null(), name_ref, 0);
        if status != SUCCESS {
            return Err(status);
        }
    }
    Ok(access)
}

/// Stores a new secret. `Ok(false)`: there is one already; changing it keeps its access list.
pub fn add(service: &str, account: &str, secret: &str) -> Result<bool, String> {
    let (service, account) = (NSString::from_str(service), NSString::from_str(account));
    let data = NSData::with_bytes(secret.as_bytes());
    // SAFETY: documented Security framework calls with the documented types. NSString, NSData, NSArray and NSDictionary are
    // the same objects as their Core Foundation counterparts; what a Create or Copy function returns is released by `owned`.
    let status = unsafe {
        let access = open_to_all(&service).map_err(|status| format!("keychain access list: {status}"))?;
        let item = NSMutableDictionary::<NSString, AnyObject>::new();
        let put = |key: &NSString, value: &AnyObject| item.setObject_forKey(value, objc2::runtime::ProtocolObject::from_ref(&*key.copy()));
        put(kSecClass, kSecClassGenericPassword);
        put(kSecAttrService, &service);
        put(kSecAttrAccount, &account);
        put(kSecAttrAccess, &access);
        put(kSecValueData, &data);
        SecItemAdd(Retained::as_ptr(&item).cast(), null_mut())
    };
    match status {
        SUCCESS => Ok(true),
        DUPLICATE => Ok(false),
        status => Err(format!("keychain: {status}")),
    }
}
