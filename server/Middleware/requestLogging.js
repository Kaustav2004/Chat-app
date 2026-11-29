import { randomUUID } from 'node:crypto';
import { log, logError } from '../Util/logger.js';

const requestIdPattern = /^[a-zA-Z0-9._-]{1,100}$/;

export const normalizeRequestId = (requestId) =>
    typeof requestId === 'string' && requestIdPattern.test(requestId)
        ? requestId
        : randomUUID();

export const requestLogging = (req, res, next) => {
    req.requestId = normalizeRequestId(req.get('x-request-id'));
    req.startedAt = process.hrtime.bigint();
    res.setHeader('X-Request-Id', req.requestId);

    res.on('finish', () => {
        const durationMs = Number(process.hrtime.bigint() - req.startedAt) / 1e6;
        const fields = {
            requestId: req.requestId,
            method: req.method,
            path: req.path,
            statusCode: res.statusCode,
            durationMs: Math.round(durationMs * 100) / 100
        };
        if (req.path === '/healthz' && res.statusCode < 400) return;
        if (res.statusCode >= 500) log('error', 'http.request.completed', fields);
        else if (res.statusCode >= 400) log('warn', 'http.request.completed', fields);
        else log('info', 'http.request.completed', fields);
    });

    next();
};

export const httpErrorHandler = (error, req, res, next) => {
    if (res.headersSent) return next(error);
    logError('http.request.unhandled_error', error, {
        requestId: req.requestId,
        method: req.method,
        path: req.path
    });
    return res.status(500).json({
        success: false,
        message: 'An unexpected server error occurred',
        requestId: req.requestId
    });
};
