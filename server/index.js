import express from 'express';
import { createServer } from 'node:http';
import { Server } from 'socket.io';
import cors from 'cors';
import dbConnect from './Config/Database.js';
import authRoutes from './Routes/authRoutes.js';
import chatRoutes from './Routes/chatRoutes.js';
import dotenv from 'dotenv';
import User from './Models/User.js';
import Group from './Models/Group.js';
import authenticateSocket from './Middleware/authenticateSocket.js';
import { registerSocketServer } from './Realtime.js';
import { persistDirectMessage, persistGroupMessage } from './Services/messageStore.js';
import { healthCheck } from './Controllers/Health.js';

dotenv.config();

const app = express();
app.set('trust proxy', 1);
// Create server

const corsOptions = {
  origin: '*',
  methods: ['GET', 'POST', 'PUT', 'DELETE'],
  credentials: true,
  exposedHeaders: ['Retry-After'],
};

// Express CORS
app.use(cors(corsOptions));


const server = createServer(app);
// Socket.IO CORS
const io = new Server(server, {
  cors: corsOptions,
});

registerSocketServer(io);
io.use(authenticateSocket);

// Middlewares

app.use('/uploads', express.static('uploads'));

app.use(express.json());

// app.use(cors({
//   origin: '*',
//   methods: ['GET', 'POST', 'PUT', 'DELETE'],
//   credentials: true,
// }));
// app.use(cors());

// Default route
app.get('/', (req, res) => {
  res.send(`Home Backend`);
});
app.get('/healthz', healthCheck);

// Use the routes
app.use("/api/v1", authRoutes);
app.use("/api/v1", chatRoutes);

io.on('connection', (socket) => {
  const user = socket.data.user;
  socket.join(user.emailId);
  const tokenExpiryTimer = setTimeout(
    () => socket.disconnect(true),
    Math.max(0, user.expiresAt - Date.now())
  );

  User.findByIdAndUpdate(user.id, {
    socketId: socket.id,
    socketIdExpiry: new Date(Date.now() + 12 * 60 * 60 * 1000),
    currStatus: 'online'
  }).then(() => {
    io.emit('currStatus', { userId: user.emailId, status: 'online' });
  }).catch((error) => {
    console.error('Unable to update socket presence:', error);
    socket.disconnect(true);
  });

  socket.on('joinRoom', async ({ roomId } = {}) => {
    if (typeof roomId !== 'string' || !roomId) return;
    if (roomId === user.emailId) {
      socket.join(user.emailId);
      return;
    }

    try {
      const group = await Group.findOne({ _id: roomId, members: user.emailId }).select('_id');
      if (!group) {
        socket.emit('roomError', { message: 'You are not allowed to join this room' });
        return;
      }
      socket.join(group._id.toString());
    } catch (error) {
      console.error('Unable to authorize room join:', error);
      socket.emit('roomError', { message: 'Unable to join this room' });
    }
  });

  socket.on('notify', async ({ emailId, groupId } = {}) => {
    if (typeof emailId !== 'string' || typeof groupId !== 'string') return;
    try {
      const group = await Group.findOne({
        _id: groupId,
        members: user.emailId,
        admins: user.emailId
      }).select('groupName members');
      if (!group || !group.members.includes(emailId)) return;
      io.to(emailId).emit('addGroup', { groupName: group.groupName, groupId: group._id });
    } catch (error) {
      console.error('Unable to authorize group notification:', error);
    }
  });

  socket.on('sendGroupMessage', async ({ messageId, groupName, message, time, type } = {}, acknowledge) => {
    try {
      const result = await persistGroupMessage({
        sender: user,
        groupId: groupName,
        payload: { messageId, message, time, type }
      });
      io.to(result.groupId).emit('receiveGroupMessage', {
        messageId: result.message.messageId,
        sender: user.emailId,
        senderEmail: user.emailId,
        message: result.message.message,
        groupName: result.groupId,
        time: result.message.time,
        createdAt: result.message.createdAt,
        fullName: user.fullName,
        type: result.message.type
      });
      if (typeof acknowledge === 'function') acknowledge({ success: true });
    } catch (error) {
      console.error('Unable to authorize group message:', error);
      if (typeof acknowledge === 'function') {
        acknowledge({ success: false, message: error.message || 'Unable to send group message' });
      }
    }
  });

  socket.on('disableUser', async ({ groupName, user: targetEmail } = {}) => {
    if (typeof targetEmail !== 'string' || typeof groupName !== 'string') return;
    try {
      const group = await Group.findOne({
        _id: groupName,
        admins: user.emailId,
        members: { $ne: targetEmail }
      }).select('_id');
      if (!group || typeof targetEmail !== 'string') return;
      io.to(targetEmail).emit('disableGroup', { groupName: group._id.toString() });
    } catch (error) {
      console.error('Unable to authorize group removal notice:', error);
    }
  });

  socket.on('sendMessage', async ({ messageId, receiver, message, time, type } = {}, acknowledge) => {
    if (!messageId || typeof receiver !== 'string' || typeof message !== 'string' || !message ||
        typeof time !== 'string' || typeof type !== 'string') {
      if (typeof acknowledge === 'function') acknowledge({ success: false, message: 'Invalid message' });
      return;
    }

    try {
      const result = await persistDirectMessage({
        sender: user,
        recipientEmail: receiver,
        payload: { messageId, message, time, type }
      });

      if (result.pending) {
        io.to(result.recipientId).emit('receiveMessage', {
          messageId: result.message.messageId,
          sender: user.emailId,
          senderEmail: user.emailId,
          message: result.message.message,
          time: result.message.time,
          type: result.message.type,
          fullName: user.fullName,
          isSeen: result.message.isSeen,
          createdAt: result.message.createdAt,
          deliveryId: result.deliveryId
        });
      }
      if (typeof acknowledge === 'function') acknowledge({ success: true });
    } catch (error) {
      console.error('Unable to deliver direct message:', error);
      if (typeof acknowledge === 'function') acknowledge({ success: false, message: 'Unable to send message' });
    }
  });

  socket.on('seenUpdate', async ({ messageId, receiver, sender } = {}) => {
    if (!messageId || typeof receiver !== 'string' || sender !== user.emailId) return;

    try {
      const recipient = await User.findOne({ emailId: receiver }).select('emailId');
      if (!recipient) return;
      io.to(recipient.emailId).emit('updateMessage', {
        messageId,
        sender: user.emailId
      });
    } catch (error) {
      console.error('Unable to deliver read receipt:', error);
    }
  });

  socket.on('logout', async (acknowledge) => {
    try {
      const result = await User.findByIdAndUpdate(
        user.id,
        {
          $set: {
            socketId: 'None',
            socketIdExpiry: new Date(0),
            currStatus: 'offline'
          },
          $inc: { tokenVersion: 1 }
        },
        { new: true }
      );
      if (result) {
        if (typeof acknowledge === 'function') acknowledge({ success: true });
        io.in(user.emailId).disconnectSockets(true);
        io.emit('currStatus', { userId: user.emailId, status: 'offline' });
        return;
      }
      if (typeof acknowledge === 'function') acknowledge({ success: false });
      socket.disconnect(true);
    } catch (error) {
      console.error('Unable to complete socket logout:', error);
      if (typeof acknowledge === 'function') acknowledge({ success: false });
    }
  });

  socket.on('disconnect', async () => {
    clearTimeout(tokenExpiryTimer);

    try {
      const result = await User.findOneAndUpdate(
        { _id: user.id, socketId: socket.id },
        {
          socketId: 'None',
          socketIdExpiry: new Date(0),
          currStatus: 'offline'
        }
      );
      if (result) {
        io.emit('currStatus', { userId: user.emailId, status: 'offline' });
      }
    } catch (error) {
      console.error('Unable to clear socket presence:', error);
    }
  });
});

// dbConnect
dbConnect();

// Start the server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
