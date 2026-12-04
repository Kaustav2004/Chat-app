import mongoose from 'mongoose';

const messageSchema = new mongoose.Schema({
    conversationType: {
        type: String,
        enum: ['direct', 'group'],
        required: true
    },
    conversationId: {
        type: String,
        required: true
    },
    senderId: {
        type: String,
        required: true
    },
    senderName: {
        type: String,
        required: true
    },
    recipientId: {
        type: String
    },
    messageId: {
        type: String,
        required: true
    },
    message: {
        type: String,
        required: true
    },
    time: {
        type: String,
        required: true
    },
    type: {
        type: String,
        required: true
    },
    replyTo: {
        type: new mongoose.Schema({
            messageId: String,
            senderId: String,
            senderName: String,
            message: String
        }, { _id: false }),
    },
    reactions: [{
        userId: { type: String, required: true },
        emoji: { type: String, required: true },
        createdAt: { type: Date, default: Date.now }
    }],
    isDeleted: {
        type: Boolean,
        default: false
    },
    editedAt: Date,
    deletedAt: Date,
    deletedBy: String,
    isSeen: {
        type: Boolean,
        default: false
    },
    deliveredAt: {
        type: Date,
        default: null
    },
    createdAt: {
        type: Date,
        default: Date.now
    }
}, { versionKey: false });

messageSchema.index(
    { conversationId: 1, senderId: 1, messageId: 1 },
    { unique: true, name: 'unique_sender_message_per_conversation' }
);
messageSchema.index(
    { conversationId: 1, createdAt: -1, _id: -1 },
    { name: 'conversation_history_cursor' }
);
messageSchema.index(
    { conversationId: 1, message: 'text' },
    { name: 'conversation_message_search' }
);

const Message = mongoose.model('Message', messageSchema);
export default Message;
