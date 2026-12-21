const test = require('node:test');
const assert = require('node:assert/strict');

process.env.JWT_SECRET = process.env.JWT_SECRET || 'secret-de-test';
const db = require('../db/db');
db.executeSQL = async () => [];
require('../utils/mailer').sendMail = async () => {};

const User = require('../models/User');
const Client = require('../models/Client');
const auth = require('../controllers/authController');

const patches = [];
let clientRow;
User.findByEmail = async () => null;
User.create = async (data) => ({ id: 21, email: data.email, full_name: data.full_name, role_id: data.role === 'provider' ? 2 : 3 });
User.findById = async () => ({ id: 21, email: 'a@example.test', role_id: 3, role: 'client' });
User.update = async () => {};
Client.findByUserId = async () => clientRow;
Client.create = async (data) => { clientRow = { id: 4, ...data }; return clientRow; };
Client.update = async (id, data) => { patches.push({ id, ...data }); };

const res = () => ({ statusCode: 200, body: null, status(c) { this.statusCode = c; return this; }, json(p) { this.body = p; return this; } });
const signup = (body) => ({ body: { email: 'a@example.test', password: 'motdepasse1', full_name: 'Alex', ...body } });
const company = { company_name: ' Studio SRL ', vat_number: ' be0123456789 ', billing_address: 'Rue Haute 1, 1000 Bruxelles' };

test.beforeEach(() => { patches.length = 0; clientRow = { id: 4, user_id: 21 }; });

test('une société s’inscrit avec son nom, son numéro de TVA et son adresse', async () => {
  const out = res();
  await auth.register(signup({ role: 'client', ...company }), out);
  assert.equal(out.statusCode, 201);
  assert.deepEqual(patches, [{ id: 4, company_name: 'Studio SRL', vat_number: 'BE0123456789', billing_address: 'Rue Haute 1, 1000 Bruxelles' }]);
});

test('un particulier ou un prestataire n’enregistre rien de tout cela', async () => {
  await auth.register(signup({ role: 'client' }), res());
  await auth.register(signup({ role: 'provider', ...company }), res());
  assert.deepEqual(patches, []);
});

test('la photo doit venir de notre envoi de fichiers', async () => {
  const update = async (photo_url) => {
    const out = res();
    await auth.updateProfile({ user: { id: 21 }, body: { photo_url } }, out);
    return out;
  };
  assert.equal((await update('javascript:alert(1)')).statusCode, 400);
  assert.equal((await update('http://exemple.test/a.png')).statusCode, 400);
  assert.equal((await update('/uploads/a.png')).statusCode, 200);
  assert.equal((await update('https://cdn.example.test/a.png')).statusCode, 200);
  assert.deepEqual(patches.map((p) => p.photo_url), ['/uploads/a.png', 'https://cdn.example.test/a.png']);
});

test('photo de profil : nos envois (relatifs, http derrière le proxy, https) sont acceptés ; le reste refusé', () => {
  const { isAllowedPhotoUrl } = require('../utils/clientProfile');
  for (const ok of ['/uploads/a-1.jpg', '/public/uploads/file-123.jpg', 'http://byexcellence-as.com/public/uploads/file-1.jpg', 'https://byexcellence-as.com/public/uploads/file-1.jpg', 'https://cdn.example.com/a.png']) {
    assert.equal(isAllowedPhotoUrl(ok), true, ok);
  }
  for (const bad of ['http://evil.example/a.png', 'javascript:alert(1)', '/uploads/../etc/passwd', 'https://x.com/a b.png', '', 'data:image/png;base64,AAA', 'http://x.com/public/uploads/../a.jpg']) {
    assert.equal(isAllowedPhotoUrl(bad), false, bad);
  }
});
