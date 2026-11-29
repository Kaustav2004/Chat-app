import mongoose from "mongoose";
import dotenv from "dotenv";
import { ServerApiVersion } from "mongodb";
import { log, logError } from '../Util/logger.js';
dotenv.config();

const dbConnect = async () => {
  mongoose.connection.on('error', (error) => {
    logError('database.connection_error', error);
  });
  mongoose.connection.on('disconnected', () => {
    log('warn', 'database.disconnected');
  });
  mongoose.connection.on('reconnected', () => {
    log('info', 'database.reconnected');
  });

  try {
    await mongoose.connect(process.env.DB_URL, {
      ssl:true,
      serverApi: {
        version: ServerApiVersion.v1
      }
    });
    log('info', 'database.connected');
  } catch (error) {
    logError('database.connection_failed', error);
    process.exit(1);
  }
};

export default dbConnect;