import mongoose from 'mongoose';
import { log, logError } from '../Util/logger.js';

export const healthCheck = async (req, res) => {
    try {
        const database = mongoose.connection.db;
        if (!database) {
            log('warn', 'health.database_unavailable', { requestId: req.requestId });
            return res.status(503).json({
                status: 'unhealthy',
                database: 'unavailable'
            });
        }

        await database.command({ ping: 1 });
        return res.status(200).json({
            status: 'ok',
            database: 'connected'
        });
    } catch (error) {
        logError('health.database_ping_failed', error, { requestId: req.requestId });
        return res.status(503).json({
            status: 'unhealthy',
            database: 'unavailable'
        });
    }
};
