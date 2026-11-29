import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidEmail, isValidPassword } from '../Util/validation.js';

test('validates email format and length', () => {
    assert.equal(isValidEmail('person@example.com'), true);
    assert.equal(isValidEmail('person@localhost'), false);
    assert.equal(isValidEmail('not-an-email'), false);
    assert.equal(isValidEmail('x'.repeat(250) + '@example.com'), false);
    assert.equal(isValidEmail(null), false);
});

test('enforces the password requirements used by the signup form', () => {
    assert.equal(isValidPassword('StrongPass1!'), true);
    assert.equal(isValidPassword('short1!'), false);
    assert.equal(isValidPassword('lowercase1!'), false);
    assert.equal(isValidPassword('StrongPass!'), false);
    assert.equal(isValidPassword(`StrongPass1!${'x'.repeat(64)}`), false);
    assert.equal(isValidPassword(null), false);
});
