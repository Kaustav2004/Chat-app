import jwt from 'jsonwebtoken';
import User from '../Models/User.js';

const authenticateSocket = async (socket, next) => {
    const token = socket.handshake.auth?.token;
    if (typeof token !== 'string' || !token) {
        return next(new Error('Authentication required'));
    }

    try {
        const payload = jwt.verify(token, process.env.JWT_SECRET);
        if (!payload || typeof payload !== 'object' || !payload.id || !payload.email || !payload.exp) {
            return next(new Error('Invalid authentication token'));
        }

        const user = await User.findById(payload.id).select('_id emailId fullName tokenVersion');
        const tokenVersion = payload.tokenVersion ?? 0;
        if (!user || user.emailId !== payload.email ||
            !Number.isInteger(tokenVersion) || tokenVersion !== (user.tokenVersion ?? 0)) {
            return next(new Error('Invalid authentication token'));
        }

        socket.data.user = {
            id: user._id.toString(),
            emailId: user.emailId,
            fullName: user.fullName,
            tokenVersion,
            expiresAt: payload.exp * 1000
        };
        return next();
    } catch {
        return next(new Error('Invalid authentication token'));
    }
};

export default authenticateSocket;
