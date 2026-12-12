const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const db = require('../db/db');
const queries = [];
let failing = false;
db.executeSQL = async (sql) => {
  queries.push(String(sql));
  if (failing) throw new Error('TRIGGER command denied');
  return [];
};
const { dropInstallmentCompletionTrigger } = require('../services/startupService');

// Ce trigger remettait la demande « terminée » à chaque modification d'une
// tranche payée (l'enregistrement de la facture, par exemple).
test('le trigger des tranches est retiré au démarrage', async () => {
  await dropInstallmentCompletionTrigger();
  assert.deepEqual(queries, ['DROP TRIGGER IF EXISTS trg_installments_all_paid_complete_request']);
});

test('un refus de la base n’empêche pas le démarrage', async () => {
  failing = true;
  await dropInstallmentCompletionTrigger();
});

test('une base neuve ne le crée plus', () => {
  const schema = fs.readFileSync(path.join(__dirname, '../config/schema.sql'), 'utf8');
  assert.ok(!schema.includes('CREATE TRIGGER trg_installments_all_paid_complete_request'));
});
