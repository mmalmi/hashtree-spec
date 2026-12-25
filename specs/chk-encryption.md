# Object encryption

`draft`

This document defines optional per-object encryption with explicit suites: deterministic `chk-v1`, randomized `rnd-v1`, and optional compressed leaf suites `chk-deflate-v1` and `rnd-deflate-v1`.

Encryption is optional per object. An unencrypted object is stored as plaintext
and addressed by its SHA-256 hash; it has no decryption key. Libraries MAY
encrypt by default. This specification defines how encrypted objects are
encoded, independently of that default.

Servers do not implement this specification. Clients upload ciphertext as normal Blossom blobs.

## Key encoding and suite registry

An absent key means plaintext. A present key selects exactly one suite:

| Encoded key | Suite | Stored bytes |
| --- | --- | --- |
| `01` followed by 32 bytes | `chk-v1` | AES-GCM ciphertext and 16-byte tag |
| `02` followed by 32 bytes | `rnd-v1` | 12-byte nonce, ciphertext, 16-byte tag |
| `03` followed by 32 bytes | `chk-deflate-v1` | `chk-v1` over raw DEFLATE (RFC 1951) leaf bytes |
| `04` followed by 32 bytes | `rnd-deflate-v1` | `rnd-v1` over raw DEFLATE (RFC 1951) leaf bytes |

The current format uses a 33-byte suite-prefixed key. Readers MUST accept
`chk-v1` and `rnd-v1`, and SHOULD accept `chk-deflate-v1` and `rnd-deflate-v1`.
Readers MAY also support the
[legacy CHK key encoding](migration.md#new-writes-and-existing-data).
They MUST reject unsupported lengths and unknown suite identifiers. They
MUST NOT guess a suite or retry failed decryption as plaintext. An empty key
is invalid. The suite byte is part of the encoded key, not the
raw AES key or ciphertext.

The suite is independent for every object, including manifests and chunks,
except that compressed suites (`03` and `04`) apply only to leaf data chunks
and MUST NOT be used for manifest nodes (`t = 1`, `t = 2`, or `t = 3`).
A tree MAY contain plaintext and multiple encryption suites. Encrypting a
parent does not imply an encryption suite for its children.

## Rationale

Random encryption gives the same file a new ciphertext every time.

Content Hash Key (CHK) gives the same plaintext the same `chk_key`, ciphertext, and Blossom hash. This enables deduplication across independent encryptions. Randomized encryption prevents that deduplication, but both suites retain immutable ciphertext caching, hash verification, and accounting by stored bytes.

A server or P2P peer can choose to store only encrypted content. Since it never receives plaintext, it stores opaque ciphertext instead of readable user content and does not need to inspect hosted blobs like a plaintext media server.

## Terms

- `plaintext`: bytes before encryption.
- `ciphertext`: encrypted bytes stored as the Blossom blob, including the AES-GCM tag.
- `blob_hash`: `SHA256(ciphertext)`.
- `chk_key`: `SHA256(plaintext)`.

## CHK encryption

To encrypt:

1. Compute `chk_key = SHA256(plaintext)`.
2. Derive `aes_key = HKDF-SHA256(ikm = chk_key, salt = "hashtree-chk", info = "encryption-key", length = 32)`.
3. Encrypt `plaintext` with AES-256-GCM using `aes_key`, a 12 byte zero nonce, and empty additional authenticated data.
4. Store `ciphertext = aes_gcm_ciphertext || 16_byte_tag`.
5. Address the blob by `blob_hash = SHA256(ciphertext)`.

AES-256-GCM is used because it is widely available in browser WebCrypto and native crypto libraries.

Writers MUST derive `chk_key` from the plaintext. They MUST NOT use arbitrary keys with the zero nonce.

The zero nonce is safe only because `aes_key` is derived from the plaintext:
distinct plaintexts yield distinct keys except with negligible collision
probability. Reusing a key with the zero nonce across different plaintexts
leaks the XOR of those plaintexts and can enable authentication-key recovery
and ciphertext forgery.

## CHK decryption

To decrypt:

1. Verify `SHA256(ciphertext) == blob_hash`.
2. Derive `aes_key` from `chk_key`.
3. AES-GCM decrypt with the zero nonce.
4. Verify `SHA256(plaintext) == chk_key`.

If any step fails, clients MUST reject the blob.

The `blob_hash` and `chk_key` checks are security-critical and MUST NOT be skipped as an optimization.

For large or streamable content, encrypt each chunk separately. Each chunk MUST derive its own `chk_key` from its own plaintext (`chk_key = SHA256(chunk_plaintext)`). Clients MUST NOT reuse one key across multiple chunks with the zero nonce.

## Randomized encryption (`rnd-v1`)

For each new object encryption, generate an independent cryptographically
random 32-byte AES key and 12-byte nonce. Encrypt with AES-256-GCM using empty
additional authenticated data. Store `nonce || ciphertext || 16-byte tag`,
addressed by SHA-256 of all stored bytes. The encoded key is `02 || aes_key`.
Writers MUST NOT reuse a key/nonce pair across different plaintexts.

To read, verify the stored hash, require at least 28 stored bytes, extract the
first 12 bytes as nonce, and authenticate/decrypt the remaining bytes using
the raw key after the suite byte. Authentication failure MUST reject the
object. There is no CHK plaintext-hash/key equality check for this suite.

Unlike CHK, independent writes of equal plaintext produce different objects.
The stored ciphertext remains immutable and reusable by caches and peers.
Randomized encryption does not hide object size, access patterns, or the reuse
of an already published reference.

## Compressed leaf suites (`chk-deflate-v1`, `rnd-deflate-v1`)

Because ciphertext is high-entropy, storage hosts, CDNs, and peer transports
cannot compress encrypted blobs in transit or at rest. Suites `03` and `04`
allow writers to compress leaf data chunks with raw DEFLATE (RFC 1951, no
zlib/gzip wrapper header) before encrypting. No outer framing or checksum is
added because AES-GCM and the stored hash already authenticate the compressed
bytes.

### Scope and link sizes

- Suites `03` and `04` MUST ONLY be used on leaf data chunks (`t = 0` links or
  standalone single-chunk file roots). Writers MUST NOT compress manifest nodes
  (`t = 1`, `t = 2`, `t = 3`), and readers MUST reject compressed suites on
  manifest links and MUST NOT parse decompressed bytes from suites `03` or `04`
  as a manifest node.
- In any parent link referencing a compressed leaf chunk, the link's `s` field
  MUST remain the **uncompressed plaintext** byte length so range reads and file
  sizes stay exact without fetching chunks.
- Writers SHOULD only emit a compressed suite when compression meaningfully
  reduces size (for example, at least 1/8 smaller on chunks above a small
  minimum size), falling back to `chk-v1` or `rnd-v1` for incompressible or tiny
  chunks.
- Writers MUST NOT enable `rnd-deflate-v1` (`04`) by default: compressed chunk
  lengths can fingerprint known files when randomized encryption is chosen to
  hide content identity.

### `chk-deflate-v1` (`03`)

To encrypt a leaf chunk `plaintext` (at most `8388608` bytes):

1. Encode `deflated = deflate_raw(plaintext)` using RFC 1951 raw DEFLATE.
2. Compute `chk_key = SHA256(deflated)`.
3. Derive `aes_key = HKDF-SHA256(ikm = chk_key, salt = "hashtree-chk", info = "encryption-key", length = 32)`.
4. Encrypt `deflated` with AES-256-GCM using `aes_key`, a 12-byte zero nonce, and empty additional authenticated data.
5. Store `ciphertext = aes_gcm_ciphertext || 16_byte_tag`, addressed by `blob_hash = SHA256(ciphertext)`.
6. Encode the key as `03 || chk_key`.

Writers MUST derive `chk_key` from `deflated`, NEVER from `plaintext`. Two
encoders or compression levels can produce different `deflated` bytes for the
same `plaintext`; deriving `chk_key` from `plaintext` would encrypt distinct
inputs under one key and the zero nonce, breaking AES-GCM.

### `rnd-deflate-v1` (`04`)

To encrypt a leaf chunk `plaintext` (at most `8388608` bytes):

1. Encode `deflated = deflate_raw(plaintext)` using RFC 1951 raw DEFLATE.
2. Generate an independent random 32-byte `aes_key` and 12-byte `nonce`.
3. Encrypt `deflated` with AES-256-GCM using `aes_key`, `nonce`, and empty additional authenticated data.
4. Store `nonce || aes_gcm_ciphertext || 16_byte_tag`, addressed by `blob_hash = SHA256(stored)`.
5. Encode the key as `04 || aes_key`.

### Decryption and decompression bounds

Suites `03` and `04` define a fixed maximum uncompressed chunk size of
**8 MiB (`8388608` bytes)**. To read a compressed object:

1. Verify `SHA256(stored) == blob_hash` and authenticate/decrypt `deflated`
   using `chk-v1` (including `SHA256(deflated) == chk_key`) for suite `03`, or
   `rnd-v1` for suite `04`.
2. Determine the output limit: when read through a parent link with size `s`,
   reject immediately if `s > 8388608` and set `limit = s`; when opened from a
   parentless root reference (`nhash`), set `limit = 8388608`.
3. Inflate `deflated` with RFC 1951 raw DEFLATE using a bounded stream that
   aborts immediately if output exceeds `limit`.
4. Reject malformed DEFLATE streams and any trailing bytes after the DEFLATE
   end-of-block marker.
5. When read through a parent link with size `s`, verify that the inflated
   length equals `s` exactly.

## Security

CHK reveals plaintext equality to anyone who can observe blob hashes or ciphertext.

CHK is vulnerable to confirmation attacks for guessable plaintext. Do not use CHK alone for low-entropy secrets or content where equality leakage is unacceptable.

Compressing before encryption reveals information about plaintext redundancy through stored ciphertext size. Do not compress chunks that mix attacker-controlled input with confidential secrets in the same chunk. Under `chk-deflate-v1`, different DEFLATE encoders or levels produce different keys and blob hashes for the same plaintext; multi-writer metadata SHOULD record plaintext `content_hash` separately when deduplicating across writers.

Encoded keys are bearer secrets and MUST NOT be sent to storage servers.

## Reference implementation

See the [Rust and TypeScript implementations](https://github.com/mmalmi/hashtree).

## Test Vectors

### Empty Plaintext

```text
plaintext:
chk_key: e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
ciphertext: 7cd161ae8406d82cdf553c1100d012db
blob_hash: 346c46e7cc6722c99efe7f7bc316d8f3ff5f025f1031bf94418ef4db891e04cd
```

### `hello`

```text
plaintext: 68656c6c6f
chk_key: 2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
ciphertext: c65308d9c8649ff1c59820d0b3a030db34ad00f92d
blob_hash: 70b977414934faa6270f323f117d05dbcc412e9d7ba2354b4d0f88f60aad2461
```

### Versioned `hello` keys

The CHK ciphertext above is unchanged when the key is prefixed with `01`:

```text
versioned_chk_key: 012cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824
```

The following deterministic fixture fixes the otherwise random key and nonce
for reproducibility. Production writers MUST generate fresh randomness.

```text
plaintext: 68656c6c6f
rnd_raw_key: 0202020202020202020202020202020202020202020202020202020202020202
versioned_rnd_key: 020202020202020202020202020202020202020202020202020202020202020202
nonce: 000102030405060708090a0b
ciphertext: 000102030405060708090a0b216d8e96be582844fc3a4e2a23eecfbe1a29cd5b6b
blob_hash: 819b3a52aa2550b762399299892a6b613b7071c57d95787a1915310afd50fc7b
```

### Compressed leaf vectors (`chk-deflate-v1` and `rnd-deflate-v1`)

Plaintext is `"hello hello hello hello hello hello hello hello"` (47 bytes),
raw DEFLATE encoded as `cb48cdc9c957c820960400` (11 bytes). Readers MUST
accept any valid RFC 1951 raw DEFLATE stream, not only this specific encoder
output.

`chk-deflate-v1` (`03`):

```text
plaintext: 68656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f
deflated: cb48cdc9c957c820960400
chk_key: 3b5a6262aa129244644e8ce77744dd42d99838642cb52d5e2c3efe0761db9ab7
versioned_chk_deflate_key: 033b5a6262aa129244644e8ce77744dd42d99838642cb52d5e2c3efe0761db9ab7
ciphertext: 979b95402c9eb35316c7a5173276f6d55b2f4b37d8ba7b9857b583
blob_hash: 27021ef9ccaa078474c567a01dcf8ef659c3c0ff73460766379124a7f87a93df
```

`rnd-deflate-v1` (`04`, deterministic key and nonce for test reproducibility):

```text
plaintext: 68656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f2068656c6c6f
deflated: cb48cdc9c957c820960400
rnd_deflate_raw_key: 0404040404040404040404040404040404040404040404040404040404040404
versioned_rnd_deflate_key: 040404040404040404040404040404040404040404040404040404040404040404
nonce: 000102030405060708090a0b
ciphertext: 000102030405060708090a0bf0ccdeb85d379ab8c1a33824d3ba52af95a8aeec6a0ef8a5d1727a
blob_hash: d47e504f66cbf9a115898a27629771b9485e03b108e91a1881f0e4b818b4ef55
```
