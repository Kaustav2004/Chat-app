import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import Group from '../Models/Group.js';
import Message from '../Models/Message.js';
import MessageMigration from '../Models/MessageMigration.js';
import { getConversationHistory } from '../Controllers/Messages.js';

const originalGroupFindOne = Group.findOne;
const originalMessageFind = Message.find;
const originalMigrationExists = MessageMigration.exists;
const groupId = '507f1f77bcf86cd799439013';
const messages = [
    { _id: '507f1f77bcf86cd799439101', createdAt: new Date('2026-01-01T00:00:00Z'), messageId: 'one' },
    { _id: '507f1f77bcf86cd799439102', createdAt: new Date('2026-01-02T00:00:00Z'), messageId: 'two' },
    { _id: '507f1f77bcf86cd799439103', createdAt: new Date('2026-01-03T00:00:00Z'), messageId: 'three' }
].map((message) => ({
    ...message,
    conversationId: `group:${groupId}`,
    senderId: 'member@example.test',
    senderName: 'Member',
    message: message.messageId,
    time: message.createdAt.toISOString(),
    type: 'text'
}));

afterEach(() => {
    Group.findOne = originalGroupFindOne;
    Message.find = originalMessageFind;
    MessageMigration.exists = originalMigrationExists;
});

const invoke = async (body) => {
    const req = {
        auth: { userId: '507f1f77bcf86cd799439011', emailId: 'member@example.test' },
        body
    };
    const res = {
        statusCode: 200,
        status(code) {
            this.statusCode = code;
            return this;
        },
        json(bodyValue) {
            this.body = bodyValue;
            return this;
        }
    };
    await getConversationHistory(req, res);
    return res;
};

test('returns chronological pages and a cursor for older messages', async () => {
    Group.findOne = () => ({
        select: async () => ({ _id: groupId })
    });
    MessageMigration.exists = async () => true;
    Message.find = (query) => {
        const cursorDate = query.$or?.[0]?.createdAt?.$lt;
        const cursorId = query.$or?.[1]?._id?.$lt?.toString();
        const matching = messages
            .filter((message) => message.conversationId === query.conversationId)
            .filter((message) => !cursorDate ||
                message.createdAt < cursorDate ||
                (message.createdAt.getTime() === cursorDate.getTime() && message._id < cursorId))
            .sort((first, second) =>
                second.createdAt.getTime() - first.createdAt.getTime() || second._id.localeCompare(first._id)
            );
        const queryBuilder = {
            sort() {
                return this;
            },
            limit(value) {
                this.pageLimit = value;
                return this;
            },
            lean() {
                return Promise.resolve(matching.slice(0, this.pageLimit));
            }
        };
        return queryBuilder;
    };

    const firstPage = await invoke({ conversationType: 'group', conversationId: groupId, limit: 2 });
    assert.equal(firstPage.statusCode, 200);
    assert.deepEqual(firstPage.body.messages.map((message) => message.messageId), ['two', 'three']);
    assert.equal(firstPage.body.hasMore, true);
    assert.ok(firstPage.body.nextCursor);

    const secondPage = await invoke({
        conversationType: 'group',
        conversationId: groupId,
        limit: 2,
        before: firstPage.body.nextCursor
    });
    assert.equal(secondPage.statusCode, 200);
    assert.deepEqual(secondPage.body.messages.map((message) => message.messageId), ['one']);
    assert.equal(secondPage.body.hasMore, false);
    assert.equal(secondPage.body.nextCursor, null);
});
