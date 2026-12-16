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

Use the [Groups profile of Fact Events](https://github.com/mmalmi/nostr-social-graph/blob/77fbbefb09a13b0168f7d67be2ce0752cb2cb847/nips/fact-events.md#groups).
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

Share with a **profile** and deliver folder keys to its approved **devices**
(AppKeys). Alice can approve a laptop from her admin phone without asking
the folder owner to invite her again. Her profile admins decide which
devices belong to Alice. Only folder admins grant membership and roles.
Explain this delegation when sharing. A compromised profile admin can
authorize another device.

These are proposed Drive defaults. They leave the Groups format, root
encoding and existing shares unchanged. Use the wraps above for matching
kind `30064` roots. Existing Drive events need a versioned migration.

#### First contact and continuing trust

1. Accept signed Drive evidence directly, for example by QR, or look up a
   linked social npub. Drive publishes signed
   [identity roster operations and key acceptances](https://github.com/mmalmi/nostr-social-graph/blob/77fbbefb09a13b0168f7d67be2ce0752cb2cb847/nips/fact-events.md#nostr-identity)
   on relays. Observers can learn device public keys and profile admin
   capabilities. A public social link also connects that roster to the
   npub. A social account is optional.
2. For social lookup, verify both the profile admin's link and the social
   key's signed acceptance of that link. Confirm the intended profile and
   pin its UUID, founding roster operation and verified heads in the
   private, signed folder access snapshot. A UUID alone is insufficient.
   Linking, moving or unlinking an npub cannot redirect an existing grant.
   Social linkage alone grants no device approval, recovery or file access.
   Recovery authority requires a separate grant. A different founding
   operation requires a new invitation.
3. Apply the [identity continuity rules](https://github.com/mmalmi/nostr-social-graph/blob/77fbbefb09a13b0168f7d67be2ce0752cb2cb847/nips/identity-continuity.md)
   to the pinned history. Verify ancestry, signer authority, removals and
   withdrawals. Require an active AppKey with permission to receive
   wrapped secrets and a signed acceptance of its exact enrollment.
   On folder-admin sync, automatically admit eligible devices under the
   profile's existing role, subject to the limits below. A device cannot
   exercise permissions beyond its own capabilities. Keep incomplete or
   conflicting additions pending and keep listening.

Use a folder-specific group of admitted AppKeys, including owner devices.
Pin its genesis and head in the signed access snapshot. A folder admin can
import a verified external group as readers without distributing its secret
to Drive devices. Pin the source genesis and imported revision separately
for each import. Track direct grants independently.
**External membership changes take effect on admin sync.** Show the last
imported revision and pending profiles. Removing one source preserves any
independent grant. A verified device revocation applies across all sources.

#### One signed policy per folder

Keep the folder owner profile separate from the optional Groups `owner`
key. By default leave that key unset so the group can replace any device.
Record at least one explicitly confirmed enrollment per invited profile
as a starting point for automatic approvals.

Each private signed snapshot names its parents, folder group genesis
and head, applied profile heads, roles, device pubkeys and exact enrollment
IDs. Distinguish explicit confirmations from automatic admissions. Record
holds, rejections, revocations and each removed writer's last accepted
update. Pin the initial snapshot at invitation. Require a folder admin
authorized by every parent to sign each update. If snapshots diverge,
pause grants and writes until a signed merge covers all heads and matches
the reconciled group. Never order by time. Private checks may prompt a
pause or signed decision. They cannot edit shared grants.

#### Automatic admission

- Default to **10 active devices per other profile per shared folder**.
  Count distinct admitted AppKeys across all grants, including manual
  exceptions. Store the configurable limit with the signed folder policy.
  The owner's devices are exempt, even in shared folders. This policy
  places no device limit on the owner's own Drive.
- Trace each approval path to an explicitly confirmed enrollment in the
  signed policy. A clean self-retirement preserves the handover. A forced
  removal, block, contest or hold breaks the path. Hold unconfirmed
  dependents, including previously auto-admitted devices. An automatic
  admission cannot establish independent confirmation.
- Keep valid admissions when lowering the limit. If a batch exceeds the
  remaining slots, ask the folder admin to choose. Record the pending
  enrollment IDs in the signed policy and withhold their keys until
  explicitly approved, even if slots open. Claimed dates cannot win a
  slot. Notify folder admins of each addition.
- Batch additions and rate-limit them separately for each profile in each
  share. Persist the budget across syncs, including device replacements.
  A device leaving frees a slot without refunding the addition budget.
  Recheck the latest snapshot before committing a batch. Reconcile
  concurrent proposals against the same base before releasing grants.
  A pending or rejected device alone never triggers a key rotation.
- Enforce a separate share-wide size budget. Check the serialized roster,
  signed snapshot and wrapped deliveries against the configured transport
  limits, including envelope overhead. The Groups rumor limit is 40,000
  UTF-8 bytes. Reserve space for existing admissions and owner devices
  first. If an addition cannot fit, keep it pending and warn the admin.
  A larger roster needs another authenticated private transport. Manual
  approval cannot bypass a wire limit. Never truncate a roster.

#### Revocation and recovery

Process verified losses before additions, even when additions are throttled.
Require a verified removal from the pinned profile or imported group, a
valid device self-revocation or a signed folder-admin removal. A missing
event, partial relay response or timeout is never proof of loss. Record revoked
and explicitly rejected keys in the signed folder state. Removal wins over
concurrent additions. A new roster entry or a vacant slot cannot reactivate
a blocked key. It needs fresh eligibility and explicit folder-admin approval
that acknowledges the removal.

If a laptop removes the phone that approved it, exclude the phone.
Keep the laptop if its enrollment was independently confirmed in the
signed policy and is still eligible. Otherwise hold it for explicit
review. Concurrent mutual removals hold both. A hold suspends delivery
without declaring a final revocation. Require explicit signed approval
and current eligibility to clear it.

Stop delivery to all held and revoked devices, including owner devices.
Exclude them in one signed group update and rotate the epoch and root
key once for that batch. On every group head change, even an addition,
republish the latest merged folder root wrapped for the new head. Never
give a new device an old epoch key. If publication fails, block writes
under the old epoch. Keep a member's profile and role with zero devices
until the last membership grant ends. A new eligible device can restore
access under the same policy.

If the group has a permanent owner key that must leave, or no trusted
admin can reconcile the heads, start a new group. Review the roster,
generate fresh secrets and confirm the new pin with a fresh invitation
for each member. Require the resource owner's approval for the new
audience. If the root author key is lost or compromised, change it too.
Never follow a replacement group automatically.

Accept the signed role snapshot and matching folder group head together.
Bind each signed Drive update to both in protected metadata. Require an
admitted device and a current writer or admin role to edit. Check both
before publication and on receipt. Pause writes
on missing or conflicting state. Quarantine writes under superseded epochs
once a revocation is known. Reauthorize queued edits and encrypt them for
the current folder before sending. This cannot retract data already sent
by a writer unaware of the change.

## Interoperability vector

The [machine-readable vector](../test-vectors/spec-vectors.json) named
`private-group-directory` encrypts the canonical empty directory. It uses
the [Groups fixture](https://github.com/mmalmi/nostr-social-graph/blob/77fbbefb09a13b0168f7d67be2ce0752cb2cb847/fixtures/groups.json)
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
