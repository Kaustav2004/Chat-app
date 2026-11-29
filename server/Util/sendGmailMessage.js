import { google } from 'googleapis';
import dotenv from 'dotenv';

dotenv.config();

const encodeHeader = (value) => `=?UTF-8?B?${Buffer.from(value, 'utf8').toString('base64')}?=`;

const encodeBody = (value) => (
    Buffer.from(value, 'utf8').toString('base64').match(/.{1,76}/g)?.join('\r\n') ?? ''
);

const sendGmailMessage = async ({ to, subject, text, html }) => {
    const {
        GMAIL_CLIENT_ID,
        GMAIL_CLIENT_SECRET,
        GMAIL_REFRESH_TOKEN,
        GMAIL_USER,
        SENDER_NAME = 'Connekt',
    } = process.env;

    if (!GMAIL_CLIENT_ID || !GMAIL_CLIENT_SECRET || !GMAIL_REFRESH_TOKEN || !GMAIL_USER) {
        throw new Error('Gmail API OAuth environment variables are not configured');
    }

    if ([to, subject, GMAIL_USER, SENDER_NAME].some((value) => /[\r\n]/.test(value))) {
        throw new Error('Email headers contain invalid line breaks');
    }

    const oauth2Client = new google.auth.OAuth2(GMAIL_CLIENT_ID, GMAIL_CLIENT_SECRET);
    oauth2Client.setCredentials({ refresh_token: GMAIL_REFRESH_TOKEN });

    const boundary = `connekt_${Date.now()}_${Math.random().toString(16).slice(2)}`;
    const rawMessage = [
        `From: ${encodeHeader(SENDER_NAME)} <${GMAIL_USER}>`,
        `To: ${to}`,
        `Subject: ${encodeHeader(subject)}`,
        'MIME-Version: 1.0',
        `Content-Type: multipart/alternative; boundary="${boundary}"`,
        '',
        `--${boundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBody(text),
        `--${boundary}`,
        'Content-Type: text/html; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        encodeBody(html),
        `--${boundary}--`,
    ].join('\r\n');

    const gmail = google.gmail({ version: 'v1', auth: oauth2Client });
    const response = await gmail.users.messages.send({
        userId: 'me',
        requestBody: {
            raw: Buffer.from(rawMessage, 'utf8').toString('base64url'),
        },
    });

    return response.data;
};

export default sendGmailMessage;
