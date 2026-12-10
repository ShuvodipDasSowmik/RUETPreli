const { Router } = require('express');
const healthRoutes = require('./healthRoutes');

const router = Router();

router.use('/health', healthRoutes);
// Register spec resources here, e.g.:
// router.use('/items', require('./itemRoutes'));

module.exports = router;
