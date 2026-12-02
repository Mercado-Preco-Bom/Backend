import { Router } from 'express';
import { AdminController } from '../controllers/AdminController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const adminController = new AdminController();

router.get('/admin/dashboard', authenticate, requireRole('ADMIN'), adminController.getDashboard);
router.get('/admin/history', authenticate, requireRole('ADMIN'), adminController.getHistory);

export default router;
