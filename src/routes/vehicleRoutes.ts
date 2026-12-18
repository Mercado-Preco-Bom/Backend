import { Router } from 'express';
import { VehicleController } from '../controllers/VehicleController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const vehicleController = new VehicleController();

// Rota para listar veículos
router.get('/vehicles', authenticate, vehicleController.list);
// Rota para criar novo veículo
router.post('/vehicles', authenticate, requireRole('ADMIN'), vehicleController.create);
// Rota para atualizar veículo
router.put('/vehicles/:id', authenticate, requireRole('ADMIN'), vehicleController.update);
// Rota para deletar veículo
router.delete('/vehicles/:id', authenticate, requireRole('ADMIN'), vehicleController.delete);

export default router;
