import express from 'express';
import cors from 'cors';
import compression from 'compression';
import userRoutes from './routes/userRoutes';
import costumerRoutes from './routes/clientRoutes';
import deliveryRoutes from './routes/deliveryRoutes';
import adminRoutes from './routes/adminRoutes';
import marketRoutes from './routes/marketRoutes';
import { ensureDefaultMarket } from './utils/bootstrap';
import { startTrackPointCleanupJob } from './utils/trackCleanup';
import vehicleRoutes from './routes/vehicleRoutes';
import taskRoutes from './routes/taskRoutes';

const app = express();

app.use(
  cors({
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization'],
    maxAge: 86400,
  }),
);
app.use(compression());
app.use(express.json());

app.get('/', (req, res) => {
  res.status(200).json({ status: 'ok', message: 'API PreçoBom online!' });
});

app.get('/api/ping', (req, res) => {
  res.status(200).json({ status: 'ok', message: 'Servidor PreçoBom acordado!' });
});

app.use('/api/users', userRoutes);
app.use('/api', costumerRoutes);
app.use('/api', deliveryRoutes);
app.use('/api', adminRoutes);
app.use('/api', marketRoutes);
app.use('/api', vehicleRoutes);
app.use('/api', taskRoutes);

const PORT = Number(process.env.PORT) || 3333;

app.listen(PORT, '0.0.0.0', () => {
  console.log(`🚀 O servidor está rodando na porta: ${PORT}!`);
  ensureDefaultMarket().catch((error) => {
    console.error('Erro ao preparar o mercado padrão:', error);
  });
  startTrackPointCleanupJob();
});
