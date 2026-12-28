
import jwt from "jsonwebtoken";

const socketAuthMiddleware = (socket, next) => {
    try {
        const token = socket.handshake.auth?.token;

        if (!token) {
            return next(new Error("Authentication token required"));
        }

        const decoded = jwt.verify(
            token,
            process.env.JWT_SECRET
        );

  if (
    typeof decoded.id !== "string" ||
    !decoded.id.trim() ||
    typeof decoded.email !== "string" ||
    !decoded.email.trim()
) {
    return next(new Error("Invalid user identity"));
}

        // Store verified identity on the socket
        socket.data.userId = decoded.id;
        socket.data.email = decoded.email;

        next();

    } catch (error) {
        console.error("Socket authentication failed:", error.message);

        next(new Error("Invalid or expired authentication token"));
    }
};

export default socketAuthMiddleware;
