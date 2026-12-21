const express = require('express');
const router = express.Router();
const { getContactInfo, postContact } = require('../controllers/contactController');
const { getPublicConfig } = require('../controllers/publicConfigController');
const { track } = require('../controllers/analyticsController');
const trackLimit = require('../middleware/trackRateLimit');

router.get('/contact-info', getContactInfo);
router.post('/contact', postContact);
router.get('/config', getPublicConfig);
router.post('/track', trackLimit, track);

module.exports = router;
