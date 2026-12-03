import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import User from '../Models/User.js';
import { saveChatSummaries } from '../Controllers/Chat.js';

const originalFindByIdAndUpdate = User.findByIdAndUpdate;

afterEach(() => {
    User.findByIdAndUpdate = originalFindByIdAndUpdate;
});

test('saves chat summaries without embedded messages or message text', async () => {
    let update;
    User.findByIdAndUpdate = async (_userId, value) => {
        update = value;
        return { _id: 'user-id' };
    };

    const req = {
        auth: { userId: 'user-id' },
        body: {
            chatSummaries: {
                'peer@example.test': {
                    fullName: 'Peer',
                    messages: [{ message: 'must not be stored' }],
                    messageIds: ['legacy-message-id'],
                    lastMessage: {
                        message: 'also must not be stored',
                        time: 'now',
                        createdAt: '2026-12-04T20:33:00.000Z'
                    }
                }
            }
        }
    };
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

    await saveChatSummaries(req, res);

    assert.equal(res.statusCode, 200);
    assert.deepEqual(update.$set.chats, {
        'peer@example.test': {
            fullName: 'Peer',
            lastMessage: {
                time: 'now',
                createdAt: '2026-12-04T20:33:00.000Z'
            }
        }
    });
});
