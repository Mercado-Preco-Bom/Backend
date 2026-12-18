import { Router } from 'express';
import { CustomerController } from '../controllers/ClientController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const customerController = new CustomerController();

const staff = [authenticate, requireRole('ADMIN', 'CASHIER')];
const anyone = [authenticate, requireRole('ADMIN', 'CASHIER', 'DRIVER')];

router.post('/customers', ...staff, customerController.create);
router.get('/customers', ...staff, customerController.list);
router.get('/customers/:id', ...staff, customerController.getById);
router.put('/customers/:id', ...staff, customerController.update);
router.put('/customers/:id/location', ...anyone, customerController.setLocation);
router.delete('/customers/:id', ...staff, customerController.delete);

export default router;
