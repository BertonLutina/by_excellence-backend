const router = require('express').Router();
const ctrl = require('../controllers/adminController');
const { authenticate, requireRole } = require('../middleware/auth');
const { requireSuperAdmin, requireAdminPermission } = require('../middleware/adminPermission');

const admin = [authenticate, requireRole('admin')];

// Droits de l'admin connecté (le site masque les pages d'après cette réponse ; le serveur vérifie de toute façon).
router.get('/me/access', admin, ctrl.access);

// Gestion des admins : réservée à Sandrine et Bertrand.
router.get('/', admin, requireSuperAdmin, ctrl.list);
router.post('/', admin, requireSuperAdmin, ctrl.create);
router.put('/:id', admin, requireSuperAdmin, ctrl.update);
router.put('/:id/status', admin, requireSuperAdmin, ctrl.updateStatus);
router.delete('/:id', admin, requireSuperAdmin, ctrl.remove);

// Création / suppression d'un client ou d'un prestataire par un admin qui a la page correspondante.
router.post('/accounts/:role', admin, (req, res, next) => requireAdminPermission(req.params.role === 'provider' ? 'providers' : 'clients')(req, res, next), ctrl.createAccount);
router.delete('/accounts/:role/:id', admin, (req, res, next) => requireAdminPermission(req.params.role === 'provider' ? 'providers' : 'clients')(req, res, next), ctrl.deleteAccount);

module.exports = router;
