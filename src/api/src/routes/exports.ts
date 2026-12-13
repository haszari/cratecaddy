import { Router } from 'express';
import { exportController } from '../controllers/exportController.js';

const router = Router();

router.get('/status', (req, res) => exportController.status(req, res));
router.post('/start', (req, res) => exportController.start(req, res));
router.post('/stop', (req, res) => exportController.stop(req, res));
router.get('/pending', (req, res) => exportController.pending(req, res));
router.get('/sessions', (req, res) => exportController.sessions(req, res));
router.get('/sessions/:id', (req, res) => exportController.session(req, res));

export default router;
