const test = require('node:test');
const assert = require('node:assert/strict');

// Mock SQL avant de charger le contrôleur (entityAccess et le service capturent executeSQL).
const db = require('../db/db');
const calls = [];
let members = [];
db.executeSQL = async (sql, params = []) => {
  const q = String(sql).replace(/\s+/g, ' ').trim();
  calls.push({ q, params });
  if (q.startsWith('SELECT id FROM providers WHERE user_id')) {
    return params[0] === 100 ? [{ id: 10 }] : params[0] === 200 ? [{ id: 20 }] : [];
  }
  if (q.startsWith('SELECT * FROM provider_team_members WHERE id')) {
    return members.filter((m) => m.id === Number(params[0]));
  }
  if (q.startsWith('SELECT * FROM provider_team_members WHERE provider_id')) {
    return members.filter((m) => m.provider_id === params[0] && (q.includes("status = 'active'") ? m.status === 'active' : true));
  }
  if (q.startsWith('SELECT COALESCE(MAX(sort_order)')) return [{ next_order: 0 }];
  if (q.startsWith('INSERT INTO provider_team_members')) {
    const id = members.length + 1;
    members.push({ id, provider_id: params[0], full_name: params[1], role: params[2], photo_url: params[3], sort_order: params[4], status: 'active' });
    return { insertId: id };
  }
  if (q.startsWith('UPDATE provider_team_members SET status = \'archived\', archived_reason = \'removed\'')) {
    members.forEach((m) => { if (m.id === Number(params[0])) Object.assign(m, { status: 'archived', archived_reason: 'removed' }); });
    return { affectedRows: 1 };
  }
  if (q.startsWith('UPDATE provider_team_members SET')) return { affectedRows: 1 };
  if (q.startsWith('DELETE')) throw new Error('hard delete is forbidden');
  return [];
};

const ctrl = require('../controllers/providerTeamController');
const { sanitizeMemberPayload, syncTeamWithStructure } = require('../services/providerTeamService');

function res() {
  return {
    statusCode: 200,
    body: null,
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

const owner = { id: 100, role: 'provider' };
const other = { id: 200, role: 'provider' };

test.beforeEach(() => {
  calls.length = 0;
  members = [
    { id: 1, provider_id: 10, full_name: 'Awa', role: 'Cheffe', photo_url: null, sort_order: 0, status: 'active' },
  ];
});

test('sanitizeMemberPayload : nom requis, textes nettoyés, photo externe douteuse refusée', () => {
  assert.equal(sanitizeMemberPayload({ full_name: '   ' }).error, 'full_name is required');
  const ok = sanitizeMemberPayload({ full_name: '  Jean   Mbala ', role: ' Serveur ', photo_url: 'javascript:alert(1)' });
  assert.deepEqual(ok.data, { full_name: 'Jean Mbala', role: 'Serveur', photo_url: null });
  assert.equal(sanitizeMemberPayload({ photo_url: '/uploads/a.jpg' }, { partial: true }).data.photo_url, '/uploads/a.jpg');
});

test('un prestataire crée un membre uniquement sur son propre profil', async () => {
  const r = res();
  await ctrl.create({ user: owner, body: { full_name: 'Moussa', role: 'DJ', provider_id: 20 } }, r);
  assert.equal(r.statusCode, 201);
  assert.equal(r.body.provider_id, 10); // provider_id du corps ignoré
});

test('un autre prestataire ne peut ni modifier ni archiver le membre (IDOR)', async () => {
  const r1 = res();
  await ctrl.update({ user: other, params: { id: '1' }, body: { full_name: 'Pirate' } }, r1);
  assert.equal(r1.statusCode, 403);
  const r2 = res();
  await ctrl.archive({ user: other, params: { id: '1' } }, r2);
  assert.equal(r2.statusCode, 403);
  assert.equal(members[0].status, 'active');
});

test('retirer un membre l\'archive, sans suppression définitive', async () => {
  const r = res();
  await ctrl.archive({ user: owner, params: { id: '1' } }, r);
  assert.equal(r.statusCode, 200);
  assert.equal(r.body.status, 'archived');
  assert.ok(!calls.some((c) => c.q.startsWith('DELETE')));
});

test('la liste d\'un prestataire ne contient que ses membres actifs', async () => {
  members.push({ id: 2, provider_id: 20, full_name: 'Autre', status: 'active' });
  members.push({ id: 3, provider_id: 10, full_name: 'Ancien', status: 'archived' });
  const r = res();
  await ctrl.list({ user: owner, query: {} }, r);
  assert.deepEqual(r.body.map((m) => m.full_name), ['Awa']);
});

test('passage en Seul(e) archive l\'équipe ; retour en Équipe restaure seulement ces membres', async () => {
  await syncTeamWithStructure(10, 'solo');
  await syncTeamWithStructure(10, 'team');
  const [archive, restore] = calls.map((c) => c.q);
  assert.match(archive, /SET status = 'archived', archived_reason = 'solo'.*WHERE provider_id = \? AND status = 'active'/);
  assert.match(restore, /SET status = 'active'.*archived_reason = 'solo'/);
  assert.ok(!calls.some((c) => c.q.startsWith('DELETE')));
});

test('photo de groupe : enregistrée dans provider_team_settings du prestataire appelant, jamais dans providers', async () => {
  const r = res();
  await ctrl.updateSettings({ user: owner, body: { group_photo_url: '/uploads/groupe.jpg', provider_id: 20 } }, r);
  assert.equal(r.statusCode, 200);
  const write = calls.find((c) => c.q.startsWith('INSERT INTO provider_team_settings'));
  assert.ok(write);
  assert.deepEqual(write.params, [10, '/uploads/groupe.jpg']);
  assert.ok(!calls.some((c) => /UPDATE providers|UPDATE `providers`/.test(c.q)));
});

test('photo de groupe : un client ne peut pas la modifier', async () => {
  const r = res();
  await ctrl.updateSettings({ user: { id: 999, role: 'client' }, body: { group_photo_url: '/uploads/x.jpg' } }, r);
  assert.equal(r.statusCode, 403);
});
