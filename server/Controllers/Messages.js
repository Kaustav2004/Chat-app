import mongoose from 'mongoose';
import Message from '../Models/Message.js';
import Group from '../Models/Group.js';
import {
    IdempotencyConflictError,
    makeDirectConversationId,
    makeGroupConversationId,
    migrateLegacyDirectMessages,
    migrateLegacyGroupMessages,
    persistDirectMessage,
    persistGroupMessage
} from '../Services/messageStore.js';
import { emitToRoom } from '../Realtime.js';
import { isValidEmail } from '../Util/validation.js';
import { logError } from '../Util/logger.js';

const directEventPayload = (message, deliveryId) => ({
    messageId: message.messageId,
    sender: message.senderId,
    senderEmail: message.senderId,
    message: message.message,
    time: message.time,
    type: message.type,
    fullName: message.senderName,
    isSeen: message.isSeen,
    createdAt: message.createdAt,
    deliveryId
});

const groupEventPayload = (message, groupId) => ({
    messageId: message.messageId,
    sender: message.senderId,
    senderEmail: message.senderId,
    message: message.message,
    time: message.time,
    type: message.type,
    fullName: message.senderName,
    createdAt: message.createdAt,
    groupName: groupId
});

const handleSendError = (res, error, requestId) => {
    if (error instanceof IdempotencyConflictError || error instanceof TypeError) {
        return res.status(400).json({ success: false, message: error.message });
    }
    if (error.statusCode) {
        return res.status(error.statusCode).json({ success: false, message: error.message });
    }
    logError('message.store_failed', error, { requestId });
    return res.status(500).json({ success: false, message: 'Unable to send message' });
};

export const sendDirectMessage = async (req, res) => {
    const { receiver, messageId, message, time, type } = req.body || {};
    try {
        const result = await persistDirectMessage({
            sender: req.auth,
            recipientEmail: receiver,
            payload: { messageId, message, time, type }
        });

        if (result.pending) {
            emitToRoom(
                result.recipientId,
                'receiveMessage',
                directEventPayload(result.message, result.deliveryId)
            );
        }

        return res.status(200).json({
            success: true,
            created: result.created,
            message: result.message
        });
    } catch (error) {
        return handleSendError(res, error, req.requestId);
    }
};

export const sendGroupMessage = async (req, res) => {
    const { groupId, messageId, message, time, type } = req.body || {};
    try {
        const result = await persistGroupMessage({
            sender: req.auth,
            groupId,
            payload: { messageId, message, time, type }
        });
        const eventPayload = groupEventPayload(result.message, result.groupId);
        emitToRoom(result.groupId, 'receiveGroupMessage', eventPayload);

        return res.status(200).json({
            success: true,
            created: result.created,
            message: result.message
        });
    } catch (error) {
        return handleSendError(res, error, req.requestId);
    }
};

const encodeCursor = (message) => Buffer.from(JSON.stringify({
    createdAt: message.createdAt.toISOString(),
    id: message._id.toString()
})).toString('base64url');

const decodeCursor = (cursor) => {
    if (typeof cursor !== 'string' || cursor.length > 256) {
        throw new TypeError('Invalid history cursor');
    }
    let value;
    try {
        value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    } catch {
        throw new TypeError('Invalid history cursor');
    }
    const createdAt = new Date(value.createdAt);
    if (Number.isNaN(createdAt.getTime()) || !mongoose.isValidObjectId(value.id)) {
        throw new TypeError('Invalid history cursor');
    }
    return { createdAt, id: new mongoose.Types.ObjectId(value.id) };
};

export const getConversationHistory = async (req, res) => {
    const { conversationType, conversationId, before, limit: requestedLimit } = req.body || {};
    const limit = Number.isInteger(requestedLimit)
        ? Math.min(Math.max(requestedLimit, 1), 50)
        : 30;

    try {
        let canonicalConversationId;
        if (conversationType === 'direct') {
            if (!isValidEmail(conversationId) || conversationId === req.auth.emailId) {
                return res.status(400).json({ success: false, message: 'A valid conversation is required' });
            }
            canonicalConversationId = makeDirectConversationId(req.auth.emailId, conversationId);
            await migrateLegacyDirectMessages({
                emailId: req.auth.emailId,
                peerEmail: conversationId
            });
        } else if (conversationType === 'group') {
            if (!mongoose.isValidObjectId(conversationId)) {
                return res.status(400).json({ success: false, message: 'A valid group is required' });
            }
            const group = await Group.findOne({
                _id: conversationId,
                members: req.auth.emailId
            }).select('_id');
            if (!group) {
                return res.status(403).json({ success: false, message: 'You are not a member of this group' });
            }
            canonicalConversationId = makeGroupConversationId(group._id.toString());
            await migrateLegacyGroupMessages(group._id.toString());
        } else {
            return res.status(400).json({ success: false, message: 'Invalid conversation type' });
        }

        const query = { conversationId: canonicalConversationId };
        if (before) {
            const cursor = decodeCursor(before);
            query.$or = [
                { createdAt: { $lt: cursor.createdAt } },
                { createdAt: cursor.createdAt, _id: { $lt: cursor.id } }
            ];
        }

        const fetched = await Message.find(query)
            .sort({ createdAt: -1, _id: -1 })
            .limit(limit + 1)
            .lean();
        const hasMore = fetched.length > limit;
        const page = hasMore ? fetched.slice(0, limit) : fetched;

        return res.status(200).json({
            success: true,
            messages: page.reverse(),
            hasMore,
            nextCursor: hasMore && page.length > 0 ? encodeCursor(page[0]) : null
        });
    } catch (error) {
        if (error instanceof TypeError) {
            return res.status(400).json({ success: false, message: error.message });
        }
        logError('message.history_fetch_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to fetch conversation history' });
    }
};
