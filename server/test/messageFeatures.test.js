import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import Group from '../Models/Group.js';
import Message from '../Models/Message.js';
import {
    searchConversationMessages,
    toggleMessageReaction
} from '../Controllers/Messages.js';

const originalGroupFindOne = Group.findOne;
const originalMessageExists = Message.exists;
const originalMessageFind = Message.find;
const originalMessageFindOne = Message.findOne;
const originalMessageFindOneAndUpdate = Message.findOneAndUpdate;
const groupId = '507f1f77bcf86cd799439013';

afterEach(() => {
    Group.findOne = originalGroupFindOne;
    Message.exists = originalMessageExists;
    Message.find = originalMessageFind;
    Message.findOne = originalMessageFindOne;
    Message.findOneAndUpdate = originalMessageFindOneAndUpdate;
});

const responseFor = async (handler, body) => {
    const req = {
        auth: { emailId: 'member@example.test' },
        requestId: 'feature-test',
        body
    };
    const res = {
        statusCode: 200,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(value) {
            this.body = value;
            return this;
        }
    };
    await handler(req, res);
    return res;
};

test('searches only the authorized group conversation and caps results', async () => {
    Group.findOne = () => ({
        select: async () => ({ _id: groupId, admins: [] })
    });
    let query;
    let limit;
    Message.find = (filter) => {
        query = filter;
        return {
            sort() {
                return this;
            },
            limit(value) {
                limit = value;
                return this;
            },
            select() {
                return this;
            },
            lean: async () => [{ messageId: 'found' }]
        };
    };

    const response = await responseFor(searchConversationMessages, {
        conversationType: 'group',
        conversationId: groupId,
        query: 'hello'
    });

    assert.equal(response.statusCode, 200);
    assert.equal(query.conversationId, `group:${groupId}`);
    assert.deepEqual(query.$text, { $search: 'hello' });
    assert.equal(limit, 30);
    assert.equal(response.body.messages[0].messageId, 'found');
});

test('reaction toggling persists a single user reaction and returns the updated set', async () => {
    Group.findOne = () => ({
        select: async () => ({ _id: groupId, admins: [] })
    });
    Message.findOne = () => ({
        lean: async () => ({
            _id: '507f1f77bcf86cd799439099',
            conversationType: 'group',
            conversationId: `group:${groupId}`,
            senderId: 'author@example.test',
            messageId: 'message-1',
            isDeleted: false
        })
    });
    let updatePipeline;
    Message.findOneAndUpdate = (_filter, update) => {
        updatePipeline = update;
        return {
            lean: async () => ({
                reactions: [{ userId: 'member@example.test', emoji: '👍' }]
            })
        };
    };

    const response = await responseFor(toggleMessageReaction, {
        conversationType: 'group',
        conversationId: groupId,
        messageId: 'message-1',
        emoji: '👍'
    });

    assert.equal(response.statusCode, 200);
    assert.ok(Array.isArray(updatePipeline));
    assert.deepEqual(response.body.reactions, [{ userId: 'member@example.test', emoji: '👍' }]);
});
