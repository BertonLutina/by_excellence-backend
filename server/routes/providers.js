const router = require('express').Router();
const createEntityRouter = require('./createEntityRouter');
const ctrl = require('../controllers/providerController');
const partnershipCtrl = require('../controllers/providerPartnershipController');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireAdminPermission } = require('../middleware/adminPermission');

// Public discovery search — registered before the entity catch-all so "/search"
// isn't matched as "/:id".
router.get('/search', ctrl.search);
router.get('/:id/partnerships', partnershipCtrl.listPublicForProvider);

router.post('/remind-profile', authenticate, requireRole('admin'), requireAdminPermission('providers'), ctrl.remindProfileBulk);
router.post('/:id/remind-profile', authenticate, requireRole('admin'), requireAdminPermission('providers'), ctrl.remindProfile);

router.use('/', createEntityRouter(ctrl, { publicGet: true }));
router.put('/:id/status', authenticate, requireRole('admin'), requireAdminPermission('providers'), ctrl.updateStatus);
router.put('/:id/verified', authenticate, requireRole('admin'), requireAdminPermission('providers'), ctrl.updateVerified);
router.post('/:id/remind-vat', authenticate, requireRole('admin'), requireAdminPermission('providers'), ctrl.remindVat);

module.exports = router;
