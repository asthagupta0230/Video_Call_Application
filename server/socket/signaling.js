
import { randomUUID } from "crypto";

const activeCalls = new Map();
const pendingCalls = new Map();
const userCalls = new Map();

const CALL_TIMEOUT = 30 * 1000;
const RECONNECT_TIMEOUT = 15 * 1000;

export const registerSignaling = (io) => {

    const getParticipant = (call, userId) => {
        if (call.callerUserId === userId) return "caller";
        if (call.receiverUserId === userId) return "receiver";
        return null;
    };

    const getPeer = (call, role) => {
        return role === "caller"
            ? {
                userId: call.receiverUserId,
                socketId: call.receiverSocketId
            }
            : {
                userId: call.callerUserId,
                socketId: call.callerSocketId
            };
    };

    const getSocketId = (call, role) => {
        return role === "caller"
            ? call.callerSocketId
            : call.receiverSocketId;
    };

    const setSocketId = (call, role, socketId) => {
        if (role === "caller") {
            call.callerSocketId = socketId;
        } else {
            call.receiverSocketId = socketId;
        }
    };

    const getCall = (callId, socket) => {
        const call = activeCalls.get(callId) ||
            pendingCalls.get(callId);

        if (!call || !getParticipant(call, socket.data.userId)) {
            return null;
        }

        return call;
    };

    const clearCall = (call) => {
        if (!call) return;

        clearTimeout(call.pendingTimer);

        for (const timer of call.disconnectTimers.values()) {
            clearTimeout(timer);
        }

        activeCalls.delete(call.callId);
        pendingCalls.delete(call.callId);

        if (userCalls.get(call.callerUserId) === call.callId) {
            userCalls.delete(call.callerUserId);
        }

        if (userCalls.get(call.receiverUserId) === call.callId) {
            userCalls.delete(call.receiverUserId);
        }

        const caller = io.sockets.sockets.get(call.callerSocketId);
        const receiver = io.sockets.sockets.get(call.receiverSocketId);

        if (caller) caller.data.callId = null;
        if (receiver) receiver.data.callId = null;
    };

    const emitToPeer = (call, role, event, payload = {}) => {
        const peer = getPeer(call, role);

        if (peer.socketId) {
            io.to(peer.socketId).emit(event, {
                callId: call.callId,
                ...payload
            });
        }
    };

    const handleDisconnect = (call, role, disconnectedSocketId) => {
        if (!call) return;

        // Ignore an old socket disconnecting after a new socket
        // has already resumed the same call.
        if (getSocketId(call, role) !== disconnectedSocketId) {
            return;
        }

        setSocketId(call, role, null);

        call.disconnectedUsers.add(
            role === "caller"
                ? call.callerUserId
                : call.receiverUserId
        );

        emitToPeer(call, role, "call-peer-disconnected", {
            userId: role === "caller"
                ? call.callerUserId
                : call.receiverUserId
        });

        clearTimeout(call.disconnectTimers.get(role));

        const timer = setTimeout(() => {

            if (!activeCalls.has(call.callId) &&
                !pendingCalls.has(call.callId)) {
                return;
            }

            if (getSocketId(call, role) !== null) return;

            emitToPeer(call, role, "call-ended", {
                reason: "connection-lost"
            });

            console.log(
                "Call removed after reconnection timeout:",
                call.callId
            );

            clearCall(call);

        }, RECONNECT_TIMEOUT);

        call.disconnectTimers.set(role, timer);

        console.log(
            "Call participant disconnected. Waiting for reconnection:",
            call.callId,
            role
        );
    };

    io.on("connection", (socket) => {

        const userId = socket.data.userId;

        if (!userId) {
            console.error("Unauthenticated socket rejected:", socket.id);
            socket.disconnect(true);
            return;
        }

        socket.join(`user:${userId}`);

        console.log("Authenticated user connected:", userId);
        console.log("Socket ID:", socket.id);

        // Resume an existing call after Socket.IO reconnects.
        const existingCallId = userCalls.get(userId);

        if (existingCallId) {

            const call = activeCalls.get(existingCallId) ||
                pendingCalls.get(existingCallId);

            if (call) {

                const role = getParticipant(call, userId);

                if (role) {

                    const oldSocketId = getSocketId(call, role);

                    if (oldSocketId) {
                        const oldSocket =
                            io.sockets.sockets.get(oldSocketId);

                        if (oldSocket && oldSocket.id !== socket.id) {
                            oldSocket.data.callId = null;
                        }
                    }

                    setSocketId(call, role, socket.id);
                    socket.data.callId = call.callId;

                    clearTimeout(call.disconnectTimers.get(role));
                    call.disconnectTimers.delete(role);

                    call.disconnectedUsers.delete(userId);

                    const peer = getPeer(call, role);

                    socket.emit("call-session-resumed", {
                        callId: call.callId,
                        peerSocketId: peer.socketId,
                        role,
                        status: call.status
                    });

                    if (peer.socketId) {
                        io.to(peer.socketId).emit(
                            "call-peer-reconnected",
                            {
                                callId: call.callId,
                                peerSocketId: socket.id,
                                userId
                            }
                        );
                    }

                    console.log(
                        "Call session resumed:",
                        call.callId,
                        userId
                    );
                }
            }
        }

        // Start outgoing call
        socket.on("call-user", async ({ targetUserId }) => {

            try {

                if (
                    !targetUserId ||
                    typeof targetUserId !== "string" ||
                    targetUserId === userId
                ) {
                    socket.emit("user-not-found");
                    return;
                }

                if (userCalls.has(userId)) {
                    socket.emit("user-busy");
                    return;
                }

                const targetSockets = await io
                    .in(`user:${targetUserId}`)
                    .fetchSockets();

                if (targetSockets.length === 0) {
                    socket.emit("user-not-found");
                    return;
                }

                if (userCalls.has(targetUserId)) {
                    socket.emit("user-busy");
                    return;
                }

                const receiver = targetSockets[0];

                const callId = randomUUID();

                const call = {
                    callId,
                    callerUserId: userId,
                    receiverUserId: targetUserId,
                    callerSocketId: socket.id,
                    receiverSocketId: receiver.id,
                    status: "ringing",
                    disconnectedUsers: new Set(),
                    disconnectTimers: new Map(),
                    pendingTimer: null
                };

                pendingCalls.set(callId, call);

                userCalls.set(userId, callId);
                userCalls.set(targetUserId, callId);

                socket.data.callId = callId;
                receiver.data.callId = callId;

                socket.emit("call-ringing", {
                    callId,
                    receiverSocketId: receiver.id
                });

                receiver.emit("incoming-call", {
                    callId,
                    callerId: userId,
                    callerSocketId: socket.id,
                    callerName: socket.data.email
                });

                call.pendingTimer = setTimeout(() => {

                    if (pendingCalls.has(callId)) {

                        emitToPeer(call, "caller", "call-timeout");
                        emitToPeer(call, "receiver", "call-ended", {
                            reason: "no-answer"
                        });

                        clearCall(call);

                        console.log("Call timed out:", callId);
                    }

                }, CALL_TIMEOUT);

                console.log("Call ringing:", callId);

            } catch (error) {
                console.error("Call error:", error);
            }
        });

        // Accept incoming call
        socket.on("accept-call", ({ callId }) => {

            const call = pendingCalls.get(callId);

            if (
                !call ||
                call.receiverUserId !== userId ||
                call.receiverSocketId !== socket.id
            ) {
                socket.emit("user-busy");
                return;
            }

            clearTimeout(call.pendingTimer);

            call.pendingTimer = null;
            call.status = "active";

            pendingCalls.delete(callId);
            activeCalls.set(callId, call);

            const callerSocket =
                io.sockets.sockets.get(call.callerSocketId);

            if (callerSocket) {
                callerSocket.data.callId = callId;
            }

            socket.emit("call-accepted-confirmation", { callId });

            if (callerSocket) {
                callerSocket.emit("call-accepted", {
                    callId,
                    receiverSocketId: socket.id
                });
            }

            console.log("Call accepted:", callId);
        });

        // Reject incoming call
        socket.on("reject-call", ({ callId }) => {

            const call = pendingCalls.get(callId);

            if (
                !call ||
                call.receiverUserId !== userId
            ) {
                return;
            }

            emitToPeer(call, "receiver", "call-rejected");

            clearCall(call);

            console.log("Call rejected:", callId);
        });

        // WebRTC offer
        socket.on("webrtc-offer", ({ callId, offer }) => {

            const call = getCall(callId, socket);

            if (!call || call.status !== "active") return;

            const role = getParticipant(call, userId);
            const peer = getPeer(call, role);

            if (!peer.socketId || call.disconnectedUsers.size > 0) {
                return;
            }

            io.to(peer.socketId).emit("webrtc-offer", {
                callId,
                offer,
                senderId: socket.id
            });
        });

        // WebRTC answer
        socket.on("webrtc-answer", ({ callId, answer }) => {

            const call = getCall(callId, socket);

            if (!call || call.status !== "active") return;

            const role = getParticipant(call, userId);
            const peer = getPeer(call, role);

            if (!peer.socketId || call.disconnectedUsers.size > 0) {
                return;
            }

            io.to(peer.socketId).emit("webrtc-answer", {
                callId,
                answer,
                senderId: socket.id
            });
        });

        // ICE candidate
        socket.on("ice-candidate", ({ callId, candidate }) => {

            const call = getCall(callId, socket);

            if (!call || call.status !== "active") return;

            const role = getParticipant(call, userId);
            const peer = getPeer(call, role);

            if (!peer.socketId || call.disconnectedUsers.size > 0) {
                return;
            }

            io.to(peer.socketId).emit("ice-candidate", {
                callId,
                candidate,
                senderId: socket.id
            });
        });

        // End call
        socket.on("end-call", ({ callId } = {}) => {

            const id = callId || userCalls.get(userId);

            const call = activeCalls.get(id) ||
                pendingCalls.get(id);

            if (!call || !getParticipant(call, userId)) return;

            const role = getParticipant(call, userId);

            emitToPeer(call, role, "call-ended", {
                reason: "user-ended"
            });

            clearCall(call);

            console.log("Call ended:", id);
        });

        // Disconnect
        socket.on("disconnect", () => {

            console.log("User disconnected:", userId, socket.id);

            const callId = userCalls.get(userId);

            if (!callId) return;

            const call = activeCalls.get(callId) ||
                pendingCalls.get(callId);

            if (!call) return;

            const role = getParticipant(call, userId);

            if (!role || getSocketId(call, role) !== socket.id) {
                return;
            }

            handleDisconnect(call, role, socket.id);
        });
    });
};
