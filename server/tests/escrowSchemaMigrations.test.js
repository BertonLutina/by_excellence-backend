const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

// Base vierge : aucune colonne n'existe encore. À patcher avant de charger le
// service, qui capture executeSQL et getStripe au chargement.
const db = require('../db/db');
const statements = [];
db.executeSQL = async (sql, params = []) => {
  statements.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
  return [];
};
require('../utils/stripeClient').getStripe = () => null;

const { runStartupTasks } = require('../services/startupService');
const Payment = require('../models/Payment');
const Dispute = require('../models/Dispute');

const schema = fs.readFileSync(path.join(__dirname, '../config/schema.sql'), 'utf8');

function schemaTable(name) {
  const match = schema.match(new RegExp(`CREATE TABLE ${name} \\(([\\s\\S]*?)\\n\\) ENGINE`));
  return match ? match[1] : '';
}

test('le démarrage ajoute les colonnes de séquestre et crée la table des litiges', async () => {
  await runStartupTasks();

  for (const column of ['escrow_status', 'auto_release_at']) {
    assert.ok(
      statements.some((s) => s.sql.startsWith(`ALTER TABLE \`payments\` ADD COLUMN ${column} `)),
      `payments.${column} n'est pas migrée`
    );
  }

  const disputes = statements.find((s) => s.sql.startsWith('CREATE TABLE IF NOT EXISTS `disputes`'));
  assert.ok(disputes, 'la table disputes n\'est pas créée');
  for (const column of new Dispute().columns) {
    assert.ok(disputes.sql.includes(`\`${column}\``), `disputes.${column} manque`);
  }
});

test('schema.sql déclare toutes les colonnes écrites pour un paiement et un litige', () => {
  const declared = (table) =>
    new Set(schemaTable(table).split('\n').map((line) => line.trim().split(/\s+/)[0]));

  // due_date est ajoutée au démarrage depuis l'origine, pas via schema.sql.
  const payments = declared('payments');
  const missingPayments = new Payment().columns.filter((c) => c !== 'due_date' && !payments.has(c));
  assert.deepEqual(missingPayments, []);

  const disputes = declared('disputes');
  assert.deepEqual(new Dispute().columns.filter((c) => !disputes.has(c)), []);
});
