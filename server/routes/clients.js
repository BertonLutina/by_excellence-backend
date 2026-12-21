const router = require('express').Router();
const ctrl = require('../controllers/clientController');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireAdminPermission } = require('../middleware/adminPermission');

router.get('/', authenticate, requireRole('admin'), requireAdminPermission('clients'), ctrl.list);
router.get('/:id', authenticate, requireRole('admin'), requireAdminPermission('clients'), ctrl.getOne);
router.put('/:id/status', authenticate, requireRole('admin'), requireAdminPermission('clients'), ctrl.updateStatus);
router.get('/:id/demandes', authenticate, requireRole('admin'), requireAdminPermission('clients'), ctrl.listDemandes);

module.exports = router;
