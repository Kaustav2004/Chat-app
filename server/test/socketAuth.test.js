import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import jwt from 'jsonwebtoken';
import User from '../Models/User.js';
import authenticateSocket from '../Middleware/authenticateSocket.js';

const originalFindById = User.findById;
const userId = '507f1f77bcf86cd799439011';
const emailId = 'user@example.test';
process.env.JWT_SECRET = 'socket-auth-test-secret';

afterEach(() => {
    User.findById = originalFindById;
});

const attemptAuthentication = async (token) => {
    const socket = {
        handshake: { auth: token ? { token } : {} },
        data: {}
    };
    let authError;
    await authenticateSocket(socket, (error) => {
        authError = error;
    });
    return { socket, authError };
};

test('rejects a socket without a token', async () => {
    const { authError } = await attemptAuthentication();
    assert.equal(authError?.message, 'Authentication required');
    assert.equal(authError?.data?.code, 'SESSION_INVALID');
});

test('rejects an invalid or expired token', async () => {
    const invalid = await attemptAuthentication('not-a-token');
    assert.equal(invalid.authError?.message, 'Invalid authentication token');
    assert.equal(invalid.authError?.data?.code, 'SESSION_INVALID');

    const expiredToken = jwt.sign(
        { id: userId, email: emailId },
        process.env.JWT_SECRET,
        { expiresIn: -1 }
    );
    const expired = await attemptAuthentication(expiredToken);
    assert.equal(expired.authError?.message, 'Invalid authentication token');
    assert.equal(expired.authError?.data?.code, 'SESSION_EXPIRED');
});

test('rejects a token when its account email no longer matches', async () => {
    User.findById = () => ({
        select: async () => ({ _id: userId, emailId: 'other@example.test', fullName: 'Test User' })
    });
    const token = jwt.sign({ id: userId, email: emailId }, process.env.JWT_SECRET, { expiresIn: '1m' });

    const { authError } = await attemptAuthentication(token);
    assert.equal(authError?.message, 'Invalid authentication token');
});

test('attaches the database user identity for a valid token', async () => {
    User.findById = () => ({
        select: async () => ({ _id: userId, emailId, fullName: 'Test User', tokenVersion: 0 })
    });
    const token = jwt.sign({ id: userId, email: emailId }, process.env.JWT_SECRET, { expiresIn: '1m' });

    const { socket, authError } = await attemptAuthentication(token);
    assert.equal(authError, undefined);
    assert.deepEqual(socket.data.user, {
        id: userId,
        emailId,
        fullName: 'Test User',
        tokenVersion: 0,
        expiresAt: jwt.decode(token).exp * 1000
    });
});

test('rejects a socket token revoked by a password change or logout', async () => {
    User.findById = () => ({
        select: async () => ({ _id: userId, emailId, fullName: 'Test User', tokenVersion: 2 })
    });
    const token = jwt.sign(
        { id: userId, email: emailId, tokenVersion: 1 },
        process.env.JWT_SECRET,
        { expiresIn: '1m' }
    );

    const { authError } = await attemptAuthentication(token);
    assert.equal(authError?.message, 'Invalid authentication token');
});
