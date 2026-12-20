const router = require('express').Router();
const ctrl = require('../controllers/postController');
const { authenticate, optionalAuth, requireRole } = require('../middleware/auth');
const writeLimit = require('../middleware/postWriteRateLimit');

// Lecture publique (le fil est une vitrine) ; `liked` n'est rempli que si l'appelant est connecté.
router.get('/feed', optionalAuth, ctrl.feed);
router.get('/provider/:providerId', optionalAuth, ctrl.byProvider);
router.get('/:id/comments', optionalAuth, ctrl.comments);

// Écriture : prestataires pour publier, tout compte connecté pour réagir.
router.post('/', authenticate, writeLimit, requireRole('provider'), ctrl.create);
router.put('/:id', authenticate, writeLimit, requireRole('provider', 'admin'), ctrl.update);
router.delete('/comments/:commentId', authenticate, writeLimit, ctrl.removeComment);
router.delete('/:id', authenticate, writeLimit, requireRole('provider', 'admin'), ctrl.remove);
router.post('/:id/like', authenticate, writeLimit, ctrl.like);
router.delete('/:id/like', authenticate, writeLimit, ctrl.unlike);
router.post('/:id/comments', authenticate, writeLimit, ctrl.addComment);

module.exports = router;
