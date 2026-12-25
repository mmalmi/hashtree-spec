import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, createHash, hkdfSync } from 'node:crypto';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInflateRaw } from 'node:zlib';
import { encodeManifest } from './manifest.mjs';
import { cidIdentityMatches, mergeCausalSnapshots, rootReferenceCovers } from './merge.mjs';
import { collectFileChunks, decodeManifest, resolvePath } from './reader.mjs';
import { encodeBech32 } from './bech32.mjs';
import { encodeBencode } from './bencode.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const read = path => readFileSync(resolve(root, path), 'utf8');
const sha256 = bytes => createHash('sha256').update(bytes).digest();
const vectors = JSON.parse(read('test-vectors/spec-vectors.json'));
const seen = new Set();

const rows = (event, name) => event.tags.filter(t => t[0] === name);

// Pin reviewed signed bytes and recompute Nostr IDs without adding a
// signature library to this standalone vector runner.
function folderVector(vector) {
  const raw = read(vector.events);
  assert.equal(sha256(raw).toString('hex'), vector.sha256);
  const data = JSON.parse(raw);
  for (const event of Object.values(data).flatMap(section => Object.values(section))) {
    const { pubkey, created_at, kind, tags, content, id, sig } = event;
    assert.equal(kind, 7368);
    assert.equal(content, '');
    const bytes = JSON.stringify([0, pubkey, created_at, kind, tags, content]);
    assert.equal(sha256(bytes).toString('hex'), id);
    assert.match(sig, /^[0-9a-f]{128}$/);
  }
  return data;
}

for (const vector of vectors) {
  assert(!seen.has(vector.name), `Duplicate vector: ${vector.name}`);
  seen.add(vector.name);
  const document = read(vector.document);
  if (vector.kind === 'manifest') {
    const encoded = encodeManifest(vector.node);
    assert.equal(encoded.toString('hex'), vector.msgpack, vector.name);
    assert.equal(sha256(encoded).toString('hex'), vector.hash, vector.name);
    const decoded = decodeManifest(encoded, { allowEncrypted: true });
    assert.equal(encodeManifest(decoded).toString('hex'), vector.msgpack, `${vector.name} decode roundtrip`);
    if (vector.node.l.some(link => Object.hasOwn(link, 'k'))) {
      assert.throws(() => decodeManifest(encoded, { allowEncrypted: false }), /Encrypted links/);
    } else {
      assert.deepEqual(decodeManifest(encoded, { allowEncrypted: false }), decoded);
    }
    assert(document.includes(`manifest_msgpack: ${vector.msgpack}`));
    assert(document.includes(`manifest_hash: ${vector.hash}`));
  } else if (vector.kind === 'chk') {
    const plaintext = Buffer.from(vector.plaintext, 'hex');
    const key = sha256(plaintext);
    assert.equal(key.toString('hex'), vector.chk_key);
    if (vector.encoded_key) {
      assert.equal(vector.encoded_key, '01' + vector.chk_key);
      assert(document.includes(`versioned_chk_key: ${vector.encoded_key}`));
    }
    const aes = hkdfSync('sha256', key, 'hashtree-chk', 'encryption-key', 32);
    const cipher = createCipheriv('aes-256-gcm', aes, Buffer.alloc(12));
    const ciphertext = Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
    assert.equal(ciphertext.toString('hex'), vector.ciphertext);
    assert.equal(sha256(ciphertext).toString('hex'), vector.blob_hash);
    const decrypt = bytes => {
      const decipher = createDecipheriv('aes-256-gcm', aes, Buffer.alloc(12));
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(0, -16)), decipher.final()]);
    };
    assert.deepEqual(decrypt(ciphertext), plaintext);
    const corrupted = Buffer.from(ciphertext);
    corrupted[0] ^= 1;
    assert.throws(() => decrypt(corrupted));
    for (const field of ['chk_key', 'ciphertext', 'blob_hash']) {
      assert(document.includes(`${field}: ${vector[field]}`));
    }
  } else if (vector.kind === 'rnd') {
    const key = Buffer.from(vector.raw_key, 'hex');
    const nonce = Buffer.from(vector.nonce, 'hex');
    const plain = Buffer.from(vector.plaintext, 'hex');
    assert.equal(vector.encoded_key, '02' + vector.raw_key);
    assert.equal(nonce.length, 12);
    const cipher = createCipheriv('aes-256-gcm', key, nonce);
    const stored = Buffer.concat([nonce, cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
    assert.equal(stored.toString('hex'), vector.ciphertext);
    assert.equal(sha256(stored).toString('hex'), vector.blob_hash);
    const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
    decipher.setAuthTag(stored.subarray(-16));
    assert.deepEqual(Buffer.concat([decipher.update(stored.subarray(12, -16)), decipher.final()]), plain);
    for (const value of [vector.ciphertext, vector.blob_hash, vector.encoded_key]) assert(document.includes(value));
  } else if (vector.kind === 'chk-deflate' || vector.kind === 'rnd-deflate') {
    const plain = Buffer.from(vector.plaintext, 'hex');
    const deflated = Buffer.from(vector.deflated, 'hex');
    const inflateBounded = (bytes, maxLen, expectedLen) => new Promise((resolveOut, rejectOut) => {
      const inflator = createInflateRaw();
      const chunks = [];
      let total = 0;
      let done = false;
      const fail = err => {
        if (done) return;
        done = true;
        inflator.destroy();
        rejectOut(err);
      };
      inflator.on('data', chunk => {
        total += chunk.length;
        if (total > maxLen) return fail(new Error('Inflated output exceeds cap'));
        chunks.push(chunk);
      });
      inflator.on('error', fail);
      inflator.on('end', () => {
        if (done) return;
        if (inflator.bytesWritten !== bytes.length) return fail(new Error('Trailing bytes after deflate stream'));
        if (expectedLen !== undefined && total !== expectedLen) return fail(new Error('Inflated length mismatch'));
        done = true;
        resolveOut(Buffer.concat(chunks, total));
      });
      inflator.end(bytes);
    });
    assert.deepEqual(await inflateBounded(deflated, 8 * 1024 * 1024, plain.length), plain, vector.name);
    await assert.rejects(() => inflateBounded(deflated, plain.length - 1), /exceeds cap/);
    await assert.rejects(() => inflateBounded(Buffer.concat([deflated, Buffer.from([0])]), 8 * 1024 * 1024), /Trailing bytes|unexpected|invalid/i);
    if (vector.kind === 'chk-deflate') {
      const key = sha256(deflated);
      assert.equal(key.toString('hex'), vector.chk_key);
      assert.equal(vector.encoded_key, '03' + vector.chk_key);
      const aes = hkdfSync('sha256', key, 'hashtree-chk', 'encryption-key', 32);
      const cipher = createCipheriv('aes-256-gcm', aes, Buffer.alloc(12));
      const stored = Buffer.concat([cipher.update(deflated), cipher.final(), cipher.getAuthTag()]);
      assert.equal(stored.toString('hex'), vector.ciphertext);
      assert.equal(sha256(stored).toString('hex'), vector.blob_hash);
      const decipher = createDecipheriv('aes-256-gcm', aes, Buffer.alloc(12));
      decipher.setAuthTag(stored.subarray(-16));
      const dec = Buffer.concat([decipher.update(stored.subarray(0, -16)), decipher.final()]);
      assert.deepEqual(await inflateBounded(dec, plain.length, plain.length), plain);
      for (const value of [vector.deflated, vector.chk_key, vector.encoded_key, vector.ciphertext, vector.blob_hash]) {
        assert(document.includes(value), `${vector.name} missing ${value}`);
      }
    } else {
      const key = Buffer.from(vector.raw_key, 'hex');
      const nonce = Buffer.from(vector.nonce, 'hex');
      assert.equal(vector.encoded_key, '04' + vector.raw_key);
      assert.equal(nonce.length, 12);
      const cipher = createCipheriv('aes-256-gcm', key, nonce);
      const stored = Buffer.concat([nonce, cipher.update(deflated), cipher.final(), cipher.getAuthTag()]);
      assert.equal(stored.toString('hex'), vector.ciphertext);
      assert.equal(sha256(stored).toString('hex'), vector.blob_hash);
      const decipher = createDecipheriv('aes-256-gcm', key, stored.subarray(0, 12));
      decipher.setAuthTag(stored.subarray(-16));
      const dec = Buffer.concat([decipher.update(stored.subarray(12, -16)), decipher.final()]);
      assert.deepEqual(await inflateBounded(dec, plain.length, plain.length), plain);
      for (const value of [vector.deflated, vector.raw_key, vector.encoded_key, vector.ciphertext, vector.blob_hash]) {
        assert(document.includes(value), `${vector.name} missing ${value}`);
      }
    }
  } else if (vector.kind === 'mask') {
    const key = Buffer.from(vector.encoded_key, 'hex');
    const secret = Buffer.from(vector.secret, 'hex');
    assert.equal(key.length, secret.length);
    assert.equal(key.map((x, i) => x ^ secret[i]).toString('hex'), vector.masked);
    assert.equal(sha256(secret).subarray(0, 8).toString('hex'), vector.key_id);
    for (const value of [vector.masked, vector.key_id, vector.secret]) assert(document.includes(value));
  } else if (vector.kind === 'group-key') {
    const { publisher, d, genesis, head, root_hash, resource, group_key, encoded_key } = vector;
    for (const id of [publisher, genesis, head, root_hash, vector.epoch_key]) assert.match(id, /^[0-9a-f]{64}$/);
    assert.match(group_key, /^[0-9a-f]{122}$/);
    assert.match(encoded_key, /^02[0-9a-f]{64}$/);
    const epoch = Buffer.from(vector.epoch_key, 'hex');
    assert.equal(sha256(epoch).toString('hex'), vector.epoch_digest);
    const context = (author, name, hash) => `htree:30064:v1:${author}:${Buffer.from(name).toString('hex')}:${hash}`;
    assert.equal(resource, context(publisher, d, root_hash));
    const aad = (group, revision, target) => Buffer.from(JSON.stringify(['nostr-groups/v1', group, revision, target]));
    const open = (key, bytes, associatedData) => {
      const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      if (associatedData) decipher.setAAD(associatedData);
      decipher.setAuthTag(bytes.subarray(-16));
      return Buffer.concat([decipher.update(bytes.subarray(12, -16)), decipher.final()]);
    };
    const wrap = Buffer.from(group_key, 'hex');
    const binding = aad(genesis, head, resource);
    const key = open(epoch, wrap, binding);
    assert.equal(key.toString('hex'), encoded_key);
    const stored = Buffer.from(vector.stored, 'hex');
    assert.equal(sha256(stored).toString('hex'), root_hash);
    const manifest = open(key.subarray(1), stored);
    assert.equal(manifest.toString('hex'), vector.manifest);
    assert.deepEqual(manifest, encodeManifest({ l: [], t: 2 }));
    for (const other of [
      aad(head, head, resource),
      aad(genesis, genesis, resource),
      aad(genesis, head, context(genesis, d, root_hash)),
      aad(genesis, head, context(publisher, d.normalize('NFD'), root_hash)),
      aad(genesis, head, context(publisher, d, genesis)),
    ]) assert.throws(() => open(epoch, wrap, other));
    const tampered = Buffer.from(wrap);
    tampered[12] ^= 1;
    assert.throws(() => open(epoch, tampered, binding));
    for (const field of ['d', 'encoded_key', 'stored', 'root_hash', 'resource', 'group_key']) {
      assert(document.includes(`${field}: ${vector[field]}`), vector.name);
    }
  } else if (vector.kind === 'folder-policy') {
    const { proofs, policy } = folderVector(vector);
    const group = vectors.find(v => v.name === 'private-group-directory');
    const { genesis, left, right, merge } = policy;
    const { phone, tablet, tabletAccept, laptop, check, remove } = proofs;
    const parents = event => rows(event, 'e').map(t => t[1]);
    assert.deepEqual(parents(genesis), []);
    for (const branch of [left, right]) assert.deepEqual(parents(branch), [genesis.id]);
    assert.deepEqual(parents(merge), [left.id, right.id].sort());
    for (const event of Object.values(policy)) {
      assert.deepEqual(rows(event, 'i'), [['i', group.genesis, 'subject']]);
      assert.deepEqual(rows(event, 'root'), [['root', group.publisher, group.d]]);
      assert.deepEqual(rows(event, 'type'), [['type', 'drive_folder_policy_v1']]);
    }
    assert.deepEqual(rows(merge, 'group_head'), [['group_head', group.head]]);
    assert.deepEqual(rows(remove, 'target_pubkey'), [['target_pubkey', phone.pubkey]]);
    const device = (event, add) => rows(event, 'device').find(t => t[2] === add.id);
    assert.equal(device(left, laptop)[4], 'held');
    assert.equal(device(right, laptop)[4], 'auto');
    // Test the decisions separately from byte integrity. These are the
    // common admins and merged members in the pinned Groups example.
    const admins = [group.publisher, tabletAccept.pubkey];
    const members = [...admins, proofs.laptopAccept.pubkey].sort();
    function checkMerge(event, claim) {
      assert(admins.includes(event.pubkey), 'non-admin signer');
      assert.equal(device(event, phone)[4], 'revoked', 'revived enrollment');
      assert.equal(device(event, tablet)[4], 'confirmed', 'checker unavailable');
      const admitted = rows(event, 'device').filter(t => ['confirmed', 'auto'].includes(t[4]));
      assert.deepEqual(admitted.map(t => t[3]).sort(), members, 'roster mismatch');
      assert.deepEqual(device(event, laptop).slice(4), ['auto', claim.id], 'missing check');
      assert.equal(claim.pubkey, tabletAccept.pubkey, 'wrong checker');
      assert.deepEqual(rows(claim, 'issuer'), [
        ['issuer', rows(phone, 'i')[0][1], phone.id, tablet.id, tabletAccept.id],
      ], 'wrong checker enrollment');
      assert.deepEqual(rows(claim, 'attribute'), [['attribute', 'device', laptop.id]], 'wrong target');
    }
    checkMerge(merge, check);
    function reject(change, reason) {
      const [event, claim] = structuredClone([merge, check]);
      change(event, claim);
      assert.throws(() => checkMerge(event, claim), reason);
    }
    reject(e => { device(e, laptop)[5] = ''; }, /missing check/);
    for (const key of [phone.pubkey, proofs.laptopAccept.pubkey]) {
      reject((_, c) => { c.pubkey = key; }, /wrong checker/);
    }
    reject((_, c) => { rows(c, 'issuer')[0][3] = phone.id; }, /wrong checker enrollment/);
    reject((_, c) => { rows(c, 'attribute')[0][2] = phone.id; }, /wrong target/);
    reject(e => { e.pubkey = proofs.laptopAccept.pubkey; }, /non-admin signer/);
    reject(e => { device(e, laptop)[4] = 'held'; }, /roster mismatch/);
    reject(e => { device(e, phone)[4] = 'confirmed'; }, /revived enrollment/);
    reject(e => { device(e, tablet)[4] = 'revoked'; }, /checker unavailable/);
    assert.equal(merge.id, vector.merged_policy);
    assert(document.includes(merge.id));
  } else if (vector.kind === 'folder-recovery') {
    const { proofs: old, policy: { merge } } = folderVector(vectors.find(v => v.kind === 'folder-policy'));
    const { proofs, policy: { hold, invite }, group } = folderVector(vector);
    const { request, requestAccept, returningTablet: tablet, returningTabletAccept: accept } = proofs;
    const founder = old.phone.id;
    const uuid = rows(old.phone, 'i')[0][1];
    const owner = old.owner.pubkey;
    assert.deepEqual(rows(request, 'type'), [['type', 'identity_recovery']]);
    assert.deepEqual(rows(request, 'previous_root'), [['previous_root', founder]]);
    assert.deepEqual(rows(request, 'subject_genesis'), [['subject_genesis', founder]]);
    for (const [add, ack] of [[request, requestAccept], [tablet, accept]]) {
      assert.deepEqual(rows(add, 'i'), [['i', uuid, 'subject']]);
      assert.deepEqual(rows(ack, 'i'), rows(add, 'i'));
      assert.deepEqual(rows(ack, 'roster_op_id'), [['roster_op_id', add.id]]);
      assert.deepEqual(rows(ack, 'purpose'), [['purpose', 'app']]);
      assert.equal(add.pubkey, request.pubkey);
    }
    assert.equal(requestAccept.pubkey, request.pubkey);
    assert.equal(accept.pubkey, old.tabletAccept.pubkey);
    assert.deepEqual(rows(tablet, 'key_pubkey'), [['key_pubkey', accept.pubkey]]);

    // Check ancestry separately from signatures so we can exercise a mixed fork.
    function rosterRoot(head, addition = tablet) {
      const history = new Map([old.phone, old.tablet, old.laptop, old.remove, request, addition]
        .map(op => [op.id, op]));
      const roots = new Set();
      const pending = new Set([head]);
      for (const id of pending) {
        const op = history.get(id);
        assert(op, 'missing roster history');
        const parents = rows(op, 'e').filter(t => t[3] === 'prev');
        if (!parents.length) roots.add(id);
        for (const parent of parents) pending.add(parent[1]);
      }
      assert.equal(roots.size, 1, 'ambiguous roster root');
      return [...roots][0];
    }
    const mixed = structuredClone(tablet);
    mixed.tags.push(['e', old.remove.id, '', 'prev']);
    assert.throws(() => rosterRoot(tablet.id, mixed), /ambiguous roster root/);
    const profile = event => rows(event, 'profile').find(t => t[2] === founder);
    assert.equal(rosterRoot(profile(merge)[3]), founder);
    assert.deepEqual(profile(hold), profile(merge));
    assert.deepEqual(profile(invite), ['profile', uuid, founder, tablet.id, 'reader']);
    assert.equal(rosterRoot(profile(invite)[3]), request.id);

    function checkTransition(event, parent, roster, returning) {
      assert.equal(event.pubkey, owner, 'affected signer');
      for (const tag of ['type', 'i', 'root']) assert.deepEqual(rows(event, tag), rows(merge, tag));
      assert.equal(roster.pubkey, owner);
      assert.deepEqual(rows(event, 'e'), [['e', parent.id, '', 'prev']]);
      assert.deepEqual(rows(roster, 'e'), [['e', rows(parent, 'group_head')[0][1], '', 'replace']]);
      assert.deepEqual(rows(event, 'group_head'), [['group_head', roster.id]]);
      const devices = rows(event, 'device').filter(t => t[1] === founder);
      for (const add of [old.phone, old.tablet, old.laptop]) {
        const state = add === old.phone ? 'revoked' : 'held';
        assert.equal(devices.find(t => t[2] === add.id)?.[4], state, 'old enrollment reopened');
      }
      assert.deepEqual(rows(event, 'cutoff').map(t => t[1]), [old.tablet.id, founder].sort(), 'lost cutoff');
      const active = devices.filter(t => ['auto', 'confirmed'].includes(t[4]));
      assert.deepEqual(active, returning ? [['device', founder, tablet.id, accept.pubkey, 'confirmed', '']] : [],
        'missing explicit confirmation');
      assert.deepEqual(rows(roster, 'member').map(t => t[1]), [owner, ...active.map(t => t[3])].sort());
      assert.deepEqual(rows(roster, 'admin'), [['admin', owner]]);
    }
    checkTransition(hold, merge, group.hold, false);
    checkTransition(invite, hold, group.invite, true);
    assert.notDeepEqual(rows(group.hold, 'epoch'), rows(group.invite, 'epoch'));
    for (const [id, state, reason] of [[old.tablet.id, 'confirmed', /old enrollment reopened/],
      [tablet.id, 'auto', /missing explicit confirmation/]]) {
      const changed = structuredClone(invite);
      rows(changed, 'device').find(t => t[2] === id)[4] = state;
      assert.throws(() => checkTransition(changed, hold, group.invite, true), reason);
    }
    const noCutoff = { ...invite, tags: invite.tags.filter(t => t[0] !== 'cutoff') };
    assert.throws(() => checkTransition(noCutoff, hold, group.invite, true), /lost cutoff/);
    const selfInvite = { ...invite, pubkey: accept.pubkey };
    assert.throws(() => checkTransition(selfInvite, hold, group.invite, true), /affected signer/);
    assert.equal(invite.id, vector.invitation_policy);
    assert(document.includes(invite.id));
  } else if (vector.kind === 'nhash') {
    assert.match(vector.root_hash, /^[0-9a-f]{64}$/);
    const keyTlv = vector.encoded_key ? '0521' + vector.encoded_key : '';
    assert.equal(vector.payload, '0020' + vector.root_hash + keyTlv);
    assert.equal(encodeBech32('nhash', Buffer.from(vector.payload, 'hex')), vector.nhash);
    for (const field of ['root_hash', 'payload', 'nhash']) {
      assert(document.includes(`${field}: ${vector[field]}`));
    }
  } else if (vector.kind === 'paid-message') {
    const header = encodeBencode(vector.fields);
    assert(header.length <= 65536, vector.name);
    const payload = Buffer.from(vector.payload, 'hex');
    assert.equal(Buffer.concat([header, payload]).toString('hex'), vector.wire, vector.name);
    if (vector.fields.t.text === 'data') assert.equal(vector.fields.n, payload.length, vector.name);
    else assert.equal(payload.length, 0, vector.name);
    const digest = { undefined: 32, sha1: 20 }[vector.fields.y?.text];
    if (vector.fields.h) assert.equal(Buffer.from(vector.fields.h.hex, 'hex').length, digest, vector.name);
    assert(document.includes(`wire: ${vector.wire}`), vector.name);
  } else if (vector.kind === 'paid-price') {
    const [msat, perBytes, minimum, bytes] = ['msat', 'per_bytes', 'min_msat', 'bytes'].map(key => BigInt(vector[key]));
    const per = perBytes === 0n ? 1n : perBytes;
    const due = (bytes * msat + per - 1n) / per;
    assert.equal(String(due > minimum ? due : minimum), vector.price_msat, vector.name);
    assert(document.includes(`| \`${vector.bytes}\` | \`price_msat: ${vector.price_msat}\` |`), vector.name);
  } else if (vector.kind === 'multi-writer-merge') {
    const raw = read(vector.cases);
    assert.equal(sha256(raw).toString('hex'), vector.sha256, vector.name);
    const suite = JSON.parse(raw);
    assert.equal(suite.version, 1, vector.name);
    for (const c of suite.cid_identity_cases) {
      assert.equal(cidIdentityMatches(c.left, c.right), c.expected, c.name);
      assert.equal(cidIdentityMatches(c.right, c.left), c.expected, `${c.name} symmetry`);
    }
    for (const c of suite.coverage_cases) {
      assert.equal(rootReferenceCovers(c.seq, c.cid, c.cand_seq, c.cand_cid), c.expected, c.name);
    }
    for (const c of suite.merge_cases) {
      const checkOrder = (snaps, label) => {
        const res = mergeCausalSnapshots(c.authorized_writers, snaps);
        assert.deepEqual(res.entries, c.expected.entries, `${c.name} (${label}) entries`);
        assert.deepEqual(res.suppressed_paths, c.expected.suppressed_paths, `${c.name} (${label}) suppressed`);
        assert.deepEqual(res.tombstones, c.expected.tombstones, `${c.name} (${label}) tombstones`);
        assert.deepEqual(res.conflicts, c.expected.conflicts, `${c.name} (${label}) conflicts`);
        if (c.expected.conflict_kinds) {
          for (const [path, kind] of Object.entries(c.expected.conflict_kinds)) {
            const detail = res.conflict_details.find(d => d.path === path);
            assert.equal(detail?.kind, kind, `${c.name} (${label}) conflict kind ${path}`);
          }
        }
      };
      checkOrder(c.snapshots, 'forward');
      checkOrder([...c.snapshots].reverse(), 'reverse');
      checkOrder([...c.snapshots, ...c.snapshots], 'idempotent');
    }
  } else {
    throw new Error(`Unknown vector kind: ${vector.kind}`);
  }
  console.log(`PASS ${vector.name}`);
}

assert.equal(vectors.length, 34, 'Update the expected count when adding reviewed vectors');
const docs = ['README.md', 'CONTRIBUTING.md', ...readdirSync(resolve(root, 'specs')).map(name => `specs/${name}`)];
let links = 0;
for (const path of docs) {
  const body = read(path);
  for (const match of body.matchAll(/\[[^\]\n]+\]\(([^)\s]+)\)/g)) {
    const target = match[1];
    if (/^[a-z][a-z\d+.-]*:/i.test(target) || target.startsWith('#')) continue;
    const destination = resolve(root, dirname(path), target.split('#')[0]);
    assert(destination.startsWith(root), `Link escapes repository: ${path}: ${target}`);
    assert(existsSync(destination), `Missing link: ${path}: ${target}`);
    links++;
  }
  assert(!body.includes('/Users/'), `Private path in ${path}`);
  assert(!body.includes('htree://self/'), `Machine-local identity in ${path}`);
}

const sources = JSON.parse(read('sources.json'));
assert.equal(sources.proposals.length, 4);
for (const source of [
  ...sources.proposals,
  sources.license,
  sources.implementation,
  sources.encryption_suites,
  sources.paid_retrieval,
  sources.groups,
]) {
  assert.match(source.revision, /^[0-9a-f]{40}$/);
  if (source.sha256) assert.match(source.sha256, /^[0-9a-f]{64}$/);
  if (source.destination) assert(existsSync(resolve(root, source.destination)));
}
console.log(`PASS ${docs.length} documents, ${links} local links, pinned source provenance`);
console.log(`${vectors.length} vectors passed; 0 failures`);

// Exercise the standalone read-only reference decoder/resolver against fanout and chunked trees.
{
  const blobs = new Map();
  const put = (bytes) => {
    const hash = sha256(bytes).toString('hex');
    blobs.set(hash, bytes);
    return hash;
  };
  const fetchBlob = async (hash) => blobs.get(hash) ?? null;

  const chunkA = Buffer.from('hello ');
  const chunkB = Buffer.from('world');
  const hashA = put(chunkA);
  const hashB = put(chunkB);
  const fileHash = put(encodeManifest({
    t: 1,
    l: [
      { h: hashA, s: chunkA.length, t: 0 },
      { h: hashB, s: chunkB.length, t: 0 },
    ],
  }));
  const child0Hash = put(encodeManifest({
    t: 2,
    l: [{ h: fileHash, n: 'a.txt', s: chunkA.length + chunkB.length, t: 1 }],
  }));
  const leafHash = put(Buffer.from('<h1>ok</h1>'));
  const child1Hash = put(encodeManifest({
    t: 2,
    l: [{ h: leafHash, n: 'index.html', s: 11, t: 0 }],
  }));
  const rootHash = put(encodeManifest({
    t: 3,
    l: [
      { h: child0Hash, m: { count: 1, first: 'a.txt', last: 'a.txt' }, s: 11, t: 2 },
      { h: child1Hash, m: { count: 1, first: 'index.html', last: 'index.html' }, s: 11, t: 2 },
    ],
  }));

  const resolvedFile = await resolvePath(rootHash, '/a.txt', fetchBlob);
  assert.equal(resolvedFile?.h, fileHash);
  assert.equal(resolvedFile?.t, 1);
  const chunks = await collectFileChunks(resolvedFile, fetchBlob);
  assert.deepEqual(chunks, [{ h: hashA, s: 6 }, { h: hashB, s: 5 }]);
  const resolvedIndex = await resolvePath(rootHash, '/index.html', fetchBlob);
  assert.equal(resolvedIndex?.h, leafHash);
  assert.equal(await resolvePath(rootHash, '/missing.txt', fetchBlob), null);
  assert.throws(() => decodeManifest(Buffer.concat([encodeManifest({ t: 2, l: [] }), Buffer.from([0])])), /Trailing/);
  console.log('PASS standalone reader roundtrip and traversal checks');
}
