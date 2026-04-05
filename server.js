const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const QRCode = require("qrcode");
const session = require("express-session");
const cookieParser = require("cookie-parser");
const bcrypt = require("bcryptjs");
const sqlite3 = require("sqlite3").verbose();
const multer = require("multer");
const fs = require("fs");
const os = require("os");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
    cors: {
        origin: "*",
        methods: ["GET", "POST"]
    }
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(cookieParser());
app.use(express.static("public"));

// Создаем папки
if (!fs.existsSync("./uploads")) fs.mkdirSync("./uploads");
if (!fs.existsSync("./avatars")) fs.mkdirSync("./avatars");
app.use("/uploads", express.static("uploads"));
app.use("/avatars", express.static("avatars"));

// Настройка загрузки файлов
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        if (file.fieldname === "avatar") {
            cb(null, "./avatars/");
        } else {
            cb(null, "./uploads/");
        }
    },
    filename: (req, file, cb) => {
        cb(null, Date.now() + "-" + file.originalname);
    }
});
const upload = multer({ storage: storage });

// Настройка сессий
app.use(session({
    secret: 'west-chat-secret-key-2024',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 30 * 24 * 60 * 60 * 1000 }
}));

const db = new sqlite3.Database("./west.db");

// Создание таблиц
db.serialize(() => {
    db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        email TEXT UNIQUE NOT NULL,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        full_name TEXT,
        bio TEXT,
        avatar TEXT,
        phone TEXT,
        last_seen DATETIME,
        is_online BOOLEAN DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    
    db.run(`CREATE TABLE IF NOT EXISTS messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        from_user TEXT NOT NULL,
        to_user TEXT NOT NULL,
        message TEXT,
        file_url TEXT,
        file_name TEXT,
        file_size INTEGER,
        is_read BOOLEAN DEFAULT 0,
        is_deleted BOOLEAN DEFAULT 0,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`);
    
    db.run(`CREATE TABLE IF NOT EXISTS chats (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user1 TEXT NOT NULL,
        user2 TEXT NOT NULL,
        last_message TEXT,
        last_message_time DATETIME,
        unread_count INTEGER DEFAULT 0
    )`);
});

let onlineUsers = {};

// Получение локального IP
function getLocalIP() {
    const interfaces = os.networkInterfaces();
    for (let name of Object.keys(interfaces)) {
        for (let iface of interfaces[name]) {
            if (iface.family === 'IPv4' && !iface.internal) {
                return iface.address;
            }
        }
    }
    return 'localhost';
}

// API (все те же API что и раньше)
app.post("/api/register", async (req, res) => {
    const { email, username, password, full_name, phone } = req.body;
    
    if (!email || !username || !password) {
        return res.json({ success: false, error: "Заполните все поля" });
    }
    
    if (password.length < 6) {
        return res.json({ success: false, error: "Пароль минимум 6 символов" });
    }
    
    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        
        db.run("INSERT INTO users (email, username, password, full_name, phone) VALUES (?, ?, ?, ?, ?)",
            [email, username, hashedPassword, full_name || "", phone || ""],
            function(err) {
                if (err) {
                    if (err.message.includes("UNIQUE")) {
                        return res.json({ success: false, error: "Email или username уже существуют" });
                    }
                    return res.json({ success: false, error: "Ошибка базы данных" });
                }
                res.json({ success: true, userId: this.lastID });
            });
    } catch (error) {
        res.json({ success: false, error: "Ошибка сервера" });
    }
});

app.post("/api/login", (req, res) => {
    const { email, password } = req.body;
    
    db.get("SELECT * FROM users WHERE email = ?", [email], async (err, user) => {
        if (err || !user) {
            return res.json({ success: false, error: "Пользователь не найден" });
        }
        
        const validPassword = await bcrypt.compare(password, user.password);
        if (!validPassword) {
            return res.json({ success: false, error: "Неверный пароль" });
        }
        
        req.session.userId = user.id;
        req.session.username = user.username;
        req.session.email = user.email;
        
        db.run("UPDATE users SET is_online = 1, last_seen = CURRENT_TIMESTAMP WHERE id = ?", [user.id]);
        
        res.json({ 
            success: true, 
            user: { 
                id: user.id, 
                username: user.username, 
                email: user.email, 
                full_name: user.full_name, 
                bio: user.bio, 
                avatar: user.avatar, 
                phone: user.phone
            }
        });
    });
});

app.get("/api/profile/:username", (req, res) => {
    db.get("SELECT id, username, email, full_name, bio, avatar, phone, last_seen, is_online FROM users WHERE username = ?", 
        [req.params.username], 
        (err, user) => {
            if (err || !user) {
                res.json({ success: false, error: "Пользователь не найден" });
            } else {
                res.json({ success: true, user });
            }
        });
});

app.post("/api/update-profile", (req, res) => {
    if (!req.session.userId) {
        return res.json({ success: false, error: "Не авторизован" });
    }
    
    const { full_name, bio, phone } = req.body;
    db.run("UPDATE users SET full_name = ?, bio = ?, phone = ? WHERE id = ?",
        [full_name, bio, phone, req.session.userId],
        (err) => {
            if (err) {
                res.json({ success: false, error: "Ошибка обновления" });
            } else {
                res.json({ success: true });
            }
        });
});

app.post("/api/upload-avatar", upload.single("avatar"), (req, res) => {
    if (!req.session.userId) {
        return res.json({ success: false, error: "Не авторизован" });
    }
    
    const avatarUrl = `/avatars/${req.file.filename}`;
    db.run("UPDATE users SET avatar = ? WHERE id = ?", [avatarUrl, req.session.userId], (err) => {
        if (err) {
            res.json({ success: false, error: "Ошибка загрузки" });
        } else {
            res.json({ success: true, avatar: avatarUrl });
        }
    });
});

app.get("/api/chats", (req, res) => {
    if (!req.session.username) {
        return res.json({ success: false, error: "Не авторизован" });
    }
    
    db.all(`
        SELECT c.*, 
               CASE WHEN c.user1 = ? THEN c.user2 ELSE c.user1 END as other_user,
               u.avatar as other_avatar,
               u.full_name as other_name,
               u.is_online as other_online
        FROM chats c
        JOIN users u ON u.username = (CASE WHEN c.user1 = ? THEN c.user2 ELSE c.user1 END)
        WHERE c.user1 = ? OR c.user2 = ?
        ORDER BY c.last_message_time DESC
    `, [req.session.username, req.session.username, req.session.username, req.session.username], 
    (err, chats) => {
        if (!err) {
            res.json({ success: true, chats: chats || [] });
        } else {
            res.json({ success: false, error: "Ошибка" });
        }
    });
});

app.get("/api/messages/:with", (req, res) => {
    if (!req.session.username) {
        return res.json({ success: false, error: "Не авторизован" });
    }
    
    db.all(`
        SELECT * FROM messages 
        WHERE (from_user = ? AND to_user = ?) OR (from_user = ? AND to_user = ?)
        AND is_deleted = 0
        ORDER BY created_at ASC LIMIT 200
    `, [req.session.username, req.params.with, req.params.with, req.session.username], 
    (err, messages) => {
        if (!err) {
            db.run("UPDATE messages SET is_read = 1 WHERE from_user = ? AND to_user = ?", 
                [req.params.with, req.session.username]);
            res.json({ success: true, messages: messages || [] });
        } else {
            res.json({ success: false, error: "Ошибка" });
        }
    });
});

app.get("/api/search/:query", (req, res) => {
    const query = req.params.query;
    db.all(`
        SELECT id, username, email, full_name, avatar, is_online 
        FROM users 
        WHERE username LIKE ? OR full_name LIKE ? OR email LIKE ?
        LIMIT 30
    `, [`%${query}%`, `%${query}%`, `%${query}%`], (err, users) => {
        res.json({ success: true, users: users || [] });
    });
});

app.post("/api/upload", upload.single("file"), (req, res) => {
    if (!req.file) {
        return res.json({ success: false, error: "Нет файла" });
    }
    
    res.json({ 
        success: true, 
        fileUrl: `/uploads/${req.file.filename}`, 
        fileName: req.file.originalname,
        fileSize: req.file.size
    });
});

app.get("/api/me", (req, res) => {
    if (req.session.userId) {
        db.get("SELECT id, username, email, full_name, bio, avatar, phone, is_online FROM users WHERE id = ?", 
            [req.session.userId], 
            (err, user) => {
                if (!err && user) {
                    res.json({ loggedIn: true, user });
                } else {
                    res.json({ loggedIn: false });
                }
            });
    } else {
        res.json({ loggedIn: false });
    }
});

app.post("/api/logout", (req, res) => {
    if (req.session.userId) {
        db.run("UPDATE users SET is_online = 0, last_seen = CURRENT_TIMESTAMP WHERE id = ?", 
            [req.session.userId]);
    }
    req.session.destroy();
    res.json({ success: true });
});

app.get("/api/stats", (req, res) => {
    db.get("SELECT COUNT(*) as total_users FROM users", [], (err, users) => {
        db.get("SELECT COUNT(*) as total_messages FROM messages", [], (err2, messages) => {
            res.json({ 
                success: true, 
                totalUsers: users?.total_users || 0,
                totalMessages: messages?.total_messages || 0,
                onlineUsers: Object.keys(onlineUsers).length
            });
        });
    });
});

// QR код с публичным URL
app.get("/qr", async (req, res) => {
    if (!req.session.username) {
        return res.redirect("/");
    }
    
    const host = req.get('host');
    const protocol = req.protocol;
    const url = `${protocol}://${host}/`;
    
    try {
        const qr = await QRCode.toDataURL(url);
        res.send(`<!DOCTYPE html>
        <html>
        <head><meta charset="UTF-8"><title>WEST - Ваш QR код</title>
        <style>
            body { font-family: Arial; text-align: center; padding: 50px; background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); }
            .card { background: white; border-radius: 30px; padding: 40px; max-width: 500px; margin: 0 auto; }
            img { max-width: 300px; margin: 20px 0; }
            .url { background: #f0f0f0; padding: 15px; border-radius: 15px; word-break: break-all; margin: 20px 0; }
            button { background: #667eea; color: white; border: none; padding: 12px 24px; border-radius: 25px; font-size: 16px; cursor: pointer; }
        </style>
        </head>
        <body>
        <div class="card">
            <h1>🌟 WEST Messenger</h1>
            <img src="${qr}" />
            <h3>@${req.session.username}</h3>
            <div class="url">${url}</div>
            <p>Отправьте эту ссылку другу в любом городе!</p>
            <button onclick="copyUrl()">📋 Скопировать ссылку</button>
        </div>
        <script>
            function copyUrl() {
                navigator.clipboard.writeText('${url}');
                alert('Ссылка скопирована!');
            }
        </script>
        </body>
        </html>`);
    } catch (err) {
        res.status(500).send("Ошибка");
    }
});

// Socket.io
io.on("connection", (socket) => {
    console.log("🔌 Подключился:", socket.id);
    
    socket.on("userOnline", ({ userId, username, publicKey }) => {
        onlineUsers[username] = { socketId: socket.id, userId: userId };
        socket.username = username;
        socket.userId = userId;
        
        db.run("UPDATE users SET is_online = 1, last_seen = CURRENT_TIMESTAMP WHERE id = ?", [userId]);
        io.emit("onlineUsers", Object.keys(onlineUsers));
        console.log("✅ Пользователь онлайн:", username);
    });
    
    socket.on("sendMessage", (data) => {
        const { toUsername, encryptedMessage, originalMessage, fromUsername, fileUrl, fileName } = data;
        
        db.run(`INSERT INTO messages (from_user, to_user, message, file_url, file_name) 
                VALUES (?, ?, ?, ?, ?)`,
            [fromUsername, toUsername, originalMessage || "", fileUrl || "", fileName || ""]);
        
        const user1 = fromUsername < toUsername ? fromUsername : toUsername;
        const user2 = fromUsername < toUsername ? toUsername : fromUsername;
        
        db.run(`INSERT OR REPLACE INTO chats (user1, user2, last_message, last_message_time) 
                VALUES (?, ?, ?, CURRENT_TIMESTAMP)`,
            [user1, user2, originalMessage || "📎 Файл"]);
        
        if (onlineUsers[toUsername]) {
            io.to(onlineUsers[toUsername].socketId).emit("message", {
                from: fromUsername,
                encryptedMessage: encryptedMessage,
                fileUrl: fileUrl,
                fileName: fileName
            });
        }
        
        socket.emit("message", {
            from: "Я",
            message: originalMessage,
            self: true,
            to: toUsername,
            fileUrl: fileUrl,
            fileName: fileName
        });
    });
    
    socket.on("typing", (data) => {
        const { toUsername, isTyping } = data;
        if (onlineUsers[toUsername]) {
            io.to(onlineUsers[toUsername].socketId).emit("userTyping", {
                from: socket.username,
                isTyping: isTyping
            });
        }
    });
    
    socket.on("markAsRead", (data) => {
        const { fromUsername } = data;
        db.run("UPDATE messages SET is_read = 1 WHERE from_user = ? AND to_user = ? AND is_read = 0",
            [fromUsername, socket.username]);
    });
    
    socket.on("disconnect", () => {
        if (socket.username && onlineUsers[socket.username]) {
            delete onlineUsers[socket.username];
            db.run("UPDATE users SET is_online = 0, last_seen = CURRENT_TIMESTAMP WHERE username = ?", 
                [socket.username]);
            io.emit("onlineUsers", Object.keys(onlineUsers));
            console.log("❌ Пользователь отключился:", socket.username);
        }
    });
});

const PORT = 3000;
const localIP = getLocalIP();

server.listen(PORT, '0.0.0.0', () => {
    console.log("\n🌟 WEST Messenger запущен!");
    console.log("=".repeat(50));
    console.log("📍 Локальный доступ:");
    console.log(`   http://localhost:${PORT}`);
    console.log(`   http://${localIP}:${PORT}`);
    console.log("\n🌍 ДЛЯ ДРУГА В ДРУГОМ ГОРОДЕ:");
    console.log("   1. Установите ngrok: https://ngrok.com/download");
    console.log("   2. Запустите: ngrok http 3000");
    console.log("   3. Отправьте другу ссылку вида: https://xxxx.ngrok.io");
    console.log("=".repeat(50));
});
