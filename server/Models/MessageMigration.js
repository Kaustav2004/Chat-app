import mongoose from 'mongoose';

const messageMigrationSchema = new mongoose.Schema({
    _id: {
        type: String
    },
    completedAt: {
        type: Date,
        required: true
    }
}, { versionKey: false });

const MessageMigration = mongoose.model('MessageMigration', messageMigrationSchema);
export default MessageMigration;
