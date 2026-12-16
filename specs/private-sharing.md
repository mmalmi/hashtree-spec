# Private sharing

`draft` `optional`

Encrypt a private tree once. For each group, encrypt the root key with
that group's key. Each group needs one encrypted copy (a **wrap**),
regardless of size. No secret goes in the URL.

This draft extends [mutable references](references.md#visibility).
Existing public, link-private and owner-private trees stay unchanged.
Check client support before sharing.

## Trust and invitations

An **audience** is a [group](https://github.com/mmalmi/nostr-social-graph/blob/6e2aa5549e83b69719d0ee79381d60298bfb47f6/nips/fact-events.md#groups)
with a shared read key. Its first signed roster is the **genesis**.
Each revision starts an **epoch** with a fresh key. Access requires a
single verified current revision (**head**). The key lets members read.
Editing, publishing, managing the resource and signing for the author
require separate permission.

Confirm the root author, exact `d` value, group genesis ID and known
head ID together through a trusted private invitation. Verify the
history from genesis through that head. Accept only that head or a
verified successor. Get the key through the Groups delivery protocol.
A URL, name, unsolicited key or successful decryption cannot establish trust.

## Publishing a root

1. Check the owner's approved audiences and current heads. Obtain a
   current grant as a member of each group. Pause if any grant is missing.
2. Encrypt the root manifest with [rnd-v1](chk-encryption.md#randomized-encryption-rnd-v1).
   Give each newly protected object, including each chunk, a fresh random
   key. Reuse an encrypted subtree only if its earlier exposure is
   acceptable. A private parent cannot hide public children or prevent
   confirmation of guessable objects encrypted deterministically.
3. Create a kind `30064` event with empty content and exactly one each of
   `d`, `hash` and `selfEncryptedKey` as in [References](references.md#mutable-root-resolution).
   For the author, keep the NIP-44 v2 encryption of the **66-character
   hex string**. Add one tag per distinct audience.

```json
["groupKey","v1","<122 lowercase hex characters>"]
```

A shared root MUST have 1–16 distinct wraps. With none, use the existing
owner-private format. Reject duplicates, unknown versions, extra fields,
wrong lengths, malformed hex and any use of `groupKey` with `key`,
`encryptedKey`, `keyId` or `selfEncryptedLinkKey`. Ignore tag order.
Never expose reader keys, group or revision IDs, epoch digests or stable
audience hints on the root.

For groups, wrap the **33 raw bytes** (`02` followed by the 32-byte AES
key) under the current epoch key. Use this ASCII resource string without
a trailing newline.

```text
htree:30064:v1:<author-hex>:<hex-of-UTF8-d>:<hash-hex>
```

Use the event's 64-character lowercase hex author and hash. Encode the
exact UTF-8 bytes of `d` as lowercase hex. Never normalize, split as a path
or URL-encode it. Use compact UTF-8 JSON for additional authenticated data.

```json
["nostr-groups/v1","<genesis-id>","<head-id>","<resource>"]
```

For each wrap generate a fresh random 12-byte nonce. Hex-encode the
61 bytes `nonce || AES-256-GCM ciphertext || 16-byte authentication tag`.
The root author signs the whole event. Recheck policy and heads before
publishing. Rebuild if either changed.

## Reading a root

1. [Resolve the root](references.md#mutable-root-resolution). Check signature,
   author, exact name, event order and every wrap tag. If a newer signed
   root is invalid or inaccessible, readers MUST NOT fall back to an older
   or public root as current.
2. The author uses `selfEncryptedKey`. Other keys, including the author's
   other devices, use `groupKey`. Try only explicitly opened or subscribed
   `(author, d)` pairs. Limit each to 16 pinned audiences and each event
   to 16 wraps. Deduplicate trials by event ID, verified head and available
   key. Never scan all groups or decrypt a relay feed speculatively.
3. Rebuild the resource string from the signed event. Authenticate each
   candidate against the pinned genesis and sole current head. Require a
   verified 33-byte `rnd-v1` key. Check the stored root hash, decrypt locally
   and validate the manifest before showing data.
4. Try other authorized candidates if needed. If none works, keep the
   root locked. Listen for new roots, missing history and private grants.
   Retry when they arrive. Old keys and delayed events MUST NOT restore
   write access or undo revocation.

## Changes, recovery and limits

Keep approved audiences, verified heads and the last accepted root in
durable private storage. A new publisher needs authenticated recovery of
that policy or the owner's explicit review. Relays cannot reconstruct it.
Pause on gaps, forks, stale policy or unexpected access changes. For
example, a legacy writer might strip all group wraps. Resolve this with
the owner before writing again.

- **Roster change.** Wrap the root for the new head before the group can
  open it as current.
- **Removal.** Check other groups and links. A trusted remaining admin
  must generate a fresh epoch key. Drop withdrawn audiences. Republish
  with a fresh random root key and use new keys for future content.
  Replace a compromised author too, since its self-wrap preserves access.
  Old keys and downloads cannot be recalled.
- **New reader.** Sharing exposes everything reachable from the root,
  including linked history. For future content only, start an unlinked tree.
- **Offline writer.** Queue edits until policy and grants are current.
  Silence cannot prove every removal arrived. Rejecting a stale write
  after publication cannot undo disclosure.

Public events reveal sharing, author, tree name, hash, timing and wrap
count. Members see roster history. NIP-59 relays see recipients and
traffic patterns. Store only ciphertext publicly. Keep keys and plaintext
on clients.

## Application guidance

### Visibility

Offer **Public**, **Anyone with the link** and **Private**. Start private
resources with **Only me**. Keep the owner selected. Show effective access,
including inherited grants. Use **Only me** only when exclusive access is
known. After sharing, show **Me and Alice** or the group name.

For direct invitations use one group managed by the resource owner.
Before adding anyone, explain that members see roster history. Use
separate audiences within the limit or decline if disclosure is unsuitable.
For reusable groups explain that admins can add future readers. Require
explicit consent to trust a group, enable a link or migrate existing trees.

### Git and web clients

Start with read access to the whole repository and reachable history.
The proposed `#shared-private` marker requires client support and carries
no secret or audience ID. Unsupported helpers must reject it. Reserve
`#private` for owner-only use. Every push, including a forced push, needs
the pinned owner policy and correct mode. Reject missing or mismatched
markers on known shared targets. Never turn a private grant into a `#k=`
link. Web clients can use an ordinary URL after accepting the invitation.

### Drive across devices

Invite Alice's **profile**. Wrap secrets for approved **device keys**
(`AppKey` in Drive). Apps on the same phone can have separate keys.
Alice's phone can approve her laptop without a new invitation. Anyone
controlling a profile admin can add devices. Only folder admins grant
membership and roles.

These proposed defaults use the wraps above for kind `30064` roots.
Existing shares stay unchanged. Existing Drive events need a versioned
migration.

#### First contact and continuing trust

1. Check signed Drive evidence directly, for example by QR code, or find
   a linked npub. Public [rosters and acceptances](https://github.com/mmalmi/nostr-social-graph/blob/6e2aa5549e83b69719d0ee79381d60298bfb47f6/nips/fact-events.md#nostr-identity)
   reveal device keys and admin rights. A public link also reveals the npub.
2. If using an npub, verify the profile admin's link and the social
   key's acceptance. Linking or unlinking grants no rights, including
   recovery, and cannot redirect access. In all cases confirm and pin
   the profile UUID, founding event ID and verified heads. A different
   founding event needs a new invitation.
3. Use [continuity v1](https://github.com/mmalmi/nostr-social-graph/blob/6e2aa5549e83b69719d0ee79381d60298bfb47f6/nips/identity-continuity.md)
   for every pinned profile. Never fall back to date ordering.
   Check ancestry, signer rights, removals and withdrawals. Each active
   device key must accept its exact enrollment and be allowed to receive
   wrapped secrets. Allow only actions permitted by both the profile
   role and the device's capabilities. Keep incomplete or conflicting
   additions pending and keep listening.

#### When a profile changes its roster root

Social recovery keeps the UUID and founding ID. A request, friend's
report or personal decision cannot change folder access.

1. Once an unaffected folder admin verifies recovery with Alice, stop
   automatic admission from the old roster. In a signed policy, hold all
   its devices across all grants, keep revocations and writer cutoffs,
   and rotate exposed keys. Keep the old head pinned until re-invitation.
2. To restore access, the admin must separately invite Alice and sign
   a policy confirming a directly checked enrollment under the new root.
   Never carry approvals across roots. If no unaffected admin can act,
   [start a new group](#revocation-and-recovery).

While all of Alice's enrollments are held or revoked, none of her
devices can join automatically. On a merge, the hold wins over
concurrent admissions. Only an unaffected admin's explicit
re-invitation can release it.

#### One signed policy per folder

Use a group of admitted device keys, including owner devices. The
folder owner is a profile. Leave the optional permanent group `owner`
key unset by default so any device can be replaced.

Pin the first [signed policy](#folder-policy-format) at invitation.
It binds one folder to one group and records the approved enrollments.
If the policy is missing or unsupported, pause access and writes.
Never fall back to the group roster alone.

When the owner pairs a replacement, offer to confirm its exact enrollment
in each folder's signed policy after a direct check. Do this while a
trusted folder admin can sign. Pairing alone cannot clear a hold.

An admin authorized by every parent signs each update. On competing
snapshots, pause grants and writes until a signed merge covers every head
and matches the merged group. Even a former admin can cause a conflict
by signing from an older revision. Dates and private checks cannot change
grants.

Trust the direct confirmations in the first pinned policy. For each
later confirmation, remember the signer of the update that first
marked the device `confirmed`. Copying a row never confirms it again.
On forced removal of a folder admin, hold devices confirmed only
through that admin, including indirect approvals. A held device cannot
sign its way back in. An unaffected admin must check it directly and
sign its return.

Folder admins can import an external group's members as readers without
sharing that group's secret. Pin each source genesis and imported revision.
Track direct grants separately. Show the imported revision and pending
profiles. Changes take effect on admin sync. Removing one source preserves
independent grants. Device revocations apply across all sources.

Private follows can suggest recipients locally. Let the folder admin
choose whom to invite. Never share the list or turn edits into grants.

#### Automatic admission

On admin sync, process losses first, then admit eligible devices under
the existing role. Notify folder admins of every addition.

- **Approval.** Explicitly confirm at least one enrollment per invited
  profile. Trace each device to a confirmed enrollment in the signed policy.
  A clean retirement preserves that path. Forced removal, a block, a hold
  or a dispute breaks it. Hold unchecked dependents, even those admitted
  automatically. Automatic admission never counts as confirmation.
- **Independent check.** If the phone is removed, an eligible laptop can
  stay through a verified device check by a directly confirmed tablet.
  The tablet needs no admin rights. First resolve removal without the
  laptop's help.
  Record the claim ID in the signed policy. The check covers only that
  enrollment. It cannot justify a removal or the laptop's own approvals.
  A late claim needs a new signed decision. If the tablet or proof stops
  qualifying, hold the laptop unless another valid path remains.
- **Count.** Default to **10 active devices per other profile per folder**.
  Save the limit in the signed policy. Count distinct admitted device keys
  across all grants and exceptions. Exempt the owner's devices. Lowering
  the limit never evicts valid devices.
- **Overflow.** If a batch exceeds available slots, ask the folder admin
  to choose. Save pending enrollment IDs in the signed policy. Withhold
  keys until explicit approval, even if slots open. Dates cannot win a slot.
- **Rate.** Batch and rate-limit additions per profile per folder across
  syncs and replacements. A departure frees a slot without refunding the
  budget. Recheck the latest snapshot and reconcile competing proposals
  against one base before delivery. Pending or rejected additions alone
  never trigger rotation.
- **Size.** Budget for the whole roster, signed snapshot and deliveries
  including envelopes. Reserve space for existing and owner devices first.
  Keep excess additions pending and warn the admin. Above 40,000 UTF-8 bytes
  per Groups rumor, use another authenticated private transport. Never
  truncate a roster or override transport limits.

#### Revocation and recovery

Process losses even when additions are throttled. Require verified removal
by the pinned profile or imported group, valid self-revocation or signed
folder-admin removal. Never infer loss from missing events or timeouts.
Removal wins over a concurrent addition. A blocked key needs fresh eligibility
and explicit folder-admin approval acknowledging the block.

If Alice's laptop removes the phone that enrolled it, exclude the phone.
Keep the laptop only if independently confirmed in the signed policy
and still eligible. Otherwise hold it. Mutual removals hold both. Show
objections from admins confirmed in the policy before the dispute.
A majority cannot release keys. A folder admin must verify current
eligibility and sign each readmission.

If only the laptop's approval path is in doubt, verify its exact active
enrollment with Alice and sign an independent confirmation. If the
enrollment itself is contested, require a fresh add and acceptance
after recovery. Use a new key if the old one may have been copied.

Stop delivery to held and revoked devices, including the owner's. Exclude
them in one signed update. Rotate the epoch and root key once per batch.
On every head change, even an addition, republish the latest merged root
wrapped for that head. Never give a newcomer an old epoch key. If publication
fails, block writes under the old epoch. A profile keeps its role even
with no devices. An eligible device can restore access while a grant remains,
subject to the holds above.

If the permanent group owner key must leave or no trusted folder admin
can resolve a hold or fork, start a new group and signed policy. Review
members, generate fresh keys and send fresh invitations. Each member
must verify the new pin independently. An invitation from an old admin
alone is insufficient. The resource owner must approve the new audience.
Replace a lost or compromised root author too.

Accept the signed snapshot and matching group head together. Bind both
to each signed update in protected metadata. Check device admission and
writer or admin rights before publishing and on receipt. Pause writes on
gaps or conflicts. Once a revocation is known, quarantine old epoch writes.
Reauthorize and re-encrypt queued edits before sending.

### Folder policy format

Sign a private kind `7368` event with empty content. Encrypt the whole
event for authorized devices. Verify its ID, signature and parents
back to the pinned first policy. Each event gives the full policy.
Use these tags in order, repeating rows after `limit` as needed.

```json
[
  ["i", "<group-genesis>", "subject"],
  ["type", "drive_folder_policy_v1"],
  ["root", "<author>", "<exact d>"],
  ["group_head", "<group-revision>"],
  ["limit", "10"],
  ["e", "<parent-policy-id>", "", "prev"],
  ["profile", "<uuid>", "<founding-id>", "<applied-head>", "<role>"],
  ["device", "<founding-id>", "<add-id>", "<pubkey>", "<state>", "<check-id or empty>"],
  ["source", "<imported-group-genesis>", "<revision>"],
  ["via", "<source-genesis>", "<add-id>"],
  ["cutoff", "<removed-writer-add-id>", "<last-accepted-update-id or empty>"]
]
```

Use lowercase hyphenated UUIDs, 64 lowercase hex digits for IDs and keys,
and positive decimal limits without leading zeros. Sort each repeated
block lexically by its fields in order. Reject unknown tags, wrong
counts, duplicates, conflicting rows and references to absent rows.
Keep missing external proofs pending.

- **Parents.** The first policy has none. A confirmed owner device that
  administers the group signs it. Later policies link all reviewed heads.
  Keep the root, group genesis and owner profile fixed. The group head
  must equal or descend from each parent's group head.
- **Profiles.** One row per founding ID. Exactly one `owner`. Other
  direct roles are `admin`, `writer`, `reader` or `none`. A profile with
  `none` needs a `via` grant for each admitted device. Write access
  requires `writer` or higher and the device's `write` capability.
  Group admins must be confirmed devices with an `owner` or `admin`
  role. Only those admins may sign policy changes.
- **Roster roots.** Follow all verified `prev` links from `applied-head`
  to exactly one root, the founding event or an accepted recovery request.
  Ignore `previous_root` for ancestry. Reject mixed roots. Compare with
  every parent policy. A [root change](#when-a-profile-changes-its-roster-root)
  requires every old enrollment held or revoked, all cutoffs preserved
  and the first new enrollment `confirmed` by an unaffected folder admin.
- **Devices.** One row per enrollment. Only `confirmed` and `auto` rows
  under each profile's approved root grant membership. Their distinct
  keys must exactly match the group. A surviving key may have a held
  old enrollment and a confirmed new one. Use `confirmed` only after a
  direct folder-admin check. Include a check ID only when an `auto`
  row relies on that proof. Verify the checker's `confirmed` row in
  the same profile.
  A check never promotes a device to `confirmed`.
- **Sources and cutoffs.** Pin each imported revision once. Each `via`
  links one imported member key to its verified add and grants read
  access only. Keep one cutoff per removed writer, empty if no update
  was accepted. Retain revocations and cutoffs across merges.

## Interoperability vector

The [signed folder policies](../test-vectors/drive-policy-v1.json)
use the four Groups revisions below. The left branch removes Alice's
phone and holds her laptop. The right branch admits the laptop. In
either order, pause until the merge. The merge cites the confirmed
tablet's check, keeps the laptop and excludes the phone. Without the
proof, withhold keys. The merged policy ID is
`a446b140928ccc332a93a010e11207dced9c29496bf1e3c72056044973089c63`.

The [recovery example](../test-vectors/drive-recovery-v1.json) continues
from that merge. The owner holds Alice's devices. Alice's new roster
enrolls the same tablet key again. A separate invitation confirms only
the new enrollment as a reader. The old one stays held. The invitation
policy ID is `26f360023c4da149dad8e2a6e3d1e249063c5cb6210e82917f35f31c0a91951d`.

Verify each Nostr ID and BIP-340 signature. For reproduction, fill each
32-byte test secret with one repeated hex byte. Use 01 for the owner,
02 for the tablet, 03 for the phone, 04 for the laptop and 05 for the
new roster admin. Use 0e and 0f for the hold and invitation epoch keys.
Use 32 zero bytes of auxiliary randomness for these test signatures only.

The [machine-readable vector](../test-vectors/spec-vectors.json) named
`private-group-directory` encrypts the canonical empty directory. It uses
the [Groups fixture](https://github.com/mmalmi/nostr-social-graph/blob/6e2aa5549e83b69719d0ee79381d60298bfb47f6/fixtures/groups.json)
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
