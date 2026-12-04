import { Router } from 'express';
import { DeliveryController } from '../controllers/DeliveryController';
import { authenticate, requireRole } from '../middlewares/auth';
import multer from 'multer';

const router = Router();
const deliveryController = new DeliveryController();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 8 * 1024 * 1024 },
});

const staff = [authenticate, requireRole('ADMIN', 'CASHIER')];
const anyone = [authenticate, requireRole('ADMIN', 'CASHIER', 'DRIVER')];

router.post('/deliveries', ...staff, deliveryController.create);
router.get('/deliveries', ...anyone, deliveryController.list);

router.put('/deliveries/:id/start', deliveryController.start);
router.put('/deliveries/:id/finish', deliveryController.finish);
router.post('/deliveries/:id/postpone', deliveryController.postpone);
router.post(
  '/deliveries/:id/driver-cancel',
  upload.single('photo'),
  deliveryController.driverCancel,
);
router.post('/deliveries/:id/track', deliveryController.track);

router.put('/deliveries/:id/cancel', ...staff, deliveryController.cancel);
router.get(
  '/deliveries/:id/tracking',
  authenticate,
  requireRole('ADMIN'),
  deliveryController.tracking,
);
router.get('/deliveries/:id', ...anyone, deliveryController.getById);
router.put('/deliveries/:id', ...staff, deliveryController.update);
router.delete('/deliveries/:id', ...staff, deliveryController.delete);

export default router;
