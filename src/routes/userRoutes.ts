import { NextFunction, Request, Response, Router } from 'express';
import { prisma } from '../lib/prisma';
import { UserController } from '../controllers/UserController';
import { authenticate, requireRole } from '../middlewares/auth';

const router = Router();
const userController = new UserController();

async function adminOrFirstUser(req: Request, res: Response, next: NextFunction) {
  try {
    if ((await prisma.user.count()) === 0) return next();
  } catch (error) {
    console.error(error);
    return res.status(500).json({ error: 'Erro ao validar o cadastro.' });
  }
  return authenticate(req, res, (err?: unknown) => {
    if (err) return next(err);
    return requireRole('ADMIN')(req, res, next);
  });
}

router.post('/login', userController.login);
router.post('/', adminOrFirstUser, userController.create);
router.get('/', authenticate, requireRole('ADMIN', 'CASHIER'), userController.list);
router.get('/:id', authenticate, userController.getById);
router.put(
  '/:id/location',
  authenticate,
  requireRole('ADMIN', 'DRIVER'),
  userController.updateLocation,
);
router.post(
  '/:id/arrived-at-base',
  authenticate,
  requireRole('ADMIN', 'DRIVER'),
  userController.arrivedAtBase,
);
router.put(
  '/:id/disconnect',
  authenticate,
  requireRole('ADMIN', 'DRIVER'),
  userController.disconnectDriver,
);
router.put('/:id', authenticate, requireRole('ADMIN'), userController.update);
router.delete('/:id', authenticate, requireRole('ADMIN'), userController.delete);

export default router;
