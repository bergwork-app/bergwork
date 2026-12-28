# Fernwork encrypted text format: FWENC1

`FWENC1` is a self-contained, versioned format for password-encrypted UTF-8 text:

```text
FWENC1.<base64url(header-json)>.<base64url(ciphertext || 16-byte-tag)>
```

The compact JSON header has these required fields, in this order when Fernwork writes it:

```json
{"v":1,"kdf":"PBKDF2","hash":"SHA-256","iter":600000,"salt":"<16-byte base64url>","cipher":"AES-256-GCM","iv":"<12-byte base64url>"}
```

- Text and passwords are UTF-8.
- PBKDF2-HMAC-SHA-256 derives a 256-bit AES key. Readers reject fewer than 600,000 or more than 10,000,000 iterations.
- Every encryption uses a cryptographically random 16-byte salt and 12-byte GCM nonce.
- AES-256-GCM uses a 128-bit authentication tag. WebCrypto appends that tag to the ciphertext.
- The ASCII bytes `FWENC1.<base64url(header-json)>` are AES-GCM additional authenticated data. Changing any parameter invalidates authentication.
- Base64URL is unpadded per RFC 4648.

The fixed interoperability vector is `test/fixtures/crypto/fwenc1-vector.json`; `python3 test/helpers/verify-crypto-fwenc1.py` independently decrypts it with Python `cryptography`.
