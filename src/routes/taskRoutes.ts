import { Router } from 'express';
import { TaskController } from '../controllers/TaskController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const taskController = new TaskController();

router.get('/tasks', authenticate, requireRole('ADMIN', 'CASHIER', 'DRIVER'), taskController.list);
router.post('/tasks', authenticate, requireRole('ADMIN', 'CASHIER'), taskController.create);
router.put('/tasks/:id', authenticate, requireRole('ADMIN', 'CASHIER'), taskController.update);
router.put(
  '/tasks/:id/start',
  authenticate,
  requireRole('ADMIN', 'CASHIER', 'DRIVER'),
  taskController.start,
);
router.put(
  '/tasks/:id/finish',
  authenticate,
  requireRole('ADMIN', 'CASHIER', 'DRIVER'),
  taskController.finish,
);
router.put(
  '/tasks/:id/cancel',
  authenticate,
  requireRole('ADMIN', 'CASHIER'),
  taskController.cancel,
);

export default router;
