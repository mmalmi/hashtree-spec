# Private sharing

`draft` `optional`

Encrypt the tree once. Each group gets one encrypted root key (**wrap**)
regardless of membership. The URL carries no secret.

Check support for this [mutable reference](references.md#visibility) extension.
Public, link-private and owner-private trees stay unchanged.

[Publish](#publishing-a-root) · [Read](#reading-a-root) · [Revoke](#changes-recovery-and-limits) · [Git](#git-and-web-clients) · [Drive](#drive-across-devices) · [Test vectors](#interoperability-vector)

## Trust and invitations

An **audience** is a [group](https://github.com/mmalmi/nostr-social-graph/blob/7873532d2fbb6c2f9c8a772cf8807eff5006ddb2/nips/fact-events.md#groups)
with a shared read key. The first signed roster is its **genesis**.
Each revision starts an **epoch** with a fresh key. Require one verified
current revision (**head**). Editing, publishing, administration and
signing for the author need separate permissions.

In a trusted private invitation, confirm the root author, exact `d`,
group genesis ID and known head ID together. Verify history from genesis.
Accept only that head or a verified successor. Use Groups key delivery.
URLs, names, unsolicited keys and successful decryption prove no authority.

## Publishing a root

1. Verify current heads and membership grants for every owner-approved
   audience. Pause on missing grants.
2. Encrypt the root manifest with [rnd-v1](chk-encryption.md#randomized-encryption-rnd-v1).
   Use fresh random keys per newly protected object, including each chunk.
   Reuse encrypted subtrees only if earlier exposure is acceptable. Private
   parents cannot hide public children or prevent confirmation of guessable
   objects encrypted deterministically.
3. Create kind `30064` with empty content and one each of `d`, `hash`
   and `selfEncryptedKey` per [References](references.md#mutable-root-resolution).
   For the author, NIP-44 v2 encrypts the **66-character hex string**.
   Add one tag per distinct audience.

```json
["groupKey","v1","<122 lowercase hex characters>"]
```

Shared roots MUST have 1–16 distinct wraps. With none, use the
owner-private format. Ignore order. Reject duplicates, unknown versions, extra fields,
wrong lengths, malformed hex or `groupKey` alongside `key`, `encryptedKey`,
`keyId` or `selfEncryptedLinkKey`. Never expose reader keys, group or
revision IDs, epoch digests or stable audience hints on the root.

Wrap **33 raw bytes** (`02` plus the 32-byte AES key) under the current
epoch key. Build this ASCII resource without a trailing newline.

```text
htree:30064:v1:<author-hex>:<hex-of-UTF8-d>:<hash-hex>
```

Author and hash are 64 lowercase hex characters each. Use lowercase
hex of the exact UTF-8 bytes of `d`. Never normalize, split into paths
or URL-encode. Authenticate this compact UTF-8 JSON as additional data.

```json
["nostr-groups/v1","<genesis-id>","<head-id>","<resource>"]
```

Per wrap, generate a fresh random 12-byte nonce. Hex-encode the 61 bytes
`nonce || AES-256-GCM ciphertext || 16-byte authentication tag`.
The root author signs the whole event. Recheck policy and heads before
publishing. Rebuild on change.

## Reading a root

1. [Resolve](references.md#mutable-root-resolution). Check signature,
   author, exact name, order and all wraps. If a newer signed root is
   invalid or inaccessible, readers MUST NOT fall back to older or
   public roots as current.
2. The author's key uses `selfEncryptedKey`. Others, including the
   author's other devices, use `groupKey`. Try only explicitly opened
   or subscribed `(author, d)` pairs. Limit to 16 pinned audiences per pair and 16 wraps
   per event. Deduplicate by event ID, verified head and available key.
   Never scan all groups or speculatively decrypt feeds.
3. Rebuild the resource from the signed event. Authenticate against
   pinned genesis and sole current head. Require a verified 33-byte
   `rnd-v1` key. Check stored root hash, decrypt locally and validate
   the manifest before display.
4. If all authorized candidates fail, stay locked. Listen and retry as
   roots, missing history or private grants arrive. Old keys and delayed
   events MUST NOT restore writes or undo revocation.

## Changes, recovery and limits

Privately persist approved audiences, verified heads and last accepted
root. New publishers need authenticated policy recovery or explicit
owner review. Relays cannot reconstruct policy.

Pause on gaps, forks, stale policy or unexpected changes like a legacy
writer stripping wraps. Resolve with the owner before writing.

- **New head.** Rewrap for it before opening the root as current.
- **Removal.** Check other groups and links. A trusted remaining admin
  generates a fresh epoch key. Drop withdrawn audiences. Republish under
  a fresh random root key. Use new keys for future content. Replace
  compromised authors whose self-wraps preserve access. Old keys and
  downloads cannot be recalled.
- **New reader.** All reachable history becomes visible. Start an
  unlinked tree for future content only.
- **Offline writer.** Queue until policy and grants are current. Silence
  cannot rule out removals. Rejecting published writes cannot undo disclosure.

Public events reveal sharing, author, tree name, hash, timing and wrap
count. Members see roster history. NIP-59 relays see recipients and
traffic patterns. Store only ciphertext publicly. Keep keys and
plaintext on clients.

## Application guidance

### Visibility

Offer **Public**, **Anyone with the link** and **Private**. Default private
resources to **Only me**. Keep the owner selected. Show effective access
including inherited grants. Reserve **Only me** for verified exclusivity.
After sharing show **Me and Alice** or the group name.

Use one owner-managed group for direct invites. Explain roster visibility
first. If unsuitable, separate audiences within limits or decline. Explain
that reusable group admins can add readers. Require explicit consent to
trust groups, enable links or migrate trees.

### Git and web clients

Start with read access to the whole repository and reachable history.
The proposed `#shared-private` marker carries no secret or audience ID.
Unsupported helpers must reject it. Reserve `#private` for owner-only use.

Require pinned owner policy and correct mode on every push, even forced.
Reject missing or mismatched markers on known shared targets. Never turn
private grants into `#k=` links. Web clients can use ordinary URLs after acceptance.

### Drive across devices

Invite Alice's **profile**. Wrap secrets for approved **device keys**
(`AppKey`). Apps on one phone can hold separate keys. Anyone controlling a profile
admin can add devices without another invitation. Only folder admins
grant membership and roles.

These proposed kind `30064` defaults leave shares unchanged.
Existing Drive events require versioned migration.

#### First contact and continuing trust

1. Verify signed evidence directly (e.g. QR) or check a linked npub
   against the profile admin's link and social key's acceptance.
   Public [rosters and acceptances](https://github.com/mmalmi/nostr-social-graph/blob/7873532d2fbb6c2f9c8a772cf8807eff5006ddb2/nips/fact-events.md#nostr-identity)
   reveal device keys and admin rights. Public links also expose the npub.
   Linking or unlinking cannot redirect access or grant rights, including recovery.
2. Confirm and pin UUID, founding ID and verified heads. A different
   founding event requires a new invitation. Apply [continuity v1](https://github.com/mmalmi/nostr-social-graph/blob/7873532d2fbb6c2f9c8a772cf8807eff5006ddb2/nips/identity-continuity.md)
   to ancestry, signer rights, removals and withdrawals. Never order by date.
3. Require active devices to accept their exact enrollment and qualify
   for wrapped secrets. Enforce both profile role and device capabilities.
   Keep incomplete or conflicting additions pending and keep listening.

#### One signed policy per folder

Pin the first [signed policy](#folder-policy-format) at invitation.
It binds a folder to one group of admitted device keys, including
the owner's. The folder owner is a profile. Leave permanent group
`owner` unset by default so every device is replaceable.

- **Updates.** Pause access and writes on missing or unsupported policy.
  A roster alone never suffices. Require a signer authorized by every
  parent. Even former admins can fork older revisions. On conflict,
  pause grants and writes until a signed merge covers every head and
  matches the merged group. Dates and private checks cannot change grants.
- **Confirmations.** Trust initial direct checks. Later, record who
  first signed each `confirmed` decision. Copying never reconfirms.
  Forced admin removal holds devices relying solely on that admin,
  even indirectly. Only an unaffected admin can directly recheck and
  sign their return. Offer to confirm owner replacements per folder
  while a trusted admin can sign. Pairing alone cannot clear holds.
- **Imports.** Admins can import readers without sharing the source
  group's secret. Pin its genesis and revision. Show the revision and
  pending profiles. Apply changes on admin sync. Track direct grants
  separately. Dropping a source preserves independent grants.
  Device revocation spans all sources.
- **Suggestions.** Private follows can suggest invitees locally. Folder
  admins choose. Never disclose the list or turn edits into grants.

#### Automatic admission

On admin sync, process losses first even when throttling additions.
Admit eligible devices under the existing role and notify admins of each.

Directly confirm at least one enrollment per profile in policy.
Trace each device to a confirmed enrollment. Clean retirement preserves the path. Forced
removal, blocks, holds or disputes break it. Hold unchecked dependents.
Automatic admission never counts as confirmation.

**Independent check.** Resolve phone removal without the laptop it
enrolled. A directly confirmed tablet, even a non-admin, can vouch for
that exact eligible laptop enrollment. Record the verified claim ID
in policy. It cannot justify removal or the laptop's approvals. Late
claims need new signed decisions. If tablet or proof loses eligibility,
hold the laptop unless another valid path remains.

- **Limit.** Record **10 active device keys per other profile per folder**
  by default. Count distinct keys across grants and exceptions. Exempt
  owner devices. Lowering the limit never evicts valid devices.
- **Overflow.** If a batch exceeds free slots, admins choose regardless
  of date. Record pending enrollment IDs in policy. Withhold keys until
  explicit approval even if slots open.
- **Rate.** Batch and rate-limit per profile and folder across syncs and
  replacements. Departures free slots without refunding budget. Recheck
  the latest snapshot and reconcile proposals on one base before delivery.
  Pending or rejected additions alone never trigger rotation.
- **Size.** Budget for roster, signed snapshot and deliveries with envelopes.
  Prioritize existing and owner devices. Warn admins and defer excess
  additions. Above 40,000 UTF-8 bytes per Groups rumor, use another
  authenticated private transport. Never truncate rosters or bypass limits.

#### Revocation and recovery

Require verified removal by the pinned profile or imported group, valid
self-revocation or signed folder-admin removal. Removal beats concurrent
addition. Missing events and timeouts prove no loss.

- **Disputes.** If a laptop removes its enrolling phone, exclude the phone.
  Hold the laptop unless independently confirmed in policy and eligible.
  Mutual removals hold both. Show objections from admins confirmed in
  policy before the dispute. Majorities cannot release keys.
- **Readmission.** A folder admin verifies eligibility and signs each
  return, explicitly acknowledging blocks. For doubtful approvals,
  verify the exact active enrollment with Alice and sign a direct
  confirmation. Contested enrollments need fresh adds and acceptances
  after recovery. Replace possibly copied keys.
- **Delivery.** Stop delivery to held and revoked devices, including
  the owner's. Exclude them in one signed update. Rotate epoch and root
  key once per batch. Republish the latest merged root wrapped for every
  new head, including additions. Never give newcomers old epoch keys.
  Block old epoch writes if publication fails. Profiles keep roles without
  devices. Eligible devices can restore access while grants remain,
  subject to holds.
- **Start over** if the permanent owner must leave or no trusted admin
  can resolve a hold or fork. Review members and get resource owner
  approval. Start a new group with a signed policy, fresh keys and fresh
  invitations. Members verify the new pin independently. An old admin's
  invitation alone is insufficient. Replace lost or compromised root authors.

Accept policy snapshot and matching group head together. Bind both in
each signed update's protected metadata. Check admission and writer or
admin rights before publishing and on receipt. Pause writes on gaps or
conflicts. Quarantine old epoch writes on revocation. Reauthorize and
re-encrypt queued edits before sending.

#### When a profile changes its roster root

Social recovery preserves UUID and founding ID. Requests, friends'
reports and personal decisions cannot change folder access.

1. Once an unaffected folder admin verifies recovery with Alice, stop
   automatic admissions from the old roster. Sign a policy holding its
   devices across all grants. Preserve revocations and writer cutoffs.
   Rotate exposed keys. Keep the old head pinned until re-invitation.
2. While all enrollments are held or revoked, Alice gets no automatic
   admissions. Holds beat concurrent admissions at merge. Only an
   unaffected folder admin can restore access through a separate invitation
   and signed direct confirmation under the new root. Never transfer
   approvals. Without such an admin, [start a new group](#revocation-and-recovery).

### Folder policy format

Sign the full policy as a private kind `7368` event with empty content.
Encrypt the whole event for authorized devices. Verify IDs, signatures and parents
to the first pin. Use this order, repeating rows after `limit` as needed.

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
block lexically by fields in order. Reject unknown tags, wrong counts,
duplicates, conflicts and references to absent rows. Await missing external proofs.

- **Parents.** A confirmed owner device administering the group signs the
  parentless first policy. Link subsequent policies to all reviewed heads.
  Keep root, group genesis and owner profile fixed. The group head must
  equal or descend from every parent's group head.
- **Profiles.** One row per founding ID. Exactly one `owner`. Other roles
  are `admin`, `writer`, `reader` or `none` (requires `via` per admitted
  device). Writing requires `writer` or higher plus `write`. Only confirmed
  `owner` or `admin` devices can administer the group. Only group admins
  can sign policy changes.
- **Roster roots.** Trace every verified `prev` path from `applied-head`
  to a single founding event or accepted recovery request. Exclude
  `previous_root` from ancestry. Reject mixed roots. Compare with every
  parent. For [root changes](#when-a-profile-changes-its-roster-root),
  require every old enrollment held or revoked, cutoffs intact and the
  first new enrollment `confirmed` by an unaffected folder admin.
- **Devices.** One row per enrollment. Only `confirmed` and `auto` rows
  under approved roots count. Their distinct keys must exactly match
  group members. One key can have held old and confirmed new enrollments.
  Only direct folder-admin checks confer `confirmed`. Include a check ID
  only for `auto` rows relying on it. Verify the checker's `confirmed`
  row in the same profile.
- **Sources and cutoffs.** Pin each imported revision once. Each `via`
  binds an imported member key to a verified add for reading only. One
  cutoff per removed writer, empty if no update was accepted. Retain
  revocations and cutoffs through merges.

## Interoperability vector

In the [four signed policies](../test-vectors/drive-policy-v1.json),
the left branch removes Alice's phone and holds her laptop. The right
admits the laptop. In either order pause until merge. The merge excludes
the phone and cites the confirmed tablet's check to keep the laptop.
Without proof, withhold keys. Merged policy ID
`a446b140928ccc332a93a010e11207dced9c29496bf1e3c72056044973089c63`.

In the subsequent [recovery](../test-vectors/drive-recovery-v1.json),
the owner holds Alice's devices. A separate invitation confirms the same
tablet key as reader under its new enrollment only. The old one stays
held. Invitation policy ID
`26f360023c4da149dad8e2a6e3d1e249063c5cb6210e82917f35f31c0a91951d`.

Verify Nostr IDs and BIP-340 signatures. Fill each 32-byte test secret
with one repeated hex byte. Use 01 owner, 02 tablet, 03 phone, 04 laptop,
05 new roster admin, 0e hold epoch and 0f invitation epoch. Use 32 zero
bytes of auxiliary randomness for test signatures only.

[`private-group-directory`](../test-vectors/spec-vectors.json) encrypts
the canonical empty directory at the merged [Groups fixture](https://github.com/mmalmi/nostr-social-graph/blob/7873532d2fbb6c2f9c8a772cf8807eff5006ddb2/fixtures/groups.json)
head. The first 12 bytes of `stored` and `group_key` are their respective
nonces. All keys and nonces are test inputs only.

```text
d: team/été
encoded_key: 02202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f
stored: 00112233445566778899aabbd6fda185ad52c37c32010b77478219efb047f5548a4ccf
root_hash: 3cfa933d2f5a89c805080e56a7e269a0e5ae6a533bd90bbc93c07288f8850324
resource: htree:30064:v1:1b84c5567b126440995d3ed5aaba0565d71e1834604819ff9c17f5e9d5dd078f:7465616d2fc3a974c3a9:3cfa933d2f5a89c805080e56a7e269a0e5ae6a533bd90bbc93c07288f8850324
group_key: c0c1c2c3c4c5c6c7c8c9cacb00435499a39addde76207aa2c4d0ed6d0cb901413c49396abee3ce3bae3b63446f3bcb31e0e4a93da6f531b0834868321a
```
