import { Router } from 'express';
import { AdminController } from '../controllers/AdminController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const adminController = new AdminController();

// Rota para buscar os dados do dashboard administrativo (TELA ADMIN)
router.get('/admin/dashboard', authenticate, requireRole('ADMIN'), adminController.getDashboard);
// Rota para consultar o histórico geral (TELA ADMIN)
router.get('/admin/history', authenticate, requireRole('ADMIN'), adminController.getHistory);

export default router;
