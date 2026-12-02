import { Router } from 'express';
import { MarketController } from '../controllers/MarketController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const marketController = new MarketController();

// Admin vê todos; caixa vê só o próprio mercado
router.get('/markets', authenticate, requireRole('ADMIN', 'CASHIER'), marketController.list);
router.post('/markets', authenticate, requireRole('ADMIN'), marketController.create);
router.put('/markets/:id', authenticate, requireRole('ADMIN'), marketController.update);
router.delete('/markets/:id', authenticate, requireRole('ADMIN'), marketController.delete);

export default router;
