# Private sharing

`draft` `optional`

A publisher can give several people access to a private tree without sending
a secret in the URL. The publisher encrypts the tree once, then encrypts
its root key once for each group. Adding a reader to a group changes who
gets its next key. Ordinary updates cost one wrap per group regardless of
member count.

This proposal extends [mutable references](references.md#visibility).
It leaves public, link-private and existing owner-private trees unchanged.
It specifies a wire format for review. Client support is not assumed.

## Trust and invitations

Use the [Groups profile of Fact Events](https://github.com/mmalmi/nostr-social-graph/blob/db3fb104f33dc208a828ad198bd9e5a738560ec2/nips/fact-events.md#groups).
An **audience** here is a keyed group with a verified founding event
(genesis), signed roster history and one current revision (head). Its
epoch key lets all current members read. It conveys no authority to publish,
edit, administer the resource or sign for the root author.

Before use, authenticate the binding between the exact root author and
`d` value, the permitted group genesis ID and a known head ID. Exchange
this binding privately, for example through a trusted application invitation
from the resource owner. Verify ancestry from genesis through the invited
head and accept only that head or a verified successor as current. Use the
Groups delivery rules for the current secret. A bare URL identifies the
resource but grants no access. Never infer trust from a matching group name,
an unsolicited key or a successful decryption.

## Publishing a root

1. Verify the approved audiences and their current heads. Each audience
   needs a fresh epoch key on every roster change. Obtain the current
   grants as a member of each group. If any grant is unavailable, pause
   the update instead of silently omitting readers.
2. Encrypt the root manifest with [rnd-v1](chk-encryption.md#randomized-encryption-rnd-v1).
   Use independent fresh randomized keys for all newly protected objects,
   including chunks. Existing encrypted subtrees MAY be reused if their
   previous disclosure is acceptable. A private parent cannot hide public
   descendants or prevent confirmation of guessable deterministic objects.
3. Prepare a kind `30064` event with exactly one each of `d`, `hash` and
   `selfEncryptedKey` as in [References](references.md#mutable-root-resolution).
   Keep the author's NIP-44 v2 encryption of the **66-character hex string**.
   Use empty event content. Add one tag of the following form for each
   distinct audience.

```json
["groupKey","v1","<122 lowercase hex characters>"]
```

A shared root MUST contain 1–16 distinct wraps. With zero wraps use the
existing owner-private format. Reject duplicate wraps, unknown versions,
extra fields, wrong lengths or malformed hex. Reject any combination of
`groupKey` with `key`, `encryptedKey`, `keyId` or `selfEncryptedLinkKey`.
Never put reader keys, group IDs, revision IDs, epoch digests or stable
audience hints on the root. Do not assign meaning to tag order.

For every wrap, use the Groups encrypted-resource format with the current
group epoch key. The plaintext is the **33 raw bytes** of the encoded root
key (`02` followed by the 32-byte AES key). The resource is the ASCII
string below, with no trailing newline.

```text
htree:30064:v1:<author-hex>:<hex-of-UTF8-d>:<hash-hex>
```

Author and hash are the event's 64-character lowercase hex values. Encode
the exact `d` string as UTF-8 then lowercase hex. Do not normalize Unicode,
split it as a path or use its URL spelling. The Groups additional
authenticated data, encoded as compact UTF-8 JSON, is therefore

```json
["nostr-groups/v1","<genesis-id>","<head-id>","<resource>"]
```

Generate a fresh random 12-byte nonce for **each** wrap. Hex-encode the
61 bytes `nonce || AES-256-GCM ciphertext || 16-byte authentication tag`.
Sign the complete event as the root author. Recheck the owner policy and
selected heads before releasing it. Abort and rebuild if either changed.

## Reading a root

1. Follow [mutable root resolution](references.md#mutable-root-resolution),
   including signature, author, exact name and event ordering. Validate all
   wrap tags before trying keys. A malformed or inaccessible newer signed
   root MUST NOT cause fallback to an older or public root as current.
2. The author can recover the root key with `selfEncryptedKey`. Other
   devices, including a sibling device with a different signing key, use
   `groupKey`. Only try wraps for an explicitly opened or subscribed
   `(author, d)`. Use at most 16 current pinned audiences for that resource
   and 16 wraps per event. Never scan all saved groups or decrypt a relay
   feed speculatively. Deduplicate trials by event ID, verified head and
   available key. Retry when a missing grant arrives.
3. Reconstruct the resource from the signed event. Authenticate each
   candidate with its pinned genesis and unique current head. Accept only an
   authenticated 33-byte `rnd-v1` key. Verify the stored root hash, decrypt
   locally and validate the manifest before exposing data. A failed trial
   permits another authorized candidate. No success means the root stays
   locked. Missing grants or history can still arrive later.
4. Keep previously authorized history distinct from current access. An old
   key or delayed event MUST NOT restore write authority or roll back a
   known revocation. Continue listening for newer roots and private grants.

## Changes, recovery and limits

Keep the owner's approved audience IDs, verified heads and last accepted
root in durable private state. A new publisher device needs authenticated
policy recovery or explicit owner review of those bindings. A relay result,
including an empty result, cannot reconstruct the intended audience. Pause
publishing on missing history, competing heads, stale policy or an
unexpected change of access. For example, a legacy writer might strip all
wraps while preserving `selfEncryptedKey`. Surface a conflict and reconcile
with the owner before the next write.

On any roster change, the publisher needs to wrap the root for the new
head before that group can open it as current. When removing a reader,
check every access path. A second group or a separate link may still give
them access. A continuing, trusted admin must generate the replacement
epoch key. Drop withdrawn audiences and republish under a fresh randomized
root key. If the root author key is compromised, move to a newly trusted
author as well. The self-encrypted copy would otherwise preserve access.
Use fresh keys for subsequent private content. Replacing wraps cannot
revoke old keys or erase downloads.

A new reader can traverse **everything reachable from the root**, including
linked history. For future-only sharing, start
a separate tree without links to that history.

An offline publisher may miss a revocation. Queue edits locally while
updates are unresolved. Refresh policy and grants before releasing queued
work. Quarantining a stale write after it appears cannot undo disclosure.
No quiet period proves that all removals have been received.

The public event reveals its author, tree name, hash, timing and number of
wraps. It reveals that a tree is shared. Recipients can see their group's
signed roster history, including former members. NIP-59 relays can observe
delivery recipients and traffic patterns. Public storage endpoints only
need the stored ciphertext. Keep decryption keys and plaintext client-side.

## Application guidance

These examples describe proposed integration choices. They do not change
the reference syntax or grant application roles.

### Visibility

Offer **Public**, **Anyone with the link** and **Private**. A new private
resource starts as **Only me**. Keep the owner selected. Adding people
or groups changes the private summary, for example to **Me and Alice** or
**Family**. Show all effective access paths, including inherited access.
Use **Only me** only when exclusive access is known.

For direct invitations, create one owner-managed group for that resource.
Explain that members can see roster history **before** adding them. If that
disclosure is unsuitable, use separate audiences within the bound or
decline the share. For a reusable group, explain that its admins can admit
future readers. Require an explicit choice. Never migrate existing trees,
enable a link or trust a new group silently.

### Git and web clients

Start with read access to a complete repository, including reachable Git
history. The proposed Git fragment `#shared-private` signals required client
support and contains no secret or audience ID. An unsupported helper must
reject it. Keep `#private` for owner-only Git use. A push, including a
forced push, requires the pinned owner policy and the correct mode. Refuse
a missing or mismatched marker on a known shared target. Never generate a
`#k=` link from a private grant. Web clients can use an ordinary resource
URL after accepting an invitation.

### Drive across devices

Drive has its own device and role model. Use a folder-specific group of
verified active device keys (AppKeys), including the owner's devices. Keep
reusable external group secrets off those devices. The Drive adapter can
reuse the wrap format for a kind `30064` root matching this profile. Existing
Drive events require their own versioned migration.

- A Drive admin with access to the source group imports its verified
  roster as **readers**. Pin the source genesis and imported revision in
  the private, signed Drive access snapshot alongside the folder group's
  genesis and head. Track direct grants and each import separately.
  Show unverified profiles or missing devices as pending and retry them
  on sync. Incomplete evidence or a timeout MUST NOT prune anyone.
- **External changes take effect on admin sync.** Show the last imported
  revision and any pending updates. Resolve active devices from verified
  profile evidence. Reconcile all sources in one reviewed update. A revoked
  device loses access even if the person remains a member. On loss rotate
  the folder epoch and root key, including for a lost owner device. Deliver
  the new grant only to remaining devices. A new device needs verified
  enrollment and fresh delivery.
- Accept the signed role snapshot and matching folder head together. While
  either is missing or conflicting, pause publication. Require both active
  membership and an explicit Drive writer or admin role to edit. Membership
  alone never upgrades a reader. Removing a role alone can leave read access.
  Bind each signed Drive update to the exact access snapshot and folder
  head in protected metadata. Check both pins and the publisher's role
  before publishing and on receipt. Quarantine updates for superseded
  epochs. Reauthorize queued edits and encrypt them for the current folder
  before sending.

## Interoperability vector

The [machine-readable vector](../test-vectors/spec-vectors.json) named
`private-group-directory` encrypts the canonical empty directory. It uses
the [Groups fixture](https://github.com/mmalmi/nostr-social-graph/blob/db3fb104f33dc208a828ad198bd9e5a738560ec2/fixtures/groups.json)
at its merged head. All keys and nonces below are test inputs only.
The first 12 bytes of `stored` and `group_key` are their respective nonces.

```text
d: team/été
encoded_key: 02202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f
stored: 00112233445566778899aabbd6fda185ad52c37c32010b77478219efb047f5548a4ccf
root_hash: 3cfa933d2f5a89c805080e56a7e269a0e5ae6a533bd90bbc93c07288f8850324
resource: htree:30064:v1:1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f:7465616d2fc3a974c3a9:3cfa933d2f5a89c805080e56a7e269a0e5ae6a533bd90bbc93c07288f8850324
group_key: c0c1c2c3c4c5c6c7c8c9cacb00435499a39addde76207aa2c4d0ed6d0cb901413c49396abee3ce3bae3b63446f3bcb31e0e4a93da6f531b0834868321a
```
