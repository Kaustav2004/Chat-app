import jwt from 'jsonwebtoken';
import User from '../Models/User.js';
import { log } from '../Util/logger.js';

const requireAuth = async (req, res, next) => {
    const reject = (reason, message) => {
        log('warn', 'http.auth.rejected', {
            requestId: req.requestId,
            method: req.method,
            path: req.path,
            reason
        });
        return res.status(401).json({ success: false, message });
    };
    const authorization = req.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : null;

    if (!token) {
        return reject('missing_token', 'Please log in to continue');
    }

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        if (!payload || typeof payload !== 'object' || !payload.id || !payload.email) {
            return reject('invalid_token_payload', 'Invalid login token');
        }

        const user = await User.findById(payload.id).select('_id emailId tokenVersion');
        const tokenVersion = payload.tokenVersion ?? 0;
        if (!user || user.emailId !== payload.email ||
            !Number.isInteger(tokenVersion) || tokenVersion !== (user.tokenVersion ?? 0)) {
            return reject('account_or_token_version_mismatch', 'Your login is no longer valid');
        }

        req.auth = {
            userId: user._id,
            emailId: user.emailId
        };
        return next();
    } catch (error) {
        if (['JsonWebTokenError', 'TokenExpiredError', 'CastError'].includes(error.name)) {
            return reject(error.name === 'TokenExpiredError' ? 'expired_token' : 'invalid_token',
                'Your login has expired. Please log in again');
        }

        return next(error);
    }
};

export default requireAuth;
