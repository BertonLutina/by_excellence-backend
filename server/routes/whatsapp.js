const express = require('express');
const { verify, receive } = require('../controllers/whatsappWebhookController');

const router = express.Router();

router.get('/webhook', verify);
router.post('/webhook', receive);

module.exports = router;
