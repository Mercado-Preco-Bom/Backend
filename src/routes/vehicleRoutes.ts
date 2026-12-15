import { Router } from 'express';
import { VehicleController } from '../controllers/VehicleController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const vehicleController = new VehicleController();

router.get('/vehicles', authenticate, vehicleController.list);
router.post('/vehicles', authenticate, requireRole('ADMIN'), vehicleController.create);
router.put('/vehicles/:id', authenticate, requireRole('ADMIN'), vehicleController.update);
router.delete('/vehicles/:id', authenticate, requireRole('ADMIN'), vehicleController.delete);

export default router;
