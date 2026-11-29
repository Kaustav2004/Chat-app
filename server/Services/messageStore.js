import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import Group from '../Models/Group.js';
import Message from '../Models/Message.js';
import MessageMigration from '../Models/MessageMigration.js';
import UndeliverdMessage from '../Models/UndeliveredMessage.js';
import User from '../Models/User.js';

export class IdempotencyConflictError extends Error {
    constructor() {
        super('This message ID was already used for a different message');
        this.name = 'IdempotencyConflictError';
    }
}

export const makeDirectConversationId = (firstEmail, secondEmail) => {
    const participants = [firstEmail, secondEmail].sort();
    const digest = createHash('sha256').update(participants.join('\0')).digest('hex');
    return `direct:${digest}`;
};

export const makeGroupConversationId = (groupId) => `group:${groupId}`;

const normalizeMessageId = (messageId) => {
    if (typeof messageId === 'string' && messageId.length > 0 && messageId.length <= 128) {
        return messageId;
    }
    if (Number.isSafeInteger(messageId) && messageId > 0) {
        return String(messageId);
    }
    throw new TypeError('A valid message ID is required');
};

const normalizeMessage = ({ messageId, message, time, type }) => {
    const normalizedMessageId = normalizeMessageId(messageId);
    if (typeof message !== 'string' || !message.trim() || message.length > 10000 ||
        typeof time !== 'string' || !time || time.length > 100 ||
        typeof type !== 'string' || !type || type.length > 40) {
        throw new TypeError('Invalid message content');
    }
    return {
        messageId: normalizedMessageId,
        message,
        time,
        type
    };
};

const resolveSender = async (identity) => {
    const userId = identity?.userId || identity?.id;
    if (!userId || !identity?.emailId) {
        throw new TypeError('Authenticated sender is required');
    }
    const sender = await User.findById(userId).select('emailId fullName');
    if (!sender || sender.emailId !== identity.emailId) {
        const error = new Error('Your account is no longer available');
        error.statusCode = 401;
        throw error;
    }
    return sender;
};

const persistCanonicalMessage = async (record) => {
    const filter = {
        conversationId: record.conversationId,
        senderId: record.senderId,
        messageId: record.messageId
    };
    let updateResult;
    try {
        updateResult = await Message.updateOne(filter, {
            $setOnInsert: record
        }, { upsert: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
        updateResult = { upsertedCount: 0 };
    }

    const stored = await Message.findOne(filter).lean();
    const samePayload = stored &&
        stored.message === record.message &&
        stored.time === record.time &&
        stored.type === record.type &&
        stored.recipientId === record.recipientId;

    if (!samePayload) {
        throw new IdempotencyConflictError();
    }

    return {
        message: stored,
        created: updateResult.upsertedCount === 1
    };
};

export const persistDirectMessage = async ({ sender, recipientEmail, payload }) => {
    sender = await resolveSender(sender);
    const content = normalizeMessage(payload);
    if (typeof recipientEmail !== 'string' || !recipientEmail || recipientEmail === sender.emailId) {
        throw new TypeError('A valid recipient is required');
    }

    const recipient = await User.findOne({ emailId: recipientEmail }).select('emailId');
    if (!recipient) {
        const error = new Error('Recipient not found');
        error.statusCode = 404;
        throw error;
    }

    const conversationId = makeDirectConversationId(sender.emailId, recipient.emailId);
    const record = {
        ...content,
        conversationType: 'direct',
        conversationId,
        senderId: sender.emailId,
        senderName: sender.fullName,
        recipientId: recipient.emailId
    };
    const persisted = await persistCanonicalMessage(record);

    if (!persisted.message.deliveredAt) {
        await UndeliverdMessage.updateOne(
            {
                senderId: sender.emailId,
                messageStoreId: recipient.emailId,
                clientMessageId: content.messageId
            },
            {
                $setOnInsert: {
                    senderId: sender.emailId,
                    fullName: sender.fullName,
                    receiverIds: [recipient.emailId],
                    messageStoreId: recipient.emailId,
                    message: content.message,
                    messageId: Date.now(),
                    clientMessageId: content.messageId,
                    time: content.time,
                    type: content.type,
                    isSeen: false
                }
            },
            { upsert: true }
        );
    }

    const delivery = await UndeliverdMessage.findOne({
        senderId: sender.emailId,
        messageStoreId: recipient.emailId,
        clientMessageId: content.messageId
    }).select('_id receiverIds').lean();

    return {
        ...persisted,
        recipientId: recipient.emailId,
        delivered: Boolean(persisted.message.deliveredAt),
        deliveryId: delivery?._id.toString(),
        pending: Boolean(delivery?.receiverIds.includes(recipient.emailId))
    };
};

export const persistGroupMessage = async ({ sender, groupId, payload }) => {
    sender = await resolveSender(sender);
    const content = normalizeMessage(payload);
    if (!mongoose.isValidObjectId(groupId)) {
        throw new TypeError('A valid group ID is required');
    }

    const group = await Group.findOne({
        _id: groupId,
        members: sender.emailId
    }).select('_id groupName');
    if (!group) {
        const error = new Error('You are not a member of this group');
        error.statusCode = 403;
        throw error;
    }

    const persisted = await persistCanonicalMessage({
        ...content,
        conversationType: 'group',
        conversationId: makeGroupConversationId(group._id.toString()),
        senderId: sender.emailId,
        senderName: sender.fullName
    });

    return {
        ...persisted,
        groupId: group._id.toString(),
        groupName: group.groupName
    };
};

const stableLegacyMessageId = (conversationId, senderId, message, index) => {
    if (message.messageId !== undefined && message.messageId !== null) {
        return `legacy:${String(message.messageId)}`;
    }
    const digest = createHash('sha256')
        .update(JSON.stringify([conversationId, senderId, message.time, message.type, message.message, index]))
        .digest('hex');
    return `legacy:${digest}`;
};

const getCreatedAt = (message) => {
    const candidate = message.createdAt || message.timestamp || message.time;
    const date = candidate ? new Date(candidate) : new Date();
    return Number.isNaN(date.getTime()) ? new Date() : date;
};

const importLegacyMessages = async (conversationId, messages) => {
    if (!messages.length) return;

    const operations = messages.map((message, index) => ({
        updateOne: {
            filter: {
                conversationId,
                senderId: message.senderId,
                messageId: message.messageId
            },
            update: {
                $setOnInsert: {
                    ...message,
                    conversationId
                }
            },
            upsert: true
        }
    }));

    for (let offset = 0; offset < operations.length; offset += 500) {
        try {
            await Message.bulkWrite(operations.slice(offset, offset + 500), { ordered: false });
        } catch (error) {
            const writeErrors = error.writeErrors || error.result?.getWriteErrors?.();
            const onlyDuplicateKeys = Array.isArray(writeErrors) && writeErrors.length
                ? writeErrors.every((writeError) => writeError.code === 11000)
                : error.code === 11000;
            if (!onlyDuplicateKeys) throw error;
        }
    }
};

export const migrateLegacyDirectMessages = async ({ emailId, peerEmail }) => {
    const conversationId = makeDirectConversationId(emailId, peerEmail);
    if (await MessageMigration.exists({ _id: conversationId })) return;

    const users = await User.find({ emailId: { $in: [emailId, peerEmail] } })
        .select('emailId fullName chats')
        .lean();
    const normalized = [];
    for (const owner of users) {
        const otherEmail = owner.emailId === emailId ? peerEmail : emailId;
        const legacyMessages = owner.chats?.[otherEmail]?.messages || [];
        legacyMessages.forEach((message, index) => {
            const senderId = message.side === 'me'
                ? owner.emailId
                : (typeof message.senderEmail === 'string' ? message.senderEmail : otherEmail);
            normalized.push({
                conversationType: 'direct',
                senderId,
                senderName: senderId === owner.emailId
                    ? (owner.fullName || message.sender || owner.emailId)
                    : (message.sender || message.fullName || otherEmail),
                recipientId: senderId === emailId ? peerEmail : emailId,
                messageId: stableLegacyMessageId(conversationId, senderId, message, index),
                message: typeof message.message === 'string' ? message.message : '',
                time: typeof message.time === 'string' ? message.time : '',
                type: typeof message.type === 'string' ? message.type : 'Normal Message',
                isSeen: Boolean(message.isSeen),
                createdAt: getCreatedAt(message)
            });
        });
    }
    const validMessages = normalized.filter((message) => message.message);

    const pendingMessages = await UndeliverdMessage.find({
        senderId: { $in: [emailId, peerEmail] },
        messageStoreId: { $in: [emailId, peerEmail] }
    }).lean();
    pendingMessages.forEach((message, index) => {
        if (message.senderId !== emailId && message.senderId !== peerEmail) return;
        const recipientId = message.senderId === emailId ? peerEmail : emailId;
        if (message.messageStoreId !== recipientId) return;
        validMessages.push({
            conversationType: 'direct',
            senderId: message.senderId,
            senderName: message.fullName,
            recipientId,
            messageId: message.clientMessageId || stableLegacyMessageId(
                conversationId,
                message.senderId,
                message,
                index
            ),
            message: message.message,
            time: message.time,
            type: message.type,
            isSeen: message.isSeen,
            createdAt: getCreatedAt(message)
        });
    });

    await importLegacyMessages(conversationId, validMessages);
    try {
        await MessageMigration.updateOne(
            { _id: conversationId },
            { $setOnInsert: { completedAt: new Date() } },
            { upsert: true }
        );
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
};

export const migrateLegacyGroupMessages = async (groupId) => {
    const conversationId = makeGroupConversationId(groupId);
    if (await MessageMigration.exists({ _id: conversationId })) return;

    const group = await Group.findById(groupId).select('messages').lean();
    const legacyMessages = (group?.messages || []).flat(Infinity);
    const normalized = legacyMessages.filter((message) => message && typeof message === 'object')
        .map((message, index) => {
            const senderId = typeof message.senderEmail === 'string' ? message.senderEmail : 'system';
            return {
                conversationType: 'group',
                senderId,
                senderName: message.sender || message.fullName || senderId,
                messageId: stableLegacyMessageId(conversationId, senderId, message, index),
                message: typeof message.message === 'string' ? message.message : '',
                time: typeof message.time === 'string' ? message.time : '',
                type: typeof message.type === 'string' ? message.type : 'Normal Message',
                isSeen: Boolean(message.isSeen),
                createdAt: getCreatedAt(message)
            };
        }).filter((message) => message.message);

    await importLegacyMessages(conversationId, normalized);
    try {
        await MessageMigration.updateOne(
            { _id: conversationId },
            { $setOnInsert: { completedAt: new Date() } },
            { upsert: true }
        );
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
};
