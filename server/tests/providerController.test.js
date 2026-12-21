const test = require('node:test');
const assert = require('node:assert/strict');

const controller = require('../controllers/providerController');
const Provider = require('../models/Provider');

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test('invalid tier query returns 400', async () => {
  const req = { query: { tier: 'gold' } };
  const res = createMockRes();

  await controller.getAll(req, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /Invalid tier/i);
});

test('filtering providers by tier works', async () => {
  const originalFindAll = Provider.findAll;
  const calls = [];
  Provider.findAll = async (opts) => {
    calls.push(opts);
    return [{ id: 1, provider_tier: 'premium' }];
  };

  const req = { query: { tier: 'premium', limit: '10', sort: '-created_at' } };
  const res = createMockRes();

  await controller.getAll(req, res);

  Provider.findAll = originalFindAll;

  assert.equal(res.statusCode, 200);
  assert.equal(Array.isArray(res.body), true);
  assert.equal(res.body[0].provider_tier, 'premium');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].filters.provider_tier, 'premium');
});

test('include_total returns items and total and passes offset', async () => {
  const originalFindAll = Provider.findAll;
  const originalCountAll = Provider.countAll;
  Provider.findAll = async (opts) => {
    assert.equal(opts.offset, 16);
    assert.equal(opts.limit, 8);
    return [{ id: 2 }];
  };
  Provider.countAll = async (opts) => {
    assert.equal(opts.filters.status, 'active');
    return 42;
  };

  const req = { query: { status: 'active', limit: '8', offset: '16', include_total: '1', sort: '-rating' } };
  const res = createMockRes();

  await controller.getAll(req, res);

  Provider.findAll = originalFindAll;
  Provider.countAll = originalCountAll;

  assert.equal(res.statusCode, 200);
  assert.equal(Array.isArray(res.body.items), true);
  assert.equal(res.body.items.length, 1);
  assert.equal(res.body.total, 42);
});

test('create provider sets correct tier from price_from', async () => {
  const originalCreate = Provider.create;
  let capturedPayload = null;
  Provider.create = async (payload) => {
    capturedPayload = payload;
    return { id: 2, ...payload };
  };

  const req = { body: { display_name: 'P1', price_from: 500 } };
  const res = createMockRes();

  await controller.create(req, res);

  Provider.create = originalCreate;

  assert.equal(res.statusCode, 201);
  assert.equal(capturedPayload.provider_tier, 'standard');
  assert.equal(res.body.provider_tier, 'standard');
  assert.equal(capturedPayload.structure_type, 'solo');
  assert.equal(capturedPayload.worker_count, 1);
});

test('create provider normalizes provider activity proposal fields', async () => {
  const originalCreate = Provider.create;
  let capturedPayload = null;
  Provider.create = async (payload) => {
    capturedPayload = payload;
    return { id: 3, ...payload };
  };

  const req = {
    body: {
      display_name: 'P2',
      activity_type: 'goods',
      suggested_category_name: `  ${'A'.repeat(160)}  `,
      suggested_category_type: 'unknown',
    },
  };
  const res = createMockRes();

  try {
    await controller.create(req, res);
  } finally {
    Provider.create = originalCreate;
  }

  assert.equal(res.statusCode, 201);
  assert.equal(capturedPayload.activity_type, 'goods');
  assert.equal(capturedPayload.suggested_category_name, 'A'.repeat(150));
  assert.equal(capturedPayload.suggested_category_type, 'service');
});

test('update price_from updates tier', async () => {
  const originalUpdate = Provider.update;
  const originalFindById = Provider.findById;
  let capturedUpdatePayload = null;
  Provider.findById = async () => ({
    id: 10,
    user_id: 7,
    price_from: 500,
    structure_type: 'solo',
    worker_count: 1,
  });
  Provider.update = async (id, payload) => {
    capturedUpdatePayload = payload;
    return { id, ...payload };
  };

  const req = { params: { id: 10 }, body: { price_from: 1500 }, user: { id: 7, role: 'provider' } };
  const res = createMockRes();

  await controller.update(req, res);

  Provider.update = originalUpdate;
  Provider.findById = originalFindById;

  assert.equal(res.statusCode, 200);
  assert.equal(capturedUpdatePayload.provider_tier, 'premium');
  assert.equal(res.body.provider_tier, 'premium');
});

test('update provider coerces unknown activity type to service', async () => {
  const originalUpdate = Provider.update;
  const originalFindById = Provider.findById;
  let capturedUpdatePayload = null;
  Provider.findById = async () => ({
    id: 10,
    user_id: 5,
    structure_type: 'solo',
    worker_count: 1,
  });
  Provider.update = async (id, payload) => {
    capturedUpdatePayload = payload;
    return { id, ...payload };
  };

  const req = {
    user: { id: 5, role: 'provider' },
    params: { id: 10 },
    body: {
      activity_type: 'retail',
      suggested_category_type: 'both',
      suggested_category_name: ' Accessoires ',
    },
  };
  const res = createMockRes();

  try {
    await controller.update(req, res);
  } finally {
    Provider.update = originalUpdate;
    Provider.findById = originalFindById;
  }

  assert.equal(res.statusCode, 200);
  assert.equal(capturedUpdatePayload.activity_type, 'service');
  assert.equal(capturedUpdatePayload.suggested_category_type, 'both');
  assert.equal(capturedUpdatePayload.suggested_category_name, 'Accessoires');
});

test('provider update rejects non-owner provider users', async () => {
  const originalUpdate = Provider.update;
  const originalFindById = Provider.findById;
  let updateCalled = false;
  Provider.findById = async () => ({
    id: 10,
    user_id: 99,
    structure_type: 'solo',
    worker_count: 1,
  });
  Provider.update = async () => {
    updateCalled = true;
    return { id: 10 };
  };

  const req = { user: { id: 5, role: 'provider' }, params: { id: 10 }, body: { display_name: 'Nope' } };
  const res = createMockRes();

  try {
    await controller.update(req, res);
  } finally {
    Provider.update = originalUpdate;
    Provider.findById = originalFindById;
  }

  assert.equal(res.statusCode, 403);
  assert.equal(updateCalled, false);
});

test('provider delete rejects non-owner provider users', async () => {
  const originalDelete = Provider.delete;
  const originalFindById = Provider.findById;
  let deleteCalled = false;
  Provider.findById = async () => ({
    id: 10,
    user_id: 99,
  });
  Provider.delete = async () => {
    deleteCalled = true;
    return { id: 10 };
  };

  const req = { user: { id: 5, role: 'provider' }, params: { id: 10 } };
  const res = createMockRes();

  try {
    await controller.remove(req, res);
  } finally {
    Provider.delete = originalDelete;
    Provider.findById = originalFindById;
  }

  assert.equal(res.statusCode, 403);
  assert.equal(deleteCalled, false);
});

test('invalid provider_tier in body returns 400', async () => {
  const req = { body: { price_from: 1500, provider_tier: 'vip' } };
  const res = createMockRes();

  await controller.create(req, res);

  assert.equal(res.statusCode, 400);
  assert.match(res.body.error, /Invalid provider_tier/i);
});

test('update rejects a non-owner, non-admin caller (IDOR guard)', async () => {
  const originalFindById = Provider.findById;
  const originalUpdate = Provider.update;
  let updateCalled = false;
  Provider.findById = async () => ({ id: 10, user_id: 7 });
  Provider.update = async () => { updateCalled = true; };

  const req = { params: { id: 10 }, body: { bio: 'hacked' }, user: { id: 999, role: 'provider' } };
  const res = createMockRes();

  await controller.update(req, res);

  Provider.findById = originalFindById;
  Provider.update = originalUpdate;

  assert.equal(res.statusCode, 403);
  assert.equal(updateCalled, false);
});

test('update allows an admin to edit any provider', async () => {
  const originalFindById = Provider.findById;
  const originalUpdate = Provider.update;
  Provider.findById = async () => ({ id: 10, user_id: 7 });
  Provider.update = async (id, payload) => ({ id, ...payload });

  const req = { params: { id: 10 }, body: { bio: 'edited by admin' }, user: { id: 1, role: 'admin' } };
  const res = createMockRes();

  await controller.update(req, res);

  Provider.findById = originalFindById;
  Provider.update = originalUpdate;

  assert.equal(res.statusCode, 200);
});

test('update strips stripe connect fields from the request body (mass-assignment guard)', async () => {
  const originalFindById = Provider.findById;
  const originalUpdate = Provider.update;
  let capturedPayload = null;
  Provider.findById = async () => ({ id: 10, user_id: 7 });
  Provider.update = async (id, payload) => {
    capturedPayload = payload;
    return { id, ...payload };
  };

  const req = {
    params: { id: 10 },
    body: { bio: 'hi', stripe_account_id: 'acct_attacker', stripe_payouts_enabled: 1 },
    user: { id: 7, role: 'provider' },
  };
  const res = createMockRes();

  await controller.update(req, res);

  Provider.findById = originalFindById;
  Provider.update = originalUpdate;

  assert.equal(res.statusCode, 200);
  assert.equal('stripe_account_id' in capturedPayload, false);
  assert.equal('stripe_payouts_enabled' in capturedPayload, false);
});

test('create rejects setting user_id to someone else when not admin', async () => {
  const req = { body: { display_name: 'P1', user_id: 999 }, user: { id: 1, role: 'provider' } };
  const res = createMockRes();

  await controller.create(req, res);

  assert.equal(res.statusCode, 403);
});

test('create forces user_id to the caller for non-admins', async () => {
  const originalCreate = Provider.create;
  let capturedPayload = null;
  Provider.create = async (payload) => {
    capturedPayload = payload;
    return { id: 2, ...payload };
  };

  const req = { body: { display_name: 'P1' }, user: { id: 42, role: 'provider' } };
  const res = createMockRes();

  await controller.create(req, res);

  Provider.create = originalCreate;

  assert.equal(res.statusCode, 201);
  assert.equal(capturedPayload.user_id, 42);
});

test('update allows an active provider to save VAT/BCE without both present yet', async () => {
  const originalFindById = Provider.findById;
  const originalUpdate = Provider.update;
  let capturedPayload = null;
  Provider.findById = async () => ({
    id: 10,
    user_id: 7,
    status: 'active',
    vat_number: '',
    siret: null,
  });
  Provider.update = async (id, payload) => {
    capturedPayload = payload;
    return { id: Number(id), ...payload, status: 'active' };
  };

  const req = {
    params: { id: 10 },
    body: { vat_number: 'BE 0123 456 789', bio: 'ok' },
    user: { id: 7, role: 'provider' },
  };
  const res = createMockRes();

  await controller.update(req, res);

  Provider.findById = originalFindById;
  Provider.update = originalUpdate;

  assert.equal(res.statusCode, 200);
  assert.equal(capturedPayload.vat_number, 'BE0123456789');
  assert.equal(capturedPayload.bio, 'ok');
});

test('update still blocks transition to active without VAT/BCE', async () => {
  const originalFindById = Provider.findById;
  const originalUpdate = Provider.update;
  let updateCalled = false;
  Provider.findById = async () => ({
    id: 10,
    user_id: 7,
    status: 'pending',
    vat_number: '',
    siret: null,
  });
  Provider.update = async () => {
    updateCalled = true;
  };

  const req = {
    params: { id: 10 },
    body: { status: 'active', bio: 'nope' },
    user: { id: 1, role: 'admin' },
  };
  const res = createMockRes();

  await controller.update(req, res);

  Provider.findById = originalFindById;
  Provider.update = originalUpdate;

  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, 'PROVIDER_TAX_IDS_REQUIRED');
  assert.equal(updateCalled, false);
});

test('updateStatus blocks active without VAT/BCE', async () => {
  const originalFindById = Provider.findById;
  const originalUpdate = Provider.update;
  Provider.findById = async () => ({ id: 9, vat_number: '', siret: null, status: 'pending' });
  Provider.update = async () => {
    throw new Error('should not update');
  };

  const req = { params: { id: '9' }, body: { status: 'active' }, user: { id: 1, role: 'admin' } };
  const res = createMockRes();

  await controller.updateStatus(req, res);

  Provider.findById = originalFindById;
  Provider.update = originalUpdate;

  assert.equal(res.statusCode, 422);
  assert.equal(res.body.code, 'PROVIDER_TAX_IDS_REQUIRED');
  assert.ok(Array.isArray(res.body.missing));
});

test('updateStatus allows active when VAT and BCE are set', async () => {
  const originalFindById = Provider.findById;
  const originalUpdate = Provider.update;
  Provider.findById = async () => ({
    id: 9,
    vat_number: 'BE0123456789',
    siret: '0123456789',
    status: 'pending',
  });
  Provider.update = async (id, data) => ({ id: Number(id), ...data, vat_number: 'BE0123456789', siret: '0123456789' });

  const req = { params: { id: '9' }, body: { status: 'active' }, user: { id: 1, role: 'admin' } };
  const res = createMockRes();

  await controller.updateStatus(req, res);

  Provider.findById = originalFindById;
  Provider.update = originalUpdate;

  assert.equal(res.statusCode, 200);
  assert.equal(res.body.status, 'active');
});

test('public provider profile hides phone and insurance certificate', async () => {
  const originalFindById = Provider.findById;
  Provider.findById = async () => ({
    id: 3,
    user_id: 9,
    display_name: 'Awa',
    phone: '0470000000',
    insurance_certificate: '/uploads/assurance.pdf',
  });

  const publicRes = createMockRes();
  await controller.getOne({ params: { id: 3 }, user: null }, publicRes);

  const ownerRes = createMockRes();
  await controller.getOne({ params: { id: 3 }, user: { id: 9, role: 'provider' } }, ownerRes);

  const adminRes = createMockRes();
  await controller.getOne({ params: { id: 3 }, user: { id: 1, role: 'admin' } }, adminRes);

  Provider.findById = originalFindById;

  assert.equal(publicRes.statusCode, 200);
  assert.equal(publicRes.body.display_name, 'Awa');
  assert.equal(publicRes.body.phone, undefined);
  assert.equal(publicRes.body.insurance_certificate, undefined);
  assert.equal(ownerRes.body.phone, '0470000000');
  assert.equal(ownerRes.body.insurance_certificate, '/uploads/assurance.pdf');
  assert.equal(adminRes.body.phone, '0470000000');
});

test('onboarding: bank country and account number are normalized on update', async () => {
  const originalUpdate = Provider.update;
  const originalFindById = Provider.findById;
  let captured = null;
  Provider.findById = async () => ({ id: 10, user_id: 7, structure_type: 'solo', worker_count: 1 });
  Provider.update = async (id, payload) => { captured = payload; return { id, ...payload }; };

  const res = createMockRes();
  await controller.update({
    params: { id: 10 },
    body: { account_country_code: ' be ', international_account_number: 'be68 5390 0754 7034' },
    user: { id: 7, role: 'provider' },
  }, res);

  Provider.update = originalUpdate;
  Provider.findById = originalFindById;

  assert.equal(res.statusCode, 200);
  assert.equal(captured.account_country_code, 'BE');
  assert.equal(captured.international_account_number, 'BE68539007547034');
});

test('onboarding: invalid bank country or account number returns 400', async () => {
  const originalFindById = Provider.findById;
  Provider.findById = async () => ({ id: 10, user_id: 7, structure_type: 'solo', worker_count: 1 });

  const badCountry = createMockRes();
  await controller.update({ params: { id: 10 }, body: { account_country_code: 'BEL' }, user: { id: 7, role: 'provider' } }, badCountry);
  const badNumber = createMockRes();
  await controller.update({ params: { id: 10 }, body: { international_account_number: '12' }, user: { id: 7, role: 'provider' } }, badNumber);

  Provider.findById = originalFindById;

  assert.equal(badCountry.statusCode, 400);
  assert.equal(badNumber.statusCode, 400);
});

test('public provider profile hides the bank account, owner and admin still see it', async () => {
  const originalFindById = Provider.findById;
  Provider.findById = async () => ({
    id: 3, user_id: 9, display_name: 'Awa',
    account_country_code: 'SN', international_account_number: 'SN08SN0100152000048500003035',
  });

  const publicRes = createMockRes();
  await controller.getOne({ params: { id: 3 }, user: null }, publicRes);
  const otherRes = createMockRes();
  await controller.getOne({ params: { id: 3 }, user: { id: 5, role: 'client' } }, otherRes);
  const ownerRes = createMockRes();
  await controller.getOne({ params: { id: 3 }, user: { id: 9, role: 'provider' } }, ownerRes);
  const adminRes = createMockRes();
  await controller.getOne({ params: { id: 3 }, user: { id: 1, role: 'admin' } }, adminRes);

  Provider.findById = originalFindById;

  for (const r of [publicRes, otherRes]) {
    assert.equal(r.body.international_account_number, undefined);
    assert.equal(r.body.account_country_code, undefined);
  }
  assert.equal(ownerRes.body.international_account_number, 'SN08SN0100152000048500003035');
  assert.equal(adminRes.body.account_country_code, 'SN');
});

test('onboarding: le numéro de compte est validé selon le pays, y compris sur mise à jour partielle', async () => {
  const originalUpdate = Provider.update;
  const originalFindById = Provider.findById;
  let captured = null;
  Provider.findById = async () => ({ id: 10, user_id: 7, structure_type: 'solo', worker_count: 1, account_country_code: 'SN', international_account_number: null });
  Provider.update = async (id, payload) => { captured = payload; return { id, ...payload }; };
  const user = { id: 7, role: 'provider' };

  // IBAN belge sur un compte déclaré au Sénégal : refusé
  const wrong = createMockRes();
  await controller.update({ params: { id: 10 }, body: { international_account_number: 'BE68539007547034' }, user }, wrong);
  assert.equal(wrong.statusCode, 400);

  // IBAN sénégalais sur un compte déclaré au Sénégal (pays pris en base) : accepté
  const ok = createMockRes();
  await controller.update({ params: { id: 10 }, body: { international_account_number: 'SN08 SN01 0015 2000 0485 0000 3035' }, user }, ok);
  assert.equal(ok.statusCode, 200);
  assert.equal(captured.account_country_code, 'SN');
  assert.equal(captured.international_account_number, 'SN08SN0100152000048500003035');

  // Nigeria : numéro local de 10 chiffres
  const ng = createMockRes();
  await controller.update({ params: { id: 10 }, body: { account_country_code: 'ng', international_account_number: '0123456789' }, user }, ng);
  assert.equal(ng.statusCode, 200);
  assert.equal(captured.account_country_code, 'NG');

  Provider.update = originalUpdate;
  Provider.findById = originalFindById;
});
