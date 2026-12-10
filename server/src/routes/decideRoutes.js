const express = require('express');
const { decide } = require('../controllers/decideController');

const router = express.Router();

// Read the body as raw text so invalid JSON can be answered with MALFORMED_JSON ourselves.
router.post('/', express.text({ type: () => true, limit: '1mb' }), decide);

module.exports = router;
