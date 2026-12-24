import express from 'express';
import cors from 'cors';
import compression from 'compression';
import dotenv from 'dotenv';
import { pathToFileURL } from 'url';
import { testConnection, pool } from './config/database.js';
import routes, { uploadErrorHandler } from './routes/index.js';
import { initializeCronJobs } from './utils/cronJobs.js';
import { initializeStorage } from './utils/initStorage.js';
import { verifyTables } from './utils/verifyTables.js';

dotenv.config();

const PORT = process.env.PORT || 5000;

export const createApp = () => {
  const app = express();

  app.use(cors({
    exposedHeaders: ['X-Total-Count', 'X-Pending-Count', 'X-Approved-Count', 'X-Rejected-Count']
  }));
  app.use(compression());
  app.use(express.json());

  // Request logging middleware
  app.use((req, res, next) => {
    console.log(`📨 ${req.method} ${req.path}`);
    next();
  });

  app.use('/api', routes);
  app.use(uploadErrorHandler);

  console.log('✅ Routes registered');

  app.get('/health', (req, res) => {
    res.json({ status: 'OK', timestamp: new Date().toISOString() });
  });

  return app;
};

export const app = createApp();

export const startServer = async () => {
  try {
    await testConnection();
    await verifyTables();
    initializeStorage();
    initializeCronJobs();
    const server = app.listen(PORT, () => {
      console.log(`🚀 Server running on http://localhost:${PORT}`);
      console.log(`📍 API available at http://localhost:${PORT}/api`);
    });

    process.on('SIGTERM', () => {
      server.close(() => {
        pool.end();
        process.exit(0);
      });
    });

    process.on('SIGINT', () => {
      server.close(() => {
        pool.end();
        process.exit(0);
      });
    });
  } catch (error) {
    console.error('❌ Failed to start server:', error);
    process.exit(1);
  }
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  startServer();
}
