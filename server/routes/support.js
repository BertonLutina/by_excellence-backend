const express = require('express');
const { authenticate, optionalAuth, requireRole } = require('../middleware/auth');
const { requireAdminPermission } = require('../middleware/adminPermission');
const {
  openThread,
  getMine,
  postMine,
  listThreads,
  threadMessages,
  adminReply,
  closeThread,
} = require('../controllers/supportChatController');

const router = express.Router();

router.post('/threads', optionalAuth, openThread);
router.get('/threads/mine', getMine);
router.post('/threads/mine/messages', optionalAuth, postMine);

router.get('/threads', authenticate, requireRole('admin'), requireAdminPermission('support'), listThreads);
router.get('/threads/:id/messages', authenticate, requireRole('admin'), requireAdminPermission('support'), threadMessages);
router.post('/threads/:id/messages', authenticate, requireRole('admin'), requireAdminPermission('support'), adminReply);
router.post('/threads/:id/close', authenticate, requireRole('admin'), requireAdminPermission('support'), closeThread);

module.exports = router;
