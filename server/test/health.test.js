import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import mongoose from 'mongoose';
import { healthCheck } from '../Controllers/Health.js';

const originalDatabase = mongoose.connection.db;

afterEach(() => {
    mongoose.connection.db = originalDatabase;
});

const createResponse = () => ({
    statusCode: 200,
    status(code) {
        this.statusCode = code;
        return this;
    },
    json(body) {
        this.body = body;
        return this;
    }
});

test('health endpoint confirms database connectivity with a ping', async () => {
    let command;
    mongoose.connection.db = {
        command: async (value) => {
            command = value;
            return { ok: 1 };
        }
    };
    const response = createResponse();

    await healthCheck({}, response);

    assert.deepEqual(command, { ping: 1 });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body, { status: 'ok', database: 'connected' });
});

test('health endpoint reports unavailable when database is disconnected', async () => {
    mongoose.connection.db = null;
    const response = createResponse();

    await healthCheck({}, response);

    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.body, { status: 'unhealthy', database: 'unavailable' });
});

test('health endpoint reports ping failures as unavailable', async () => {
    mongoose.connection.db = {
        command: async () => {
            throw new Error('Database is unavailable');
        }
    };
    const response = createResponse();
    const originalConsoleError = console.error;
    console.error = () => {};
    try {
        await healthCheck({}, response);
    } finally {
        console.error = originalConsoleError;
    }

    assert.equal(response.statusCode, 503);
    assert.deepEqual(response.body, { status: 'unhealthy', database: 'unavailable' });
});
