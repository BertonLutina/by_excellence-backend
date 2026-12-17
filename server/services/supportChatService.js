const { executeSQL } = require('../db/db');
const {
  newVisitorToken,
  parseVisitorToken,
} = require('../utils/supportChat');

function publicMessage(row) {
  return {
    id: row.id,
    sender_role: row.sender_role,
    body: row.body,
    channel: row.channel,
    created_at: row.created_at,
  };
}

async function messagesFor(threadId) {
  const rows = await executeSQL(
    `SELECT id, sender_role, body, channel, created_at
     FROM support_messages WHERE thread_id = ? ORDER BY id DESC LIMIT 200`,
    [threadId]
  );
  return (rows || []).reverse().map(publicMessage);
}

async function findByToken(token) {
  const parsed = parseVisitorToken(token);
  if (!parsed) return null;
  const rows = await executeSQL(
    'SELECT * FROM support_threads WHERE visitor_token = ? LIMIT 1',
    [parsed]
  );
  return rows?.[0] || null;
}

async function findById(id) {
  const rows = await executeSQL('SELECT * FROM support_threads WHERE id = ? LIMIT 1', [id]);
  return rows?.[0] || null;
}

async function openOrResume({ token, sourcePage, visitorName, visitorPhone, clientUserId }) {
  const existing = token ? await findByToken(token) : null;
  if (existing) {
    await executeSQL(
      `UPDATE support_threads
       SET visitor_name = COALESCE(?, visitor_name),
           visitor_phone = COALESCE(?, visitor_phone),
           source_page = ?,
           client_user_id = COALESCE(client_user_id, ?)
       WHERE id = ?`,
      [visitorName, visitorPhone, sourcePage, clientUserId, existing.id]
    );
    return findById(existing.id);
  }

  const visitorToken = newVisitorToken();
  const result = await executeSQL(
    `INSERT INTO support_threads
      (visitor_token, client_user_id, visitor_name, visitor_phone, source_page, status, channel)
     VALUES (?, ?, ?, ?, ?, 'open', 'web')`,
    [visitorToken, clientUserId, visitorName, visitorPhone, sourcePage]
  );
  return findById(result.insertId);
}

async function addMessage({ threadId, senderRole, senderUserId, body, channel, externalId }) {
  await executeSQL(
    `INSERT INTO support_messages (thread_id, sender_role, sender_user_id, body, channel, external_id)
     VALUES (?, ?, ?, ?, ?, ?)`,
    [threadId, senderRole, senderUserId, body, channel, externalId]
  );
  await executeSQL(
    `UPDATE support_threads
     SET last_message_at = CURRENT_TIMESTAMP, status = 'open'
     WHERE id = ?`,
    [threadId]
  );
}

async function listThreads() {
  return executeSQL(
    `SELECT t.id, t.visitor_name, t.visitor_phone, t.source_page, t.status, t.channel,
            t.last_message_at, t.created_at,
            (SELECT sender_role FROM support_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_sender,
            (SELECT body FROM support_messages m WHERE m.thread_id = t.id ORDER BY m.id DESC LIMIT 1) AS last_body
     FROM support_threads t
     ORDER BY COALESCE(t.last_message_at, t.created_at) DESC
     LIMIT 100`
  );
}

async function closeThread(id) {
  await executeSQL(`UPDATE support_threads SET status = 'closed' WHERE id = ?`, [id]);
  return findById(id);
}

async function recordWhatsappInbound({ waId, name, body, externalId }) {
  const phone = waId ? `+${String(waId).replace(/[^\d]/g, '')}` : null;
  const rows = await executeSQL(
    `SELECT * FROM support_threads
     WHERE whatsapp_wa_id = ? OR (visitor_phone IS NOT NULL AND visitor_phone = ?)
     ORDER BY id DESC LIMIT 1`,
    [waId, phone]
  );
  let thread = rows?.[0];
  if (!thread) {
    const visitorToken = newVisitorToken();
    const result = await executeSQL(
      `INSERT INTO support_threads
        (visitor_token, visitor_name, visitor_phone, whatsapp_wa_id, source_page, status, channel)
       VALUES (?, ?, ?, ?, 'home', 'open', 'whatsapp')`,
      [visitorToken, name, phone, waId]
    );
    thread = await findById(result.insertId);
  } else if (!thread.whatsapp_wa_id) {
    await executeSQL(
      'UPDATE support_threads SET whatsapp_wa_id = ?, visitor_phone = COALESCE(visitor_phone, ?) WHERE id = ?',
      [waId, phone, thread.id]
    );
  }
  try {
    await addMessage({
      threadId: thread.id,
      senderRole: 'visitor',
      senderUserId: null,
      body,
      channel: 'whatsapp',
      externalId,
    });
  } catch (err) {
    if (err?.code !== 'ER_DUP_ENTRY') throw err;
  }
  return thread;
}

module.exports = {
  publicMessage,
  messagesFor,
  findByToken,
  findById,
  openOrResume,
  addMessage,
  listThreads,
  closeThread,
  recordWhatsappInbound,
};
