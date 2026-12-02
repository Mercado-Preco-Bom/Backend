// Importa o construtor de rotas do Express e a classe de controle de usuários
import { NextFunction, Request, Response, Router } from 'express';
import { PrismaClient } from '@prisma/client';
import { UserController } from '../controllers/UserController';
import { authenticate, requireRole } from '../middlewares/auth';

const prisma = new PrismaClient();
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

// Rota POST para realizar o login de usuários no sistema (web e mobile)
router.post('/login', userController.login);

// Rota POST para cadastrar/criar um novo usuário no banco de dados
router.post('/', adminOrFirstUser, userController.create);

// Rota GET para listar usuários (admin: todos; caixa: só os motoristas)
router.get('/', authenticate, requireRole('ADMIN', 'CASHIER'), userController.list);

// Rota GET dinâmica para buscar os dados de um usuário específico pelo ID
router.get('/:id', authenticate, userController.getById);

// Rota PUT para atualizar a geolocalização em tempo real enviada pelo aplicativo do motorista
router.put('/:id/location', userController.updateLocation);

// Rota POST disparada pela Cerca Virtual (mantida por compatibilidade com apps antigos)
router.post('/:id/arrived-at-base', userController.arrivedAtBase);

// Rota PUT para registrar a desconexão ou encerramento de sessão do motorista
router.put('/:id/disconnect', userController.disconnectDriver);

// Rota PUT para atualizar informações cadastrais de um usuário específico pelo ID
router.put('/:id', authenticate, requireRole('ADMIN'), userController.update);

// Rota DELETE para remover um usuário do banco de dados pelo ID
router.delete('/:id', authenticate, requireRole('ADMIN'), userController.delete);

// Exporta o roteador configurado para ser utilizado no arquivo principal do servidor
export default router;
