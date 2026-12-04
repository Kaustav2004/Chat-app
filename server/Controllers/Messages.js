import mongoose from 'mongoose';
import Message from '../Models/Message.js';
import MessageReport from '../Models/MessageReport.js';
import Group from '../Models/Group.js';
import UndeliverdMessage from '../Models/UndeliveredMessage.js';
import {
    IdempotencyConflictError,
    makeDirectConversationId,
    makeGroupConversationId,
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
    editedAt: message.editedAt,
    deliveryId,
    replyTo: message.replyTo,
    reactions: message.reactions || [],
    isDeleted: message.isDeleted || false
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
    editedAt: message.editedAt,
    groupName: groupId,
    replyTo: message.replyTo,
    reactions: message.reactions || [],
    isDeleted: message.isDeleted || false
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
    const { receiver, messageId, message, time, type, replyToMessageId } = req.body || {};
    try {
        const result = await persistDirectMessage({
            sender: req.auth,
            recipientEmail: receiver,
            payload: { messageId, message, time, type, replyToMessageId }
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
    const { groupId, messageId, message, time, type, replyToMessageId } = req.body || {};
    try {
        const result = await persistGroupMessage({
            sender: req.auth,
            groupId,
            payload: { messageId, message, time, type, replyToMessageId }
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

const authorizeConversation = async (req, conversationType, conversationId) => {
    if (conversationType === 'direct') {
        if (!isValidEmail(conversationId) || conversationId === req.auth.emailId) {
            const error = new TypeError('A valid conversation is required');
            error.statusCode = 400;
            throw error;
        }
        return makeDirectConversationId(req.auth.emailId, conversationId);
    }
    if (conversationType === 'group') {
        if (!mongoose.isValidObjectId(conversationId)) {
            const error = new TypeError('A valid group is required');
            error.statusCode = 400;
            throw error;
        }
        const group = await Group.findOne({
            _id: conversationId,
            members: req.auth.emailId
        }).select('_id admins');
        if (!group) {
            const error = new Error('You are not a member of this group');
            error.statusCode = 403;
            throw error;
        }
        return {
            conversationId: makeGroupConversationId(group._id.toString()),
            group
        };
    }
    const error = new TypeError('Invalid conversation type');
    error.statusCode = 400;
    throw error;
};

const emitMessageChange = (message, eventName, payload) => {
    if (message.conversationType === 'group') {
        emitToRoom(message.conversationId.slice('group:'.length), eventName, payload);
        return;
    }
    emitToRoom(message.senderId, eventName, {
        ...payload,
        conversationId: message.recipientId
    });
    if (message.recipientId) {
        emitToRoom(message.recipientId, eventName, {
            ...payload,
            conversationId: message.senderId
        });
    }
};

export const searchConversationMessages = async (req, res) => {
    const { conversationType, conversationId, query: rawQuery } = req.body || {};
    const search = typeof rawQuery === 'string' ? rawQuery.trim() : '';
    if (!search || search.length > 100) {
        return res.status(400).json({ success: false, message: 'Search text must be 1–100 characters' });
    }
    try {
        const authorized = await authorizeConversation(req, conversationType, conversationId);
        const canonicalId = typeof authorized === 'string' ? authorized : authorized.conversationId;
        if (conversationType === 'direct') {
            const participatingMessage = await Message.exists({
                conversationId: canonicalId,
                $or: [{ senderId: req.auth.emailId }, { recipientId: req.auth.emailId }]
            });
            if (!participatingMessage) {
                return res.status(200).json({ success: true, messages: [] });
            }
        }
        const messages = await Message.find({
            conversationId: canonicalId,
            $text: { $search: search },
            isDeleted: { $ne: true }
        }, { score: { $meta: 'textScore' } })
            .sort({ score: { $meta: 'textScore' }, createdAt: -1 })
            .limit(30)
            .select('messageId senderId senderName message time type createdAt editedAt')
            .lean();
        return res.status(200).json({ success: true, messages });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logError('message.search_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to search messages' });
    }
};

const validReactions = new Set(['👍', '❤️', '😂', '😮', '😢', '🙏']);

export const toggleMessageReaction = async (req, res) => {
    const { conversationType, conversationId, messageId, emoji } = req.body || {};
    if (typeof messageId !== 'string' || !messageId || !validReactions.has(emoji)) {
        return res.status(400).json({ success: false, message: 'Invalid message reaction' });
    }
    try {
        const authorized = await authorizeConversation(req, conversationType, conversationId);
        const canonicalId = typeof authorized === 'string' ? authorized : authorized.conversationId;
        const message = await Message.findOne({ conversationId: canonicalId, messageId }).lean();
        if (!message) return res.status(404).json({ success: false, message: 'Message not found' });
        if (conversationType === 'direct' &&
            message.senderId !== req.auth.emailId && message.recipientId !== req.auth.emailId) {
            return res.status(403).json({ success: false, message: 'You cannot react to this message' });
        }
        if (message.isDeleted) {
            return res.status(400).json({ success: false, message: 'Deleted messages cannot be reacted to' });
        }

        const otherReactions = {
            $filter: {
                input: { $ifNull: ['$reactions', []] },
                as: 'reaction',
                cond: { $ne: ['$$reaction.userId', req.auth.emailId] }
            }
        };
        const updated = await Message.findOneAndUpdate(
            { _id: message._id },
            [{
                $set: {
                    reactions: {
                        $let: {
                            vars: {
                                mine: {
                                    $filter: {
                                        input: { $ifNull: ['$reactions', []] },
                                        as: 'reaction',
                                        cond: { $eq: ['$$reaction.userId', req.auth.emailId] }
                                    }
                                }
                            },
                            in: {
                                $cond: [
                                    {
                                        $and: [
                                            { $gt: [{ $size: '$$mine' }, 0] },
                                            { $eq: [{ $arrayElemAt: ['$$mine.emoji', 0] }, emoji] }
                                        ]
                                    },
                                    otherReactions,
                                    {
                                        $concatArrays: [
                                            otherReactions,
                                            [{
                                                userId: { $literal: req.auth.emailId },
                                                emoji: { $literal: emoji },
                                                createdAt: new Date()
                                            }]
                                        ]
                                    }
                                ]
                            }
                        }
                    }
                }
            }],
            { new: true, projection: { reactions: 1 } }
        ).lean();
        const payload = {
            conversationType,
            conversationId,
            messageId,
            reactions: updated.reactions || []
        };
        emitMessageChange(message, 'messageReactionsUpdated', payload);
        return res.status(200).json({ success: true, reactions: payload.reactions });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logError('message.reaction_update_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to update reaction' });
    }
};

export const editMessage = async (req, res) => {
    const { conversationType, conversationId, messageId, message: rawMessage } = req.body || {};
    const message = typeof rawMessage === 'string' ? rawMessage.trim() : '';
    if (typeof messageId !== 'string' || !messageId || messageId.length > 128 ||
        !message || message.length > 10000) {
        return res.status(400).json({
            success: false,
            message: 'Enter a valid message (1-10,000 characters)'
        });
    }

    try {
        const authorized = await authorizeConversation(req, conversationType, conversationId);
        const canonicalId = typeof authorized === 'string' ? authorized : authorized.conversationId;
        const existing = await Message.findOne({ conversationId: canonicalId, messageId }).lean();
        if (!existing) {
            return res.status(404).json({ success: false, message: 'Message not found' });
        }
        if (existing.senderId !== req.auth.emailId) {
            return res.status(403).json({ success: false, message: 'Only the sender can edit this message' });
        }
        if (existing.isDeleted) {
            return res.status(400).json({ success: false, message: 'Deleted messages cannot be edited' });
        }
        if (!['text', 'Normal Message'].includes(existing.type)) {
            return res.status(400).json({ success: false, message: 'Only text messages can be edited' });
        }

        const editedAt = new Date();
        const updated = await Message.findOneAndUpdate(
            { _id: existing._id, senderId: req.auth.emailId, isDeleted: { $ne: true } },
            { $set: { message, editedAt } },
            { new: true }
        ).lean();
        if (!updated) {
            return res.status(409).json({
                success: false,
                message: 'This message can no longer be edited'
            });
        }

        if (conversationType === 'direct') {
            await UndeliverdMessage.updateOne({
                senderId: updated.senderId,
                messageStoreId: updated.recipientId,
                clientMessageId: updated.messageId
            }, {
                $set: { message, editedAt }
            });
        }

        const payload = {
            conversationType,
            conversationId,
            messageId,
            message,
            editedAt
        };
        emitMessageChange(updated, 'messageEdited', payload);
        return res.status(200).json({ success: true, message, editedAt });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logError('message.edit_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to edit message' });
    }
};

export const moderateMessage = async (req, res) => {
    const { conversationType, conversationId, messageId, action, reason } = req.body || {};
    if (typeof messageId !== 'string' || !messageId ||
        !['delete', 'report'].includes(action)) {
        return res.status(400).json({ success: false, message: 'Invalid moderation request' });
    }
    if (action === 'report' && !['spam', 'harassment', 'inappropriate', 'other'].includes(reason)) {
        return res.status(400).json({ success: false, message: 'Select a valid report reason' });
    }

    try {
        const authorized = await authorizeConversation(req, conversationType, conversationId);
        const canonicalId = typeof authorized === 'string' ? authorized : authorized.conversationId;
        const message = await Message.findOne({ conversationId: canonicalId, messageId });
        if (!message) return res.status(404).json({ success: false, message: 'Message not found' });
        if (conversationType === 'direct' &&
            message.senderId !== req.auth.emailId && message.recipientId !== req.auth.emailId) {
            return res.status(403).json({ success: false, message: 'You cannot moderate this message' });
        }

        if (action === 'report') {
            await MessageReport.updateOne(
                { conversationId: canonicalId, messageId, reportedBy: req.auth.emailId },
                {
                    $setOnInsert: {
                        messageId,
                        conversationId: canonicalId,
                        reportedBy: req.auth.emailId,
                        reason
                    }
                },
                { upsert: true }
            );
            return res.status(200).json({ success: true, message: 'Report submitted for review' });
        }

        const groupAdmin = conversationType === 'group' &&
            authorized.group.admins.includes(req.auth.emailId);
        if (message.senderId !== req.auth.emailId && !groupAdmin) {
            return res.status(403).json({
                success: false,
                message: 'Only the sender or a group admin can delete this message'
            });
        }
        if (!message.isDeleted) {
            message.message = 'This message was deleted';
            message.isDeleted = true;
            message.deletedAt = new Date();
            message.deletedBy = req.auth.emailId;
            message.reactions = [];
            await message.save();
            if (conversationType === 'direct') {
                await UndeliverdMessage.updateOne({
                    senderId: message.senderId,
                    messageStoreId: message.recipientId,
                    clientMessageId: message.messageId
                }, {
                    $set: { message: 'This message was deleted' }
                });
            }
            const replies = await Message.find({
                conversationId: canonicalId,
                'replyTo.messageId': messageId
            }).lean();
            await Message.updateMany({
                conversationId: canonicalId,
                'replyTo.messageId': messageId
            }, {
                $set: { 'replyTo.message': 'This message was deleted' }
            });
            replies.forEach((reply) => emitMessageChange(
                reply,
                'messageReplyRedacted',
                { conversationId, repliedToMessageId: messageId }
            ));
        }

        const payload = {
            conversationType,
            conversationId,
            messageId,
            message: message.message,
            isDeleted: true,
            reactions: []
        };
        emitMessageChange(message, 'messageModerated', payload);
        return res.status(200).json({ success: true, message: payload.message });
    } catch (error) {
        if (error.statusCode) {
            return res.status(error.statusCode).json({ success: false, message: error.message });
        }
        logError('message.moderation_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to moderate message' });
    }
};

export const getGroupMessageReports = async (req, res) => {
    const { groupId } = req.body || {};
    if (!mongoose.isValidObjectId(groupId)) {
        return res.status(400).json({ success: false, message: 'A valid group is required' });
    }
    try {
        const group = await Group.findOne({
            _id: groupId,
            members: req.auth.emailId,
            admins: req.auth.emailId
        }).select('_id');
        if (!group) {
            return res.status(403).json({ success: false, message: 'Only group admins can review reports' });
        }
        const conversationId = makeGroupConversationId(group._id.toString());
        const reports = await MessageReport.find({ conversationId, status: 'open' })
            .sort({ createdAt: 1 })
            .limit(50)
            .lean();
        const messages = await Message.find({
            conversationId,
            messageId: { $in: reports.map((report) => report.messageId) }
        }).select('messageId senderId senderName message isDeleted').lean();
        const messagesById = new Map(messages.map((message) => [message.messageId, message]));
        return res.status(200).json({
            success: true,
            reports: reports.map((report) => ({
                ...report,
                message: messagesById.get(report.messageId) || null
            }))
        });
    } catch (error) {
        logError('message.reports_fetch_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to load message reports' });
    }
};

export const resolveGroupMessageReport = async (req, res) => {
    const { groupId, reportId, status } = req.body || {};
    if (!mongoose.isValidObjectId(groupId) || !mongoose.isValidObjectId(reportId) ||
        !['dismissed', 'actioned'].includes(status)) {
        return res.status(400).json({ success: false, message: 'Invalid report review' });
    }
    try {
        const group = await Group.findOne({
            _id: groupId,
            members: req.auth.emailId,
            admins: req.auth.emailId
        }).select('_id');
        if (!group) {
            return res.status(403).json({ success: false, message: 'Only group admins can review reports' });
        }
        const result = await MessageReport.updateOne({
            _id: reportId,
            conversationId: makeGroupConversationId(group._id.toString()),
            status: 'open'
        }, { $set: { status } });
        if (!result.matchedCount) {
            return res.status(404).json({ success: false, message: 'Open report not found' });
        }
        return res.status(200).json({ success: true });
    } catch (error) {
        logError('message.report_review_failed', error, { requestId: req.requestId });
        return res.status(500).json({ success: false, message: 'Unable to review report' });
    }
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
