import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import Group from '../Models/Group.js';
import Message from '../Models/Message.js';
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

const normalizeReply = async (conversationId, replyMessageId) => {
    if (replyMessageId === undefined || replyMessageId === null) return undefined;
    if (typeof replyMessageId !== 'string' || !replyMessageId || replyMessageId.length > 128) {
        throw new TypeError('Invalid reply target');
    }
    const target = await Message.findOne({
        conversationId,
        messageId: replyMessageId
    }).select('messageId senderId senderName message isDeleted').lean();
    if (!target) throw new TypeError('The message being replied to was not found');
    return {
        messageId: target.messageId,
        senderId: target.senderId,
        senderName: target.senderName,
        message: target.isDeleted ? 'Message deleted' : target.message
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
        stored.recipientId === record.recipientId &&
        JSON.stringify(stored.replyTo || null) === JSON.stringify(record.replyTo || null);

    if (!samePayload) {
        throw new IdempotencyConflictError();
    }

    return {
        message: stored,
        created: updateResult.upsertedCount === 1
    };
};

export const persistDirectMessage = async ({ sender, recipientEmail, payload }) => {
    const content = normalizeMessage(payload);
    if (typeof recipientEmail !== 'string' || !recipientEmail || recipientEmail === sender?.emailId) {
        throw new TypeError('A valid recipient is required');
    }

    const [resolvedSender, recipient] = await Promise.all([
        resolveSender(sender),
        User.findOne({ emailId: recipientEmail }).select('emailId')
    ]);
    if (!recipient) {
        const error = new Error('Recipient not found');
        error.statusCode = 404;
        throw error;
    }

    sender = resolvedSender;
    const conversationId = makeDirectConversationId(sender.emailId, recipient.emailId);
    const replyTo = await normalizeReply(conversationId, payload.replyToMessageId);
    const record = {
        ...content,
        ...(replyTo ? { replyTo } : {}),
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
    const content = normalizeMessage(payload);
    if (!mongoose.isValidObjectId(groupId)) {
        throw new TypeError('A valid group ID is required');
    }
    if (!sender?.emailId) {
        throw new TypeError('Authenticated sender is required');
    }

    const [resolvedSender, group] = await Promise.all([
        resolveSender(sender),
        Group.findOne({
            _id: groupId,
            members: sender?.emailId
        }).select('_id groupName')
    ]);
    if (!group) {
        const error = new Error('You are not a member of this group');
        error.statusCode = 403;
        throw error;
    }

    sender = resolvedSender;
    const conversationId = makeGroupConversationId(group._id.toString());
    const replyTo = await normalizeReply(conversationId, payload.replyToMessageId);
    const persisted = await persistCanonicalMessage({
        ...content,
        ...(replyTo ? { replyTo } : {}),
        conversationType: 'group',
        conversationId,
        senderId: sender.emailId,
        senderName: sender.fullName
    });

    return {
        ...persisted,
        groupId: group._id.toString(),
        groupName: group.groupName
    };
};
