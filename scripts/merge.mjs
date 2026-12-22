// Zero-dependency reference implementation of specs/multi-writer-merge.md.

const HEX_64 = /^[0-9a-fA-F]{64}$/;

const cmpStr = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpNum = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function parseCidHashHex(cid) {
  const colon = cid.indexOf(':');
  if (colon === -1) return HEX_64.test(cid) ? cid.toLowerCase() : null;
  const hash = cid.slice(0, colon);
  const key = cid.slice(colon + 1);
  return HEX_64.test(hash) && HEX_64.test(key) ? hash.toLowerCase() : null;
}

export function cidIdentityMatches(left, right) {
  if (left === right) return true;
  const lh = parseCidHashHex(left);
  const rh = parseCidHashHex(right);
  return lh !== null && lh === rh;
}

export function rootReferenceCovers(seq, cid, candSeq, candCid) {
  if (seq === 0 || candSeq === 0 || seq === candSeq) {
    return cidIdentityMatches(cid, candCid);
  }
  return seq > candSeq;
}

export function isCausalRoot(root) {
  return (
    (root.seq ?? 0) > 0 ||
    (root.parents?.length ?? 0) > 0 ||
    Object.keys(root.observed ?? {}).length > 0
  );
}

function rootObserves(newerWriter, newer, candWriter, cand) {
  if (cidIdentityMatches(newer.root_cid, cand.root_cid)) return true;
  if (newerWriter === candWriter && newer.seq > 0 && cand.seq > 0 && newer.seq > cand.seq) {
    return true;
  }
  if ((newer.parents ?? []).some(
    p => p.writer_id === candWriter && rootReferenceCovers(p.seq, p.root_cid, cand.seq, cand.root_cid),
  )) {
    return true;
  }
  const obs = newer.observed?.[candWriter];
  return obs ? rootReferenceCovers(obs.seq, obs.root_cid, cand.seq, cand.root_cid) : false;
}

export function causalRelation(leftWriter, left, rightWriter, right) {
  if (leftWriter === rightWriter && left.seq > 0 && right.seq > 0 && left.seq !== right.seq) {
    return left.seq > right.seq ? 'left_descends' : 'right_descends';
  }
  if (cidIdentityMatches(left.root_cid, right.root_cid)) return 'same';
  const ld = rootObserves(leftWriter, left, rightWriter, right);
  const rd = rootObserves(rightWriter, right, leftWriter, left);
  if (ld && !rd) return 'left_descends';
  if (!ld && rd) return 'right_descends';
  return 'concurrent';
}

const entryIdentityHash = entry => (entry.content_hash ?? entry.hash).toLowerCase();
const entryIdentityMatches = (a, b) => a.size === b.size && entryIdentityHash(a) === entryIdentityHash(b);

const cmpWrite = (a, b) =>
  cmpNum(a.root.published_at, b.root.published_at) ||
  cmpStr(a.writer_id, b.writer_id) ||
  cmpNum(a.root.seq, b.root.seq) ||
  cmpStr(a.root.root_cid, b.root.root_cid) ||
  cmpStr(entryIdentityHash(a.entry), entryIdentityHash(b.entry));

const cmpTombstone = (a, b) =>
  cmpNum(a.tombstoned_at, b.tombstoned_at) ||
  cmpStr(a.writer_id, b.writer_id) ||
  cmpNum(a.root.seq, b.root.seq) ||
  cmpStr(a.root.root_cid, b.root.root_cid);

function maximalFrontier(candidates) {
  const frontier = [];
  for (let i = 0; i < candidates.length; i++) {
    const a = candidates[i];
    let dominated = false;
    for (let j = 0; j < candidates.length; j++) {
      if (i !== j && causalRelation(candidates[j].writer_id, candidates[j].root, a.writer_id, a.root) === 'left_descends') {
        dominated = true;
        break;
      }
    }
    if (!dominated) frontier.push(a);
  }
  return frontier;
}

function bestOf(items, cmp) {
  let best = items[0];
  for (let i = 1; i < items.length; i++) {
    if (cmp(items[i], best) > 0) best = items[i];
  }
  return best;
}

function tombstoneSuppressesWrite(tomb, write) {
  if (tomb.writer_id === write.writer_id && cidIdentityMatches(tomb.root.root_cid, write.root.root_cid)) {
    return false;
  }
  const rel = causalRelation(tomb.writer_id, tomb.root, write.writer_id, write.root);
  if (rel === 'same' || rel === 'left_descends') return true;
  if (rel === 'right_descends') return false;
  return tomb.tombstoned_at >= write.root.published_at;
}

export function mergeCausalSnapshots(authorizedWriters, snapshots) {
  const allow = new Set(authorizedWriters);
  const normalWrites = new Map();
  const normalTombs = new Map();
  const localWrites = new Map();
  const localTombs = new Map();

  const push = (map, key, val) => {
    let list = map.get(key);
    if (!list) {
      list = [];
      map.set(key, list);
    }
    list.push(val);
  };

  for (const snap of snapshots) {
    if (!allow.has(snap.writer_id)) continue;
    const root = {
      root_cid: snap.root.root_cid,
      published_at: snap.root.published_at,
      seq: snap.root.seq ?? 0,
      parents: snap.root.parents ?? [],
      observed: snap.root.observed ?? {},
      local_only: Boolean(snap.root.local_only),
    };
    const wTarget = root.local_only ? localWrites : normalWrites;
    const tTarget = root.local_only ? localTombs : normalTombs;
    for (const entry of snap.entries ?? []) {
      push(wTarget, entry.path, { writer_id: snap.writer_id, root, entry });
    }
    for (const tomb of snap.tombstones ?? []) {
      push(tTarget, tomb.path, { writer_id: snap.writer_id, root, tombstoned_at: tomb.tombstoned_at });
    }
  }

  const winningWrites = new Map();
  const conflictDetails = new Map();

  for (const [path, cands] of normalWrites) {
    const frontier = maximalFrontier(cands);
    if (!frontier.length) continue;
    winningWrites.set(path, bestOf(frontier, cmpWrite));

    const causal = frontier.filter(c => isCausalRoot(c.root));
    const divergent = causal.length >= 2 && causal.slice(1).some(c => !entryIdentityMatches(c.entry, causal[0].entry));
    if (divergent) {
      const seen = new Set();
      const entries = [];
      for (const c of causal) {
        const ch = entryIdentityHash(c.entry);
        const key = `${c.writer_id}\0${c.root.seq}\0${c.root.root_cid}\0${ch}`;
        if (seen.has(key)) continue;
        seen.add(key);
        entries.push({
          writer_id: c.writer_id,
          seq: c.root.seq,
          root_cid: c.root.root_cid,
          content_hash: ch,
        });
      }
      entries.sort((a, b) =>
        cmpStr(a.writer_id, b.writer_id) ||
        cmpNum(a.seq, b.seq) ||
        cmpStr(a.root_cid, b.root_cid) ||
        cmpStr(a.content_hash, b.content_hash),
      );
      conflictDetails.set(path, { path, kind: 'write_write', entries, tombstone: null });
    }
  }

  const winningTombs = new Map();
  for (const [path, cands] of normalTombs) {
    const frontier = maximalFrontier(cands);
    if (frontier.length) winningTombs.set(path, bestOf(frontier, cmpTombstone));
  }

  for (const [path, cands] of localWrites) {
    if (!winningWrites.has(path) && !winningTombs.has(path)) {
      const frontier = maximalFrontier(cands);
      if (frontier.length) winningWrites.set(path, bestOf(frontier, cmpWrite));
    }
  }
  for (const [path, cands] of localTombs) {
    if (!winningWrites.has(path) && !winningTombs.has(path)) {
      const frontier = maximalFrontier(cands);
      if (frontier.length) winningTombs.set(path, bestOf(frontier, cmpTombstone));
    }
  }

  const entries = [];
  const suppressed_paths = [];

  for (const path of Array.from(winningWrites.keys()).sort(cmpStr)) {
    const write = winningWrites.get(path);
    const tomb = winningTombs.get(path);
    let suppressed = false;
    if (tomb) {
      const writeDelete =
        isCausalRoot(write.root) &&
        isCausalRoot(tomb.root) &&
        !write.root.local_only &&
        !tomb.root.local_only &&
        causalRelation(write.writer_id, write.root, tomb.writer_id, tomb.root) === 'concurrent';
      if (writeDelete) {
        const existing = conflictDetails.get(path);
        const belongsToConflict = existing?.entries.some(
          e => e.writer_id === tomb.writer_id && cidIdentityMatches(e.root_cid, tomb.root.root_cid),
        );
        if (!belongsToConflict) {
          const detail = existing ?? { path, kind: 'write_delete', entries: [], tombstone: null };
          detail.kind = 'write_delete';
          const ch = entryIdentityHash(write.entry);
          if (!detail.entries.some(e =>
            e.writer_id === write.writer_id && e.seq === write.root.seq &&
            e.root_cid === write.root.root_cid && e.content_hash === ch
          )) {
            detail.entries.push({
              writer_id: write.writer_id,
              seq: write.root.seq,
              root_cid: write.root.root_cid,
              content_hash: ch,
            });
            detail.entries.sort((a, b) =>
              cmpStr(a.writer_id, b.writer_id) ||
              cmpNum(a.seq, b.seq) ||
              cmpStr(a.root_cid, b.root_cid) ||
              cmpStr(a.content_hash, b.content_hash),
            );
          }
          detail.tombstone = {
            writer_id: tomb.writer_id,
            seq: tomb.root.seq,
            root_cid: tomb.root.root_cid,
            tombstoned_at: tomb.tombstoned_at,
          };
          conflictDetails.set(path, detail);
        }
      }
      suppressed = tombstoneSuppressesWrite(tomb, write);
    }
    if (suppressed) {
      suppressed_paths.push(path);
    } else {
      entries.push({
        path,
        source_writer_id: write.writer_id,
        identity_hash: entryIdentityHash(write.entry),
        size: write.entry.size,
      });
    }
  }

  const tombstones = Array.from(winningTombs.keys())
    .sort(cmpStr)
    .map(path => ({
      path,
      source_writer_id: winningTombs.get(path).writer_id,
      tombstoned_at: winningTombs.get(path).tombstoned_at,
    }));

  const conflict_details = Array.from(conflictDetails.keys())
    .sort(cmpStr)
    .map(p => conflictDetails.get(p));

  return {
    entries,
    suppressed_paths,
    tombstones,
    conflicts: conflict_details.map(c => c.path),
    conflict_details,
  };
}
