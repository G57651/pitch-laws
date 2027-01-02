#!/usr/bin/env node
/**
 * Restore the approved Walk_Loop track (100STYLE Neutral_FW.bvh frames 2074-2154, CC BY 4.0)
 * into player-athlete.glb from scripts/data/locomotion-walk-100style-track.json.
 *
 * In-place byte restoration ONLY:
 * - Copies exact Walk_Loop sampler bytes back to each Walk_Loop accessor's existing binary offset.
 * - Never mutates json.bufferViews, images, textures, meshes or any non-Walk accessor.
 * - Idempotent byte-for-byte (running it repeatedly leaves the GLB sha256 unchanged).
 *
 * Usage: node scripts/bake-walk-100style.mjs [--target public/models/players/player-athlete.glb]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export function bakeWalk100Style(targetPath) {
  const snap = JSON.parse(fs.readFileSync(path.join(here, 'data', 'locomotion-walk-100style-track.json'), 'utf8'));
  const buf = fs.readFileSync(targetPath);
  const jsonLen = buf.readUInt32LE(12);
  const json = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8'));
  const binStart = 20 + jsonLen + 8;
  const anim = json.animations.find((a) => a.name === 'Walk_Loop');
  if (!anim) throw new Error('Target GLB has no Walk_Loop animation.');

  const samplersForKey = new Map();
  for (const ch of anim.channels) {
    const key = `${json.nodes[ch.target.node].name}:${ch.target.path}`;
    samplersForKey.set(key, anim.samplers[ch.sampler]);
  }
  const snapByKey = new Map(snap.tracks.map((t) => [`${t.node}:${t.path}`, t]));

  const writeAcc = (accIdx, srcMeta) => {
    const acc = json.accessors[accIdx];
    if (acc.componentType !== srcMeta.componentType || acc.count !== srcMeta.count || acc.type !== srcMeta.type) {
      throw new Error(`Walk_Loop accessor layout mismatch at index ${accIdx}; target must be the matching base player-athlete.glb.`);
    }
    const bv = json.bufferViews[acc.bufferView];
    const compBytes = { 5126: 4, 5122: 2, 5123: 2 }[acc.componentType];
    const comps = { SCALAR: 1, VEC3: 3, VEC4: 4 }[acc.type];
    const byteLen = compBytes * comps * acc.count;
    const raw = Buffer.from(srcMeta.data, 'base64');
    if (raw.byteLength !== byteLen) throw new Error('Walk_Loop snapshot byte length mismatch.');
    const stride = bv.byteStride || compBytes * comps;
    if (stride !== compBytes * comps) throw new Error('Unexpected strided Walk_Loop bufferView.');
    raw.copy(buf, binStart + (bv.byteOffset || 0) + (acc.byteOffset || 0));
  };

  for (const [key, tr] of snapByKey.entries()) {
    const s = samplersForKey.get(key);
    if (!s) throw new Error(`Target GLB Walk_Loop missing channel ${key}`);
    writeAcc(s.input, tr.input);
    writeAcc(s.output, tr.output);
  }

  fs.writeFileSync(targetPath, buf);
  return buf.length;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const tIdx = process.argv.indexOf('--target');
  const target = tIdx >= 0 ? process.argv[tIdx + 1] : path.join(here, '..', 'public', 'models', 'players', 'player-athlete.glb');
  const bytes = bakeWalk100Style(target);
  console.log(`Walk_Loop restored in place into ${target} (${bytes} bytes)`);
}
