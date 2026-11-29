import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { afterEach, test } from 'node:test';
import { normalizeRequestId, requestLogging } from '../Middleware/requestLogging.js';

const originalConsoleLog = console.log;
afterEach(() => {
    console.log = originalConsoleLog;
});

test('preserves a safe request ID and replaces malformed IDs', () => {
    assert.equal(normalizeRequestId('client-req_123'), 'client-req_123');
    assert.match(normalizeRequestId('bad request id'), /^[0-9a-f-]{36}$/);
});

test('request middleware returns the request ID and logs request timing', () => {
    const req = {
        method: 'GET',
        path: '/api/v1/example',
        get: (name) => name === 'x-request-id' ? 'trace-123' : undefined
    };
    const res = new EventEmitter();
    const headers = {};
    let logLine;
    res.setHeader = (name, value) => { headers[name] = value; };
    console.log = (line) => { logLine = JSON.parse(line); };

    requestLogging(req, res, () => {});
    res.statusCode = 200;
    res.emit('finish');

    assert.equal(req.requestId, 'trace-123');
    assert.equal(headers['X-Request-Id'], 'trace-123');
    assert.equal(logLine.event, 'http.request.completed');
    assert.equal(logLine.requestId, 'trace-123');
    assert.equal(logLine.path, '/api/v1/example');
    assert.equal(typeof logLine.durationMs, 'number');
});
