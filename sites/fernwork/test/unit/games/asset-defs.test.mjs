import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const root = new URL('../../../tools/games-assets/fernworld/', import.meta.url);
const json = async file => JSON.parse(await readFile(new URL(file, root), 'utf8'));

test('every selected asset has a definition shard identical to its catalog entry', async () => {
  const selection = await json('selected-assets.json'), catalogs = new Map(), seen = new Set();
  for (const entry of selection.assets) {
    if (seen.has(entry.id)) continue; seen.add(entry.id);
    if (!catalogs.has(entry.catalog)) catalogs.set(entry.catalog, await json(entry.catalog));
    const catalog = catalogs.get(entry.catalog), shard = await json(`defs/${entry.id}.json`);
    assert.deepEqual(shard.entry, entry);
    assert.deepEqual(shard.definition, catalog.assets.find(a => a.id === entry.id), entry.id);
    if (shard.definition.motionLibrary) assert.ok(shard.motionLibraries.some(m => m.id === shard.definition.motionLibrary), entry.id);
  }
  const files = await readdir(new URL('defs/', root));
  assert.equal(files.length, seen.size);
});

test('a screen reads a few kilobytes of definitions, not the 955 KB catalog', async () => {
  const hero = await readFile(new URL('defs/CAPTAIN_HAZEL.json', root));
  assert.ok(hero.length < 6000);
});

test('far twins exist for every authored region the map can open progressively', async () => {
  const catalog = await json('environments/catalog.json'), index = JSON.parse(await readFile(new URL('../worldmap/index.json', root), 'utf8'));
  for (const family of catalog.families) for (const region of family.regions) {
    const twin = index[family.id]?.[region.region];
    assert.ok(twin, `${family.id}/${region.region}`);
    assert.ok(twin.bytes < 120_000);
  }
});
