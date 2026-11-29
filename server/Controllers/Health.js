import mongoose from 'mongoose';

export const healthCheck = async (_req, res) => {
    try {
        const database = mongoose.connection.db;
        if (!database) {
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
        console.error('Health check failed:', error);
        return res.status(503).json({
            status: 'unhealthy',
            database: 'unavailable'
        });
    }
};
