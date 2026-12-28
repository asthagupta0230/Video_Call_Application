import express from "express";
import http from "http";
import cors from "cors";
import { Server } from "socket.io";
import dotenv from "dotenv";
import pool from "./config/db.js";
import { registerSignaling } from "./socket/signaling.js";
import authRoutes from "./routes/authRoutes.js";
import authMiddleware from "./middleware/authMiddleware.js";
import socketAuthMiddleware from "./middleware/socketAuthMiddleware.js";
dotenv.config();
if (!process.env.JWT_SECRET) {
    throw new Error("JWT_SECRET is missing from .env");
}
else {
    console.log("JWT_SECRET configured: true");
}
const app = express();

app.use(cors({
    origin: "http://localhost:5173"
}));

app.use(express.json());
app.use("/api/auth", authRoutes);
const server = http.createServer(app);

const io = new Server(server, {
    cors: {
        origin: "http://localhost:5173",
        methods: ["GET", "POST"]
    }
});

io.use(socketAuthMiddleware);

app.get("/", (req, res) => {
    res.send("Video Calling Server is running");
});

app.get("/api/db-test", async (req, res) => {
    try {
        const result = await pool.query("SELECT NOW()");

        res.json({
            success: true,
            message: "Database connected successfully",
            time: result.rows[0].now
        });
    } catch (error) {
        console.error("Database error:", error.message);

        res.status(500).json({
            success: false,
            message: "Database connection failed"
        });
    }
});

// PROTECTED ROUTE - Verify logged-in user
app.get("/api/auth/me", authMiddleware, async (req, res) => {
    try {
        const result = await pool.query(
            `SELECT id, username, email
             FROM users
             WHERE id = $1`,
            [req.user.id]
        );

        if (result.rows.length === 0) {
            return res.status(401).json({
                success: false,
                message: "User account not found"
            });
        }

        return res.status(200).json({
            success: true,
            message: "Authentication successful",
            user: result.rows[0]
        });

    } catch (error) {
        console.error("Session verification error:", error);

        return res.status(500).json({
            success: false,
            message: "Session verification failed"
        });
    }
});

registerSignaling(io);

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});