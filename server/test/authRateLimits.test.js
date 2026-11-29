import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import express from 'express';
import {
    loginRateLimit,
    signupOtpEmailRateLimit,
    signupOtpIpRateLimit
} from '../Middleware/authRateLimits.js';

const servers = [];

const startServer = async (middleware) => {
    const app = express();
    app.set('trust proxy', 1);
    app.use(express.json());
    app.post('/limited', ...middleware, (_req, res) => {
        res.status(401).json({ success: false });
    });
    const server = app.listen(0, '127.0.0.1');
    servers.push(server);
    await new Promise((resolve) => server.once('listening', resolve));
    return `http://127.0.0.1:${server.address().port}/limited`;
};

after(async () => {
    await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))));
});

test('limits failed logins by the forwarded client IP', async () => {
    const url = await startServer([loginRateLimit]);
    let response;
    for (let attempt = 0; attempt < 6; attempt += 1) {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Forwarded-For': '198.51.100.71'
            },
            body: JSON.stringify({})
        });
    }
    assert.equal(response.status, 429);
});

test('limits verification code requests by IP and email', async () => {
    const url = await startServer([signupOtpIpRateLimit, signupOtpEmailRateLimit]);
    let response;
    for (let attempt = 0; attempt < 4; attempt += 1) {
        response = await fetch(url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'X-Forwarded-For': '198.51.100.72'
            },
            body: JSON.stringify({ email: 'person@example.test' })
        });
    }
    assert.equal(response.status, 429);
});
