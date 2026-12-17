const { NOTIFY_DEFAULT_DIAL_CODE } = require('../../constants/constant');
const {
  parseVisitorToken,
  parseSourcePage,
  parseMessageBody,
  parseVisitorName,
  parseVisitorPhone,
} = require('../utils/supportChat');
const chat = require('../services/supportChatService');

function visitorView(thread, messages) {
  return {
    visitor_token: thread.visitor_token,
    status: thread.status,
    messages,
  };
}

async function openThread(req, res) {
  try {
    const sourcePage = parseSourcePage(req.body?.source_page);
    if (!sourcePage) return res.status(400).json({ error: 'Invalid page' });
    const phone = parseVisitorPhone(req.body?.visitor_phone, NOTIFY_DEFAULT_DIAL_CODE);
    if (phone.error) return res.status(400).json({ error: 'Invalid phone' });
    const clientUserId = req.user?.role === 'client' ? req.user.id : null;
    const thread = await chat.openOrResume({
      token: parseVisitorToken(req.body?.visitor_token),
      sourcePage,
      visitorName: parseVisitorName(req.body?.visitor_name),
      visitorPhone: phone.phone,
      clientUserId,
    });
    const messages = await chat.messagesFor(thread.id);
    res.json(visitorView(thread, messages));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function getMine(req, res) {
  try {
    const token = parseVisitorToken(req.query?.token);
    if (!token) return res.status(400).json({ error: 'Invalid token' });
    const thread = await chat.findByToken(token);
    if (!thread) return res.status(404).json({ error: 'Not found' });
    const messages = await chat.messagesFor(thread.id);
    res.json(visitorView(thread, messages));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function postMine(req, res) {
  try {
    const token = parseVisitorToken(req.body?.visitor_token);
    if (!token) return res.status(400).json({ error: 'Invalid token' });
    const body = parseMessageBody(req.body?.body);
    if (!body) return res.status(400).json({ error: 'Empty message' });
    const thread = await chat.findByToken(token);
    if (!thread) return res.status(404).json({ error: 'Not found' });
    if (thread.status === 'closed') return res.status(409).json({ error: 'Thread closed' });
    await chat.addMessage({
      threadId: thread.id,
      senderRole: 'visitor',
      senderUserId: req.user?.role === 'client' ? req.user.id : null,
      body,
      channel: 'web',
      externalId: null,
    });
    const messages = await chat.messagesFor(thread.id);
    res.status(201).json(visitorView({ ...thread, status: 'open' }, messages));
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function listThreads(_req, res) {
  try {
    const threads = await chat.listThreads();
    res.json(threads || []);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function threadMessages(req, res) {
  try {
    const thread = await chat.findById(req.params.id);
    if (!thread) return res.status(404).json({ error: 'Not found' });
    const messages = await chat.messagesFor(thread.id);
    res.json({
      thread: {
        id: thread.id,
        visitor_name: thread.visitor_name,
        visitor_phone: thread.visitor_phone,
        source_page: thread.source_page,
        status: thread.status,
        channel: thread.channel,
        last_message_at: thread.last_message_at,
        created_at: thread.created_at,
      },
      messages,
    });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function adminReply(req, res) {
  try {
    const thread = await chat.findById(req.params.id);
    if (!thread) return res.status(404).json({ error: 'Not found' });
    const body = parseMessageBody(req.body?.body);
    if (!body) return res.status(400).json({ error: 'Empty message' });
    await chat.addMessage({
      threadId: thread.id,
      senderRole: 'admin',
      senderUserId: req.user.id,
      body,
      channel: 'web',
      externalId: null,
    });
    const messages = await chat.messagesFor(thread.id);
    res.status(201).json({ messages });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

async function closeThread(req, res) {
  try {
    const thread = await chat.findById(req.params.id);
    if (!thread) return res.status(404).json({ error: 'Not found' });
    const updated = await chat.closeThread(thread.id);
    res.json({ status: updated.status });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
}

module.exports = {
  openThread,
  getMine,
  postMine,
  listThreads,
  threadMessages,
  adminReply,
  closeThread,
};
