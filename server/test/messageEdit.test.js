import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import Group from '../Models/Group.js';
import Message from '../Models/Message.js';
import UndeliverdMessage from '../Models/UndeliveredMessage.js';
import { editMessage } from '../Controllers/Messages.js';
import { makeDirectConversationId } from '../Services/messageStore.js';
import { registerSocketServer } from '../Realtime.js';

const originalGroupFindOne = Group.findOne;
const originalMessageFindOne = Message.findOne;
const originalMessageFindOneAndUpdate = Message.findOneAndUpdate;
const originalDeliveryUpdateOne = UndeliverdMessage.updateOne;
const groupId = '507f1f77bcf86cd799439013';

afterEach(() => {
    Group.findOne = originalGroupFindOne;
    Message.findOne = originalMessageFindOne;
    Message.findOneAndUpdate = originalMessageFindOneAndUpdate;
    UndeliverdMessage.updateOne = originalDeliveryUpdateOne;
    registerSocketServer(undefined);
});

const responseFor = async (handler, body, emailId = 'author@example.test') => {
    const req = {
        auth: { emailId },
        requestId: 'message-edit-test',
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

const editRequest = (conversationType, conversationId) => ({
    conversationType,
    conversationId,
    messageId: 'message-1',
    message: '  corrected text  '
});

test("edits the sender's group text and broadcasts it to the group", async () => {
    Group.findOne = () => ({
        select: async () => ({ _id: groupId, admins: [] })
    });
    const existing = {
        _id: '507f1f77bcf86cd799439099',
        conversationType: 'group',
        conversationId: `group:${groupId}`,
        senderId: 'author@example.test',
        messageId: 'message-1',
        type: 'Normal Message',
        message: 'original text'
    };
    Message.findOne = () => ({ lean: async () => existing });
    let updateFilter;
    let update;
    Message.findOneAndUpdate = (filter, updateValue) => {
        updateFilter = filter;
        update = updateValue;
        return {
            lean: async () => ({ ...existing, ...updateValue.$set })
        };
    };
    const emitted = [];
    registerSocketServer({
        to(room) {
            return {
                emit(event, payload) {
                    emitted.push({ room, event, payload });
                }
            };
        }
    });

    const response = await responseFor(editMessage, editRequest('group', groupId));

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.message, 'corrected text');
    assert.deepEqual(updateFilter, {
        _id: existing._id,
        senderId: 'author@example.test',
        isDeleted: { $ne: true }
    });
    assert.equal(update.$set.message, 'corrected text');
    assert.ok(update.$set.editedAt instanceof Date);
    assert.deepEqual(emitted, [{
        room: groupId,
        event: 'messageEdited',
        payload: {
            conversationType: 'group',
            conversationId: groupId,
            messageId: 'message-1',
            message: 'corrected text',
            editedAt: update.$set.editedAt
        }
    }]);
});

test('does not allow another group member to edit the message', async () => {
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
            type: 'Normal Message',
            message: 'original text'
        })
    });
    Message.findOneAndUpdate = () => {
        throw new Error('An unauthorized edit must not be persisted');
    };

    const response = await responseFor(
        editMessage,
        editRequest('group', groupId),
        'other-member@example.test'
    );

    assert.equal(response.statusCode, 403);
    assert.equal(response.body.message, 'Only the sender can edit this message');
});

test('updates a pending direct-message delivery and emits to both participants', async () => {
    const recipientId = 'recipient@example.test';
    const conversationId = makeDirectConversationId('author@example.test', recipientId);
    const existing = {
        _id: '507f1f77bcf86cd799439099',
        conversationId,
        senderId: 'author@example.test',
        recipientId,
        messageId: 'message-1',
        type: 'text',
        message: 'original text'
    };
    Message.findOne = () => ({ lean: async () => existing });
    Message.findOneAndUpdate = (_filter, update) => ({
        lean: async () => ({ ...existing, ...update.$set })
    });
    let deliveryUpdate;
    UndeliverdMessage.updateOne = async (filter, update) => {
        deliveryUpdate = { filter, update };
    };
    const emitted = [];
    registerSocketServer({
        to(room) {
            return {
                emit(event, payload) {
                    emitted.push({ room, event, payload });
                }
            };
        }
    });

    const response = await responseFor(
        editMessage,
        editRequest('direct', recipientId)
    );

    assert.equal(response.statusCode, 200);
    assert.deepEqual(deliveryUpdate.filter, {
        senderId: 'author@example.test',
        messageStoreId: recipientId,
        clientMessageId: 'message-1'
    });
    assert.equal(deliveryUpdate.update.$set.message, 'corrected text');
    assert.deepEqual(emitted.map(({ room, payload }) => [room, payload.conversationId]), [
        ['author@example.test', recipientId],
        [recipientId, 'author@example.test']
    ]);
});
