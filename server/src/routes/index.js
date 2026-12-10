const { Router } = require('express');
const healthRoutes = require('./healthRoutes');
const decideRoutes = require('./decideRoutes');

const router = Router();

router.use('/health', healthRoutes);
router.use('/decide', decideRoutes);

module.exports = router;
