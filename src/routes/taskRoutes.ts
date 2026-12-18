import { Router } from 'express';
import { TaskController } from '../controllers/TaskController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const taskController = new TaskController();

// Rota para listar tarefas
router.get('/tasks', authenticate, requireRole('ADMIN', 'CASHIER', 'DRIVER'), taskController.list);
// Rota para criar nova tarefa (ADMIN e CAIXA)
router.post('/tasks', authenticate, requireRole('ADMIN', 'CASHIER'), taskController.create);
// Rota para atualizar tarefa (ADMIN e CAIXA)
router.put('/tasks/:id', authenticate, requireRole('ADMIN', 'CASHIER'), taskController.update);
// Rota para iniciar uma tarefa
router.put(
  '/tasks/:id/start',
  authenticate,
  requireRole('ADMIN', 'CASHIER', 'DRIVER'),
  taskController.start,
);
// Rota para concluir uma tarefa
router.put(
  '/tasks/:id/finish',
  authenticate,
  requireRole('ADMIN', 'CASHIER', 'DRIVER'),
  taskController.finish,
);
// Rota para cancelar uma tarefa (ADMIN e CAIXA)
router.put(
  '/tasks/:id/cancel',
  authenticate,
  requireRole('ADMIN', 'CASHIER'),
  taskController.cancel,
);

export default router;
