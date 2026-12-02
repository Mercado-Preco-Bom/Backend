import express from 'express';
import cors from 'cors';
import userRoutes from './routes/userRoutes';
import costumerRoutes from './routes/clientRoutes';
import deliveryRoutes from './routes/deliveryRoutes';
import adminRoutes from './routes/adminRoutes';
import marketRoutes from './routes/marketRoutes';
import { ensureDefaultMarket } from './utils/bootstrap';

const app = express();

app.use(cors());
app.use(express.json());

app.get('/api/ping', (req, res) => {
  res.status(200).json({ status: 'ok', message: 'Servidor PreçoBom acordado!' });
});

// Routes do sistema
app.use('/api/users', userRoutes);
app.use('/api', costumerRoutes);
app.use('/api', deliveryRoutes);
app.use('/api', adminRoutes);
app.use('/api', marketRoutes);

const PORT = process.env.PORT || 3333;

async function start() {
  try {
    await ensureDefaultMarket();
  } catch (error) {
    console.error('Erro ao preparar o mercado padrão:', error);
  }

  app.listen(PORT, () => {
    console.log(`🚀 O servidor está rodando na porta:  ${PORT}!`);
  });
}

start();
