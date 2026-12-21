const router = require('express').Router();
const ctrl = require('../controllers/demandeController');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireAdminPermission } = require('../middleware/adminPermission');

router.patch('/:id', authenticate, requireRole('admin'), requireAdminPermission('requests'), ctrl.adminPatch);
router.patch('/:id/providers', authenticate, requireRole('admin'), requireAdminPermission('requests'), ctrl.adminReplaceProviders);
router.patch('/:id/assignments', authenticate, requireRole('admin'), requireAdminPermission('requests'), ctrl.adminAssignParts);
router.post('/:id/forward', authenticate, requireRole('admin'), requireAdminPermission('requests'), ctrl.adminForward);
router.patch('/:id/status', authenticate, requireRole('admin'), requireAdminPermission('requests'), ctrl.adminStatus);

module.exports = router;
