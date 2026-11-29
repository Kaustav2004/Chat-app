import jwt from 'jsonwebtoken';
import User from '../Models/User.js';

const requireAuth = async (req, res, next) => {
    const authorization = req.headers.authorization;
    const token = authorization?.startsWith('Bearer ')
        ? authorization.slice('Bearer '.length)
        : null;

    if (!token) {
        return res.status(401).json({
            success: false,
            message: 'Please log in to continue'
        });
    }

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        if (!payload || typeof payload !== 'object' || !payload.id || !payload.email) {
            return res.status(401).json({
                success: false,
                message: 'Invalid login token'
            });
        }

        const user = await User.findById(payload.id).select('_id emailId tokenVersion');
        const tokenVersion = payload.tokenVersion ?? 0;
        if (!user || user.emailId !== payload.email ||
            !Number.isInteger(tokenVersion) || tokenVersion !== (user.tokenVersion ?? 0)) {
            return res.status(401).json({
                success: false,
                message: 'Your login is no longer valid'
            });
        }

        req.auth = {
            userId: user._id,
            emailId: user.emailId
        };
        return next();
    } catch (error) {
        if (['JsonWebTokenError', 'TokenExpiredError', 'CastError'].includes(error.name)) {
            return res.status(401).json({
                success: false,
                message: 'Your login has expired. Please log in again'
            });
        }

        return next(error);
    }
};

export default requireAuth;
