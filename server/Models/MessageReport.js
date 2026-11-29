import mongoose from 'mongoose';

const messageReportSchema = new mongoose.Schema({
    messageId: { type: String, required: true },
    conversationId: { type: String, required: true },
    reportedBy: { type: String, required: true },
    reason: {
        type: String,
        enum: ['spam', 'harassment', 'inappropriate', 'other'],
        required: true
    },
    status: {
        type: String,
        enum: ['open', 'reviewed', 'dismissed', 'actioned'],
        default: 'open'
    },
    createdAt: { type: Date, default: Date.now }
}, { versionKey: false });

messageReportSchema.index(
    { conversationId: 1, messageId: 1, reportedBy: 1 },
    { unique: true, name: 'one_report_per_user_per_message' }
);
messageReportSchema.index(
    { status: 1, createdAt: 1 },
    { name: 'open_message_reports' }
);

const MessageReport = mongoose.model('MessageReport', messageReportSchema);
export default MessageReport;
