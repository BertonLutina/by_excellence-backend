const router = require('express').Router();
const ctrl = require('../controllers/userController');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireAdminPermission } = require('../middleware/adminPermission');

// Liste réservée admin : un compte client pouvait lire l'annuaire complet
// (e-mails et rôles, y compris les admins).
router.get('/', authenticate, requireRole('admin'), requireAdminPermission('clients'), ctrl.list);
router.get('/:id', authenticate, ctrl.getOne);
router.put('/:id', authenticate, ctrl.update);
router.delete('/:id', authenticate, ctrl.remove);

module.exports = router;
