import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import Group from '../Models/Group.js';
import Message from '../Models/Message.js';
import { moderateMessage } from '../Controllers/Messages.js';

const originalGroupFindOne = Group.findOne;
const originalMessageFind = Message.find;
const originalMessageFindOne = Message.findOne;
const originalMessageUpdateMany = Message.updateMany;
const groupId = '507f1f77bcf86cd799439013';
const groupConversationId = `group:${groupId}`;
let saved;

afterEach(() => {
    Group.findOne = originalGroupFindOne;
    Message.find = originalMessageFind;
    Message.findOne = originalMessageFindOne;
    Message.updateMany = originalMessageUpdateMany;
    saved = false;
});

const invoke = async (emailId, admins) => {
    Group.findOne = () => ({
        select: async () => ({ _id: groupId, admins })
    });
    Message.findOne = async () => ({
        _id: '507f1f77bcf86cd799439099',
        conversationType: 'group',
        conversationId: groupConversationId,
        senderId: 'author@example.test',
        messageId: 'message-1',
        message: 'Unsafe content',
        reactions: [],
        save: async () => {
            saved = true;
        }
    });
    Message.find = () => ({ lean: async () => [] });
    Message.updateMany = async () => ({ modifiedCount: 0 });
    const req = {
        auth: { emailId },
        body: {
            conversationType: 'group',
            conversationId: groupId,
            messageId: 'message-1',
            action: 'delete'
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
    await moderateMessage(req, res);
    return res;
};

test('allows a group admin to soft-delete another member message', async () => {
    const response = await invoke('admin@example.test', ['admin@example.test']);
    assert.equal(response.statusCode, 200);
    assert.equal(saved, true);
    assert.equal(response.body.message, 'This message was deleted');
});

test('does not allow a regular group member to delete another member message', async () => {
    const response = await invoke('member@example.test', ['admin@example.test']);
    assert.equal(response.statusCode, 403);
    assert.equal(saved, false);
});
