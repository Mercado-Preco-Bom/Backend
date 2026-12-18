import { Router } from 'express';
import { MarketController } from '../controllers/MarketController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const marketController = new MarketController();

// Rota para listar mercados (Admin vê todos; caixa vê só o próprio mercado)
router.get('/markets', authenticate, requireRole('ADMIN', 'CASHIER'), marketController.list);
// Rota para criar novo mercado (apenas ADMIN)
router.post('/markets', authenticate, requireRole('ADMIN'), marketController.create);
// Rota para atualizar mercado (apenas ADMIN)
router.put('/markets/:id', authenticate, requireRole('ADMIN'), marketController.update);
// Rota para deletar mercado (apenas ADMIN)
router.delete('/markets/:id', authenticate, requireRole('ADMIN'), marketController.delete);

export default router;
