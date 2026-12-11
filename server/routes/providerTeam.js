const express = require('express');
const { authenticate, requireRole } = require('../middleware/auth');
const ctrl = require('../controllers/providerTeamController');

const router = express.Router();

router.get('/settings', authenticate, requireRole('provider', 'admin'), ctrl.getSettings);
router.put('/settings', authenticate, requireRole('provider', 'admin'), ctrl.updateSettings);
router.get('/', authenticate, requireRole('provider', 'admin'), ctrl.list);
router.post('/', authenticate, requireRole('provider', 'admin'), ctrl.create);
router.put('/:id/restore', authenticate, requireRole('provider', 'admin'), ctrl.restore);
router.put('/:id', authenticate, requireRole('provider', 'admin'), ctrl.update);
router.delete('/:id', authenticate, requireRole('provider', 'admin'), ctrl.archive);

module.exports = router;
