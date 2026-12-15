import { Router } from 'express';
import { CustomerController } from '../controllers/ClientController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const customerController = new CustomerController();

const staff = [authenticate, requireRole('ADMIN', 'CASHIER')];

// Rota para criar novo cliente
router.post('/customers', ...staff, customerController.create);
// Rota para listar clientes
router.get('/customers', ...staff, customerController.list);
// Rota para Listar clientes por ID
router.get('/customers/:id', ...staff, customerController.getById);
// Rota para Atualizar clientes
router.put('/customers/:id', ...staff, customerController.update);
// Motorista marca a localização exata do cliente (sítio etc.)
router.put('/customers/:id/location', customerController.setLocation);
// Rota para deletar Clientes
router.delete('/customers/:id', ...staff, customerController.delete);

export default router;
