import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import Group from '../Models/Group.js';
import Message from '../Models/Message.js';
import MessageMigration from '../Models/MessageMigration.js';
import UndeliverdMessage from '../Models/UndeliveredMessage.js';
import User from '../Models/User.js';
import {
    IdempotencyConflictError,
    makeDirectConversationId,
    persistDirectMessage,
    persistGroupMessage
} from '../Services/messageStore.js';

const originalMethods = {
    groupFindOne: Group.findOne,
    groupFindById: Group.findById,
    messageBulkWrite: Message.bulkWrite,
    messageFindOne: Message.findOne,
    messageUpdateOne: Message.updateOne,
    migrationExists: MessageMigration.exists,
    migrationUpdateOne: MessageMigration.updateOne,
    deliveryFindOne: UndeliverdMessage.findOne,
    deliveryUpdateOne: UndeliverdMessage.updateOne,
    userFindById: User.findById,
    userFindOne: User.findOne
};

const sender = {
    id: '507f1f77bcf86cd799439011',
    emailId: 'sender@example.test',
    fullName: 'Sender'
};
const recipient = {
    _id: '507f1f77bcf86cd799439012',
    emailId: 'recipient@example.test'
};
const canonicalMessages = new Map();
const deliveryRecords = new Map();
let queueInsertCount = 0;

const keyFor = ({ conversationId, senderId, messageId }) =>
    `${conversationId}:${senderId}:${messageId}`;

afterEach(() => {
    Group.findOne = originalMethods.groupFindOne;
    Group.findById = originalMethods.groupFindById;
    Message.bulkWrite = originalMethods.messageBulkWrite;
    Message.findOne = originalMethods.messageFindOne;
    Message.updateOne = originalMethods.messageUpdateOne;
    MessageMigration.exists = originalMethods.migrationExists;
    MessageMigration.updateOne = originalMethods.migrationUpdateOne;
    UndeliverdMessage.findOne = originalMethods.deliveryFindOne;
    UndeliverdMessage.updateOne = originalMethods.deliveryUpdateOne;
    User.findById = originalMethods.userFindById;
    User.findOne = originalMethods.userFindOne;
    canonicalMessages.clear();
    deliveryRecords.clear();
    queueInsertCount = 0;
});

const mockSenderAndRecipient = () => {
    User.findById = () => ({
        select: async () => ({ emailId: sender.emailId, fullName: sender.fullName })
    });
    User.findOne = () => ({
        select: async () => recipient
    });
    Message.updateOne = async (filter, update) => {
        const key = keyFor(filter);
        if (canonicalMessages.has(key)) return { upsertedCount: 0 };
        canonicalMessages.set(key, {
            ...update.$setOnInsert,
            _id: `message-${canonicalMessages.size + 1}`,
            createdAt: new Date('2026-01-01T00:00:00.000Z'),
            deliveredAt: null
        });
        return { upsertedCount: 1 };
    };
    Message.findOne = (filter) => ({
        lean: async () => canonicalMessages.get(keyFor(filter))
    });
    UndeliverdMessage.updateOne = async (filter, update) => {
        const key = `${filter.senderId}:${filter.messageStoreId}:${filter.clientMessageId}`;
        if (!deliveryRecords.has(key)) {
            queueInsertCount += 1;
            deliveryRecords.set(key, {
                ...update.$setOnInsert,
                _id: `delivery-${queueInsertCount}`
            });
        }
        return {};
    };
    UndeliverdMessage.findOne = (filter) => ({
        select: () => ({
            lean: async () =>
                deliveryRecords.get(`${filter.senderId}:${filter.messageStoreId}:${filter.clientMessageId}`)
        })
    });
};

test('direct message retries reuse one canonical record and one delivery queue entry', async () => {
    mockSenderAndRecipient();
    const request = {
        sender,
        recipientEmail: recipient.emailId,
        payload: {
            messageId: 'client-message-1',
            message: 'Hello',
            time: 'Jan 1, 2026',
            type: 'text'
        }
    };

    const first = await persistDirectMessage(request);
    const retry = await persistDirectMessage(request);

    assert.equal(first.created, true);
    assert.equal(retry.created, false);
    assert.equal(first.message.messageId, retry.message.messageId);
    assert.equal(first.pending, true);
    assert.equal(retry.deliveryId, first.deliveryId);
    assert.equal(canonicalMessages.size, 1);
    assert.equal(queueInsertCount, 1);
    assert.equal(makeDirectConversationId(sender.emailId, recipient.emailId),
        makeDirectConversationId(recipient.emailId, sender.emailId));
});

test('rejects reusing a message ID with different content', async () => {
    mockSenderAndRecipient();
    const request = {
        sender,
        recipientEmail: recipient.emailId,
        payload: {
            messageId: 'client-message-2',
            message: 'Original',
            time: 'Jan 1, 2026',
            type: 'text'
        }
    };
    await persistDirectMessage(request);

    await assert.rejects(
        persistDirectMessage({
            ...request,
            payload: { ...request.payload, message: 'Changed' }
        }),
        IdempotencyConflictError
    );
    assert.equal(canonicalMessages.size, 1);
});

test('legacy migration tolerates duplicate records from concurrent first imports', async () => {
    let migrationMarkerWritten = false;
    MessageMigration.exists = async () => false;
    Group.findById = () => ({
        select: () => ({
            lean: async () => ({
                messages: [{
                    senderEmail: sender.emailId,
                    sender: sender.fullName,
                    message: 'Legacy message',
                    time: '2026-01-01T00:00:00.000Z',
                    type: 'text'
                }]
            })
        })
    });
    Message.bulkWrite = async () => {
        const error = new Error('Duplicate key from another migration request');
        error.code = 11000;
        throw error;
    };
    MessageMigration.updateOne = async () => {
        migrationMarkerWritten = true;
    };

    const { migrateLegacyGroupMessages } = await import('../Services/messageStore.js');
    await migrateLegacyGroupMessages('507f1f77bcf86cd799439013');
    assert.equal(migrationMarkerWritten, true);
});

test('group message retries are stored only once', async () => {
    mockSenderAndRecipient();
    Group.findOne = () => ({
        select: async () => ({ _id: '507f1f77bcf86cd799439013', groupName: 'Team' })
    });
    const request = {
        sender,
        groupId: '507f1f77bcf86cd799439013',
        payload: {
            messageId: 'group-message-1',
            message: 'Group hello',
            time: 'Jan 1, 2026',
            type: 'Normal Message'
        }
    };

    const first = await persistGroupMessage(request);
    const retry = await persistGroupMessage(request);
    assert.equal(first.created, true);
    assert.equal(retry.created, false);
    assert.equal(canonicalMessages.size, 1);
});
