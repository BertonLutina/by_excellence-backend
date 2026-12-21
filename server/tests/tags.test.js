'use strict';

/** Tags : normalisation, suggestions par métier, propriété des écritures, recherche par tag, SQL paramétré. */

const test = require('node:test');
const assert = require('node:assert/strict');

const db = require('../db/db');
let calls = [];
let handler = () => [];
db.executeSQL = async (sql, params = []) => {
  const norm = String(sql).replace(/\s+/g, ' ').trim();
  calls.push({ sql: norm, params });
  return handler(norm, params);
};

const ctrl = require('../controllers/tagController');
const { normalizeTag, normalizeTagList } = require('../utils/tags');
const { presetTagsFor } = require('../constants/presetTags');
const { searchProviders } = require('../discovery/search');

const mkRes = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } });

function setup(extra = () => undefined) {
  calls = [];
  handler = (sql, params) => {
    const c = extra(sql, params);
    if (c !== undefined) return c;
    if (sql.startsWith('SELECT id FROM providers WHERE user_id')) return params[0] === 7 ? [{ id: 70 }] : [];
    if (sql.startsWith('SELECT id, slug, label FROM tags')) return params.map((s, i) => ({ id: i + 1, slug: s, label: s }));
    return [];
  };
}

test('normalizeTag : casse, accents, #, longueur, caractères dangereux', () => {
  assert.deepEqual(normalizeTag('  #Fête d’Anniversaire '), { label: 'Fête d’Anniversaire', slug: 'fete-d-anniversaire' });
  assert.equal(normalizeTag('x'), null);
  assert.ok(!normalizeTag('<b>Mariage</b>').label.includes('<'));
  assert.ok(normalizeTag('a'.repeat(200)).label.length <= 40);
});

test('normalizeTagList : doublons par slug et plafond', () => {
  const l = normalizeTagList(['Mariage', 'mariage', 'MARIAGE ', 'Baptême']);
  assert.equal(l.length, 2);
  assert.equal(normalizeTagList(Array.from({ length: 80 }, (_, i) => `tag ${i}`)).length, 30);
  assert.deepEqual(normalizeTagList('pas un tableau'), []);
});

test('presetTagsFor : DJ → mariage, baptême ; wedding planner → mariage ; inconnu → tags généraux', () => {
  assert.ok(presetTagsFor('DJ').includes('Baptême'));
  assert.ok(presetTagsFor('Wedding Planner').includes('Dot'));
  assert.ok(presetTagsFor('Déménageur').includes('Déménagement'));
  assert.ok(presetTagsFor('Peintre en bâtiment').includes('Peinture maison'));
  assert.ok(presetTagsFor('Inconnu').includes('Mariage'));
});

test('setProviderTags : seul un prestataire (ou un admin désignant un provider_id) écrit', async () => {
  setup();
  let res = mkRes();
  await ctrl.setProviderTags({ user: { id: 99, role: 'client' }, body: { tags: ['Mariage'] } }, res);
  assert.equal(res.statusCode, 403);

  setup();
  res = mkRes();
  await ctrl.setProviderTags({ user: { id: 7, role: 'provider' }, body: { tags: ['Mariage', 'DJ', 'mariage'] } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.items.length, 2);
  const del = calls.find((c) => c.sql.startsWith('DELETE FROM provider_tags'));
  assert.deepEqual(del.params, [70]);
});

test('setProviderTags : un provider_id envoyé par un prestataire est ignoré', async () => {
  setup();
  const res = mkRes();
  await ctrl.setProviderTags({ user: { id: 7, role: 'provider' }, body: { provider_id: 999, tags: ['Mariage'] } }, res);
  const del = calls.find((c) => c.sql.startsWith('DELETE FROM provider_tags'));
  assert.deepEqual(del.params, [70]);
});

test('setProviderTags : tags non tableau → 400 ; SQL toujours paramétré', async () => {
  setup();
  let res = mkRes();
  await ctrl.setProviderTags({ user: { id: 7, role: 'provider' }, body: { tags: 'x' } }, res);
  assert.equal(res.statusCode, 400);
  setup();
  res = mkRes();
  await ctrl.setProviderTags({ user: { id: 7, role: 'provider' }, body: { tags: ["'; DROP TABLE tags;--"] } }, res);
  for (const c of calls) assert.ok(!/DROP TABLE/i.test(c.sql), c.sql);
});

test('setInterests : écrit pour le compte connecté uniquement', async () => {
  setup();
  const res = mkRes();
  await ctrl.setInterests({ user: { id: 20, role: 'client' }, body: { user_id: 1, tags: ['Mariage'] } }, res);
  assert.equal(res.statusCode, 200);
  const del = calls.find((c) => c.sql.startsWith('DELETE FROM user_interests'));
  assert.deepEqual(del.params, [20]);
});

test('attachTags : une requête, sans table → tags vides', async () => {
  setup((sql) => (sql.includes('FROM provider_tags') ? [{ provider_id: 1, slug: 'mariage', label: 'Mariage' }] : undefined));
  const out = await ctrl.attachTags([{ id: 1 }, { id: 2 }]);
  assert.deepEqual(out[0].tags, [{ slug: 'mariage', label: 'Mariage' }]);
  assert.deepEqual(out[1].tags, []);
  assert.equal(calls.length, 1);
  setup(() => { throw new Error('no table'); });
  assert.deepEqual((await ctrl.attachTags([{ id: 1 }]))[0].tags, []);
});

test('recherche : filtre par tag et classement', () => {
  const p = (id, tags, rating = 4) => ({ id, status: 'active', display_name: `P${id}`, rating, tags: tags.map((l) => ({ slug: normalizeTag(l).slug, label: l })) });
  const list = [p(1, ['Mariage', 'DJ']), p(2, ['Baptême']), p(3, ['Mariage'], 4.2)];
  assert.deepEqual(searchProviders(list, { tags: ['mariage'] }).map((x) => x.id), [3, 1]);
  assert.deepEqual(searchProviders(list, { tags: ['Mariage', 'dj'] }).map((x) => x.id)[0], 1);
  assert.equal(searchProviders(list, { query: 'baptême' }).length, 1);
  assert.equal(searchProviders(list, { tags: ['inconnu'] }).length, 0);
});

const { tagMatchKey } = require('../utils/tags');

test('tagMatchKey : casse, accents, tirets et pluriel désignent le même tag', () => {
  assert.equal(tagMatchKey('Mariage'), tagMatchKey('  mariages '));
  assert.equal(tagMatchKey('Wedding planner'), tagMatchKey('weddingplanner'));
  assert.equal(tagMatchKey('Fête'), tagMatchKey('fete'));
  assert.notEqual(tagMatchKey('Mariage'), tagMatchKey('Baptême'));
  assert.equal(tagMatchKey('x'), '');
});

test('setProviderTags : un tag qui existe déjà (même au pluriel ou sans accent) est réutilisé, jamais recréé', async () => {
  setup((sql, params) => {
    if (sql === 'SELECT id, slug, label FROM tags LIMIT 20000') return [{ id: 5, slug: 'mariage', label: 'Mariage' }, { id: 6, slug: 'fete', label: 'Fête' }];
    if (sql.startsWith('SELECT id, slug, label FROM tags WHERE slug IN')) return params.map((s, i) => ({ id: 100 + i, slug: s, label: s }));
    return undefined;
  });
  const res = mkRes();
  await ctrl.setProviderTags({ user: { id: 7, role: 'provider' }, body: { tags: ['mariages', 'fete', 'Nouveauté DJ', 'MARIAGE'] } }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.items.map((t) => t.label), ['Mariage', 'Fête', 'nouveaute-dj']);
  const inserts = calls.filter((c) => c.sql.startsWith('INSERT IGNORE INTO tags'));
  assert.equal(inserts.length, 1);
  assert.deepEqual(inserts[0].params.slice(0, 2), ['nouveaute-dj', 'Nouveauté DJ']);
  const links = calls.filter((c) => c.sql.startsWith('INSERT IGNORE INTO provider_tags'));
  assert.deepEqual(links.map((c) => c.params[1]).sort((a, b) => a - b), [5, 6, 100]);
});

test('suggest : renvoie le tag existant à réutiliser (exact) pour ce qui est tapé', async () => {
  setup((sql) => (sql.startsWith('SELECT t.label, COUNT(pt.provider_id)') ? [{ label: 'Mariage', n: 9 }, { label: 'Mariage civil', n: 2 }] : undefined));
  const res = mkRes();
  await ctrl.suggest({ query: { q: 'mariages' } }, res);
  assert.equal(res.body.exact, 'Mariage');
  assert.equal(res.body.items[0], 'Mariage');
});
