import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import jwt from 'jsonwebtoken';
import User from '../Models/User.js';
import requireAuth from '../Middleware/requireAuth.js';

const originalFindById = User.findById;
const userId = '507f1f77bcf86cd799439011';
const emailId = 'user@example.test';
process.env.JWT_SECRET = 'http-auth-test-secret';

afterEach(() => {
    User.findById = originalFindById;
});

const authenticateRequest = async (version, storedVersion) => {
    User.findById = () => ({
        select: async () => ({ _id: userId, emailId, tokenVersion: storedVersion })
    });
    const claims = { id: userId, email: emailId };
    if (version !== undefined) claims.tokenVersion = version;
    const token = jwt.sign(claims, process.env.JWT_SECRET, { expiresIn: '1m' });
    const req = { headers: { authorization: `Bearer ${token}` } };
    const res = {
        statusCode: 200,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(body) {
            this.body = body;
            return this;
        }
    };
    let nextCalled = false;
    await requireAuth(req, res, () => {
        nextCalled = true;
    });
    return { req, res, nextCalled };
};

test('rejects HTTP tokens revoked by logout or password change', async () => {
    const { res, nextCalled } = await authenticateRequest(1, 2);
    assert.equal(res.statusCode, 401);
    assert.equal(nextCalled, false);
});

test('accepts a current token and attaches the authenticated account', async () => {
    const { req, res, nextCalled } = await authenticateRequest(2, 2);
    assert.equal(res.statusCode, 200);
    assert.equal(nextCalled, true);
    assert.deepEqual(req.auth, { userId, emailId });
});

test('accepts existing tokens without a version until the account is revoked', async () => {
    const { res, nextCalled } = await authenticateRequest(undefined, undefined);
    assert.equal(res.statusCode, 200);
    assert.equal(nextCalled, true);
});
