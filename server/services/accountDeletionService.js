'use strict';

/**
 * Suppression de compte demandée par l'utilisateur (exigence des magasins d'applications).
 *
 * On anonymise au lieu de supprimer les lignes : paiements, offres, avis et factures
 * restent liés à des demandes (obligations comptables, litiges, contreparties).
 * Le compte ne peut plus se connecter, l'email est libéré et les données
 * personnelles sont effacées.
 *
 * Refusé tant qu'une mission engage de l'argent ou une date (acceptée, payée, confirmée).
 */

const crypto = require('crypto');
const bcrypt = require('bcryptjs');
const db = require('../db/db');
const { ownedRequestSql } = require('../utils/requestClient');

const COMMITTED = ['offer_accepted', 'deposit_paid', 'date_confirmed', 'final_payment_pending'];
const PENDING_CLIENT = ['request_sent', 'in_review', 'offer_preparation', 'offer_sent'];

const ph = (list) => list.map(() => '?').join(',');
const rows = (r) => (Array.isArray(r) ? r : []);

/** Nombre de missions engagées (argent ou date) pour cet utilisateur, selon son rôle. */
async function committedMissions({ userId, role, providerId }) {
  if (role === 'provider') {
    if (!providerId) return 0;
    const r = rows(await db.executeSQL(`SELECT COUNT(*) AS n FROM service_requests WHERE provider_id = ? AND status IN (${ph(COMMITTED)})`, [providerId, ...COMMITTED]));
    return Number(r[0]?.n || 0);
  }
  const r = rows(await db.executeSQL(`SELECT COUNT(*) AS n FROM service_requests r WHERE ${ownedRequestSql('r')} AND r.status IN (${ph(COMMITTED)})`, [userId, ...COMMITTED]));
  return Number(r[0]?.n || 0);
}

/** Anonymise le compte. À n'appeler qu'après avoir vérifié le mot de passe et l'absence de mission engagée. */
async function anonymize({ userId, role }) {
  const placeholderEmail = `deleted-${userId}-${crypto.randomBytes(4).toString('hex')}@deleted.invalid`;
  const unusableHash = await bcrypt.hash(crypto.randomBytes(32).toString('hex'), 10);

  if (role === 'client') {
    // Les demandes encore ouvertes (sans engagement) sont annulées.
    await db.executeSQL(`UPDATE service_requests r SET r.status = 'cancelled' WHERE ${ownedRequestSql('r')} AND r.status IN (${ph(PENDING_CLIENT)})`, [userId, ...PENDING_CLIENT]);
    await db.executeSQL("UPDATE clients SET full_name = 'Compte supprimé', phone = NULL, status = 'inactive' WHERE user_id = ?", [userId]);
  }
  if (role === 'provider') {
    await db.executeSQL("UPDATE providers SET status = 'inactive' WHERE user_id = ?", [userId]);
  }

  await db.executeSQL(
    `UPDATE users SET email = ?, full_name = 'Compte supprimé', password_hash = ?, is_email_verified = 0,
       verification_token = NULL, verification_token_expires = NULL, reset_token = NULL, reset_token_expires = NULL
     WHERE id = ?`,
    [placeholderEmail, unusableHash, userId],
  );
  // Données annexes : sans objet une fois le compte fermé (échecs ignorés, tables facultatives).
  await db.executeSQL('DELETE FROM notifications WHERE user_id = ?', [userId]).catch(() => {});
  await db.executeSQL('DELETE FROM user_interests WHERE user_id = ?', [userId]).catch(() => {});
}

module.exports = { committedMissions, anonymize, COMMITTED };
