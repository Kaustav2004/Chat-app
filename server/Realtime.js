let io;

export const registerSocketServer = (socketServer) => {
    io = socketServer;
};

export const disconnectUserSockets = (emailId) => {
    if (!io) return;
    io.in(emailId).disconnectSockets(true);
    io.emit('currStatus', { userId: emailId, status: 'offline' });
};

export const emitToRoom = (roomId, event, payload) => {
    if (!io) return false;
    io.to(roomId).emit(event, payload);
    return true;
};

export const removeUserFromRoom = (userId, roomId, event, payload) => {
    if (!io) return false;
    io.in(userId).socketsLeave(roomId);
    io.to(userId).emit(event, payload);
    return true;
};
