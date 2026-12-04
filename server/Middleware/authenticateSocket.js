import jwt from 'jsonwebtoken';
import User from '../Models/User.js';
import { normalizeRequestId } from './requestLogging.js';
import { log } from '../Util/logger.js';

const createAuthError = (code, message) => {
    const error = new Error(message);
    error.data = { code };
    return error;
};

const authenticateSocket = async (socket, next) => {
    socket.data.requestId = normalizeRequestId(socket.handshake.auth?.requestId);
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token) {
        log('warn', 'socket.auth.rejected', {
            requestId: socket.data.requestId,
            reason: 'missing_token'
        });
        return next(createAuthError('SESSION_INVALID', 'Authentication required'));
    }

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        if (!payload || typeof payload !== 'object' || !payload.id || !payload.email || !payload.exp) {
            log('warn', 'socket.auth.rejected', {
                requestId: socket.data.requestId,
                reason: 'invalid_token_payload'
            });
            return next(createAuthError('SESSION_INVALID', 'Invalid authentication token'));
        }

        const user = await User.findById(payload.id).select('_id emailId fullName tokenVersion');
        const tokenVersion = payload.tokenVersion ?? 0;
        if (!user || user.emailId !== payload.email ||
            !Number.isInteger(tokenVersion) || tokenVersion !== (user.tokenVersion ?? 0)) {
            log('warn', 'socket.auth.rejected', {
                requestId: socket.data.requestId,
                reason: 'account_or_token_version_mismatch'
            });
            return next(createAuthError('SESSION_INVALID', 'Invalid authentication token'));
        }

        socket.data.user = {
            id: user._id.toString(),
            emailId: user.emailId,
            fullName: user.fullName,
            tokenVersion,
            expiresAt: payload.exp * 1000
        };
        return next();
    } catch (error) {
        log('warn', 'socket.auth.rejected', {
            requestId: socket.data.requestId,
            reason: error.name === 'TokenExpiredError' ? 'expired_token' : 'token_verification_failed'
        });
        return next(createAuthError(
            error.name === 'TokenExpiredError' ? 'SESSION_EXPIRED' : 'SESSION_INVALID',
            'Invalid authentication token'
        ));
    }
};

export default authenticateSocket;
