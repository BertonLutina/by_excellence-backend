const router = require('express').Router();
const { authenticate, requireRole } = require('../middleware/auth');
const { requireAdminPermission } = require('../middleware/adminPermission');
const ctrl = require('../controllers/providerPayoutController');

const admin = [authenticate, requireRole('admin'), requireAdminPermission('payouts')];

router.get('/queue', admin, ctrl.queue);
router.get('/', admin, ctrl.list);
router.post('/', admin, ctrl.create);
router.post('/:id/paid', admin, ctrl.markPaid);

module.exports = router;
