# Multi-writer merge

`draft` `optional`

This document defines a deterministic, order-independent causal merge for
combining [directory manifest](directory-manifests.md) snapshots published by
multiple authorized writers without operation-log replay.

Each writer publishes its own directory root. Readers merge the current
snapshots of all authorized writers into one logical view by taking the maximal
causal frontier at each path.

## Reserved metadata layout

Merge metadata lives under a reserved top-level `.hashtree` directory:

- `.hashtree/root.json`: per-writer causal ancestry metadata for this snapshot.
- `.hashtree/tombstones/<path>`: explicit deletion marker for logical path `<path>`.
- `.hashtree/conflicts/`: reserved prefix for optional durable conflict records.

Entries under `.hashtree/` MUST NOT be merged as ordinary user paths. Logical
paths use `/` separators without leading or trailing slashes and follow the
[entry name rules](directory-manifests.md#entry-names).

### Root metadata (`.hashtree/root.json`)

`.hashtree/root.json` is UTF-8 JSON describing one writer's snapshot root:

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `schema` | int | yes | MUST be `1`. |
| `writer_id` | string | yes | Authorized writer identifier (applications MAY map a profile alias such as `app_key_pubkey`). |
| `seq` | uint64 | yes | Monotonic per-writer publication sequence (`0` means legacy / non-causal). |
| `published_at` | int64 | yes | Unix-seconds publication timestamp used only as fallback ordering when concurrent or non-causal (applications MAY map `created_at`). |
| `parents` | array | no | Direct parent references `{ writer_id, seq, root_cid }`. |
| `observed` | map | no | Highest root `{ seq, root_cid }` observed per `writer_id` before publishing. |
| `local_only` | bool | no | Default `false`. Bookkeeping snapshot that only fills paths absent from normal roots. |

Readers MUST ignore unknown fields so application profiles (such as Drive or
game saves) can attach domain metadata like `drive_id` or `dck_generation`.

A root is **causal** when `seq > 0`, `parents` is non-empty, or `observed` is
non-empty.

### Tombstones

A deletion of logical path `<path>` is stored at `.hashtree/tombstones/<path>`.
The blob carries `tombstoned_at` (signed Unix-seconds integer, encoded as plain
UTF-8 decimal digits or JSON containing `tombstoned_at`). If the blob is empty
or omits a timestamp, readers fall back to the snapshot's `published_at`.

### Content identity (`whole_file_hash`)

Two entries represent identical content when their plaintext `size` and
**identity hash** match. An entry's identity hash is the 32-byte lowercase hex
`whole_file_hash` in link metadata `m` when present (SHA-256 of the unencrypted
file bytes), or otherwise the link's 32-byte stored hash `h`. This allows
identical content encrypted under different keys (`rnd-v1` or distinct chunk
parameters) to converge without conflict.

## Causal ordering

### Root CID identity

Root references in `parents` and `observed` MAY omit decryption keys so
ancestry metadata never discloses read capabilities. `cid_identity_matches(a, b)`
is true if `a == b`, or if both strings parse as either `<64-hex-hash>` or
`<64-hex-hash>:<64-hex-key>` and their 64-hex hashes match case-insensitively.

### Coverage

A reference `(seq, cid)` **covers** candidate `(cand_seq, cand_cid)` when:

- If `seq == 0`, `cand_seq == 0`, or `seq == cand_seq`: `cid_identity_matches(cid, cand_cid)`.
- Otherwise: `seq > cand_seq`.

Thus an earlier observation of a root hash never covers a later publication
that reused the same tree while advancing causal metadata.

### Root relation

`root_observes(newer, cand)` is true when any of the following hold:

1. `cid_identity_matches(newer.root_cid, cand.root_cid)`.
2. `newer.writer_id == cand.writer_id` and `newer.seq > 0`, `cand.seq > 0`, and `newer.seq > cand.seq`.
3. Some `parent` in `newer.parents` has `parent.writer_id == cand.writer_id` and covers `(cand.seq, cand.root_cid)`.
4. `newer.observed[cand.writer_id]` exists and covers `(cand.seq, cand.root_cid)`.

`causal_relation(left, right)` returns:

1. If `left.writer_id == right.writer_id` and `left.seq > 0`, `right.seq > 0`, and `left.seq != right.seq`: `left_descends` when `left.seq > right.seq`, else `right_descends`.
2. Else if `cid_identity_matches(left.root_cid, right.root_cid)`: `same`.
3. Else let `ld = root_observes(left, right)` and `rd = root_observes(right, left)`:
   - `(true, false)` → `left_descends`
   - `(false, true)` → `right_descends`
   - otherwise → `concurrent`

## Merge algorithm

Given an authorized writer set and any sequence of writer snapshots:

1. **Authorization:** Ignore every snapshot whose `writer_id` is not in the
   authorized writer set.
2. **Partition:** Split snapshots into normal (`!local_only`) and fallback
   (`local_only`).
3. **Maximal frontier:** For each path, keep every write candidate `a` that is
   not dominated by another write candidate `b` on that path (no `b` satisfies
   `causal_relation(b, a) == left_descends`). Compute the maximal tombstone
   frontier per path by the same rule.
4. **Deterministic tie-break:** Choose the winning write from the write
   frontier by maximum tuple `(published_at, writer_id, seq, root_cid,
   identity_hash)` using numeric order for integers and ascending UTF-8
   bytewise order for strings. Choose the winning tombstone by maximum tuple
   `(tombstoned_at, writer_id, seq, root_cid)`.
5. **Local-only fallback:** Apply `local_only` writes and tombstones only to
   paths that have neither a normal winning write nor a normal winning
   tombstone.
6. **Write-write conflicts:** Record a `write_write` conflict on a path if and
   only if its normal write frontier contains at least two causal candidates
   whose `(size, identity_hash)` differ. Sort conflict sides canonically by
   `(writer_id, seq, root_cid, identity_hash)`. Identical concurrent writes
   converge with no conflict.
7. **Tombstone suppression and write-delete conflicts:** For each path with
   both a winning write `W` and winning tombstone `T`:
   - If `T.writer_id == W.writer_id` and `cid_identity_matches(T.root_cid, W.root_cid)`
     (a same-root path-kind barrier), `W` is NOT suppressed.
   - Otherwise let `rel = causal_relation(T, W)`:
     - `same` or `left_descends`: `T` suppresses `W` (no conflict).
     - `right_descends`: `W` survives (no conflict).
     - `concurrent`: if both `W` and `T` are causal and non-`local_only` (and
       `T` is not from a root already listed in a `write_write` conflict for
       this path), record a `write_delete` conflict. Suppress `W` if and only
       if `T.tombstoned_at >= W.published_at`.
   - Implementations SHOULD retain suppressed writes alongside tombstone
     provenance so applications can expose recovery copies.

Because every step reduces unordered sets via a strict partial order and a
total tie-break, the output is commutative, associative, and idempotent across
snapshot arrival orders.

## Test vectors

[Multi-writer merge vectors](../test-vectors/multi-writer-merge-v1.json) test
authorization filtering, clock-skew-resistant causal precedence,
`whole_file_hash` convergence, `write_write` and `write_delete` conflicts,
same-root path-kind barriers, `local_only` fallbacks, CID identity matching,
and permutation invariance.
