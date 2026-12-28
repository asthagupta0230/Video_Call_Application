
import { io } from "socket.io-client";

const SOCKET_URL =
    import.meta.env.VITE_SOCKET_URL ||
    "http://localhost:5000";

const socket = io(SOCKET_URL, {
    autoConnect: false,

    transports: ["websocket", "polling"],

    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 1000,
    reconnectionDelayMax: 5000,
    randomizationFactor: 0.5,

    timeout: 20000,

    auth: (cb) => {
        cb({
            token: sessionStorage.getItem("token")
        });
    }
});

socket.on("connect", () => {
    console.log("Socket connected:", socket.id);
});

socket.on("disconnect", (reason) => {
    console.warn("Socket disconnected:", reason);
});

socket.on("connect_error", (error) => {
    console.error("Socket connection error:", error.message);
});

socket.io.on("reconnect_attempt", (attempt) => {
    console.log("Socket reconnection attempt:", attempt);
});

socket.io.on("reconnect", (attempt) => {
    console.log("Socket reconnected after attempts:", attempt);
});

export default socket;
