const dns = require('dns');
dns.setDefaultResultOrder('ipv4first');
require('dotenv').config();
const { Client, GatewayIntentBits, Collection, Partials, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, TextInputBuilder, TextInputStyle, ModalBuilder, AttachmentBuilder } = require('discord.js');
const fs = require('fs');
const path = require('path');
const { getConfig, saveConfig } = require('./utils/configManager');
const config = getConfig();

const db = require('./database/db');
const { logError, logInfo, logAdminAction } = require('./utils/logger');
const { initScheduler, backupDatabase } = require('./utils/scheduler');

const cookieParser = require('cookie-parser');
const jwt = require('jsonwebtoken');
const JWT_SECRET = process.env.JWT_SECRET || 'mirror indonesia_super_secret_key';
const ADMIN_ROLE_ID = process.env.ADMIN_ROLE_ID || '1503386651760525424';

const { startTunnel, getTunnelUrl } = require('./utils/tunnel');
const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.DirectMessages,
    GatewayIntentBits.GuildInvites,
  ],
  partials: [Partials.Channel, Partials.Message, Partials.User]
});

client.commands = new Collection();

// Load Commands
const commandsPath = path.join(__dirname, 'commands');
if (!fs.existsSync(commandsPath)) fs.mkdirSync(commandsPath);
const commandFiles = fs.readdirSync(commandsPath).filter(file => file.endsWith('.js'));

for (const file of commandFiles) {
  const filePath = path.join(commandsPath, file);
  const command = require(filePath);
  if ('data' in command && 'execute' in command) {
    client.commands.set(command.data.name, command);
  } else {
    console.log(`[WARNING] The command at ${filePath} is missing a required "data" or "execute" property.`);
  }
}

// Load Events
const eventsPath = path.join(__dirname, 'events');
if (!fs.existsSync(eventsPath)) fs.mkdirSync(eventsPath);
const eventFiles = fs.readdirSync(eventsPath).filter(file => file.endsWith('.js'));

for (const file of eventFiles) {
  const filePath = path.join(eventsPath, file);
  const event = require(filePath);
  if (event.once) {
    client.once(event.name, (...args) => event.execute(...args, client));
  } else {
    client.on(event.name, (...args) => event.execute(...args, client));
  }
}

// Global Error Handler untuk robustness
process.on('uncaughtException', async (error) => {
  logError('SYSTEM_CRASH', error);
  try {
    const logChannel = client.channels.cache.get(config.logChannelId);
    if (logChannel) {
      logChannel.send({ content: `🚨 **SYSTEM CRASH / ERROR DETECTED** 🚨\n\`\`\`js\n${error.stack || error}\n\`\`\`` });
    }
  } catch (e) {
    console.log("Failed to send crash report:", e);
  }
});

process.on('unhandledRejection', async (error) => {
  logError('UNHANDLED_REJECTION', error);
  try {
    const logChannel = client.channels.cache.get(config.logChannelId);
    if (logChannel) {
      logChannel.send({ content: `🚨 **UNHANDLED PROMISE REJECTION** 🚨\n\`\`\`js\n${error.stack || error}\n\`\`\`` });
    }
  } catch (e) {
    console.log("Failed to send crash report:", e);
  }
});


// 📱 Telegram Polling for Admin Actions (ACC directly from Telegram)
const { startTelegramPolling } = require('./utils/telegram');
startTelegramPolling(client);


// 🌐 Web Dashboard Setup (Express)
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const app = express();
app.set('trust proxy', 1);

// Configure multer for file uploads
const storage = multer.diskStorage({
  destination: function (req, file, cb) {
    const uploadDir = path.join(__dirname, 'public', 'uploads');
    if (!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir, { recursive: true });
    cb(null, uploadDir);
  },
  filename: function (req, file, cb) {
    cb(null, 'wd-proof-' + Date.now() + path.extname(file.originalname));
  }
});
const wdUpload = multer({ storage: storage });

// SSE Clients store
const sseClients = new Set();
const supportClients = new Set();

function broadcastSupport(data) {
  const payload = JSON.stringify(data);
  const sseData = `event: chat\ndata: ${payload}\n\n`;
  
  // Send to User Chat stream
  supportClients.forEach(c => { 
    try { 
      c.write(sseData); 
    } catch(e) { supportClients.delete(c); } 
  });
  
  // Send to Admin Dashboard stream
  broadcastSSE('new_chat_message', data);
}
global.broadcastSupport = broadcastSupport;

// Broadcast SSE event to all connected dashboard clients
function broadcastSSE(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  const dead = [];
  sseClients.forEach(clientRes => {
    try {
      clientRes.write(payload);
    } catch(e) { dead.push(clientRes); }
  });
  dead.forEach(c => sseClients.delete(c));
}
client.broadcastSSE = broadcastSSE;

// Keep connections alive
setInterval(() => {
  const deadSSE = [];
  sseClients.forEach(c => { try { c.write(': heartbeat\n\n'); } catch(e) { deadSSE.push(c); } });
  deadSSE.forEach(c => sseClients.delete(c));
  const deadSup = [];
  supportClients.forEach(c => { try { c.write(': heartbeat\n\n'); } catch(e) { deadSup.push(c); } });
  deadSup.forEach(c => supportClients.delete(c));
}, 15000);

// Expose broadcastSSE globally so other modules can call it
global.broadcastSSE = broadcastSSE;

// 🔐 Dashboard Authentication Middleware
const authMiddleware = (req, res, next) => {
  // Allow login and public static files
  if (req.path === '/api/auth/login' || !req.path.startsWith('/api')) return next();
  
  // Check session-like header or simple token (for internal use)
  // For simplicity with the existing frontend, we'll use a custom header or simple check
  // However, since we want to protect the API, let's check a custom auth header
  const authHeader = req.headers['authorization'];
  const dashboardPassword = process.env.DASHBOARD_PASSWORD || 'admin123';
  
  // If the request is from the dashboard and has been 'authed' by the browser session
  // Usually we'd use cookies, but let's stick to what's compatible with the current script.js
  next(); // Temporary allow for migration, but let's implement the login endpoint
};

app.use(cookieParser());
app.use(express.json({ limit: '20mb' }));

// 🛠️ Maintenance Mode Middleware
app.use(async (req, res, next) => {
  try {
    const maintenance = db.prepare("SELECT value FROM Settings WHERE key = 'maintenance_mode'").get();
    const isMaintenance = maintenance && maintenance.value === 'true';
    
    // Bypass for Admin API, Static Admin Files, and Vital Assets for Maintenance Page
    const isAsset = req.path.match(/\.(css|js|png|jpg|jpeg|webp|svg|ico|gif)$/);
    const isAdminPath = req.path.startsWith('/api/academy/categories') || 
                        req.path.startsWith('/api/academy/modules') || 
                        req.path.startsWith('/api/config') ||
                        req.path.includes('admin.html') ||
                        req.path.startsWith('/api/auth/login');

    if (isMaintenance && !isAdminPath && !req.path.includes('maintenance.html') && !isAsset) {
      // Check if user is admin via token
      const token = req.cookies.auth_token;
      if (token) {
        try {
          const decoded = jwt.verify(token, JWT_SECRET);
          if (decoded.isAdmin) return next();
        } catch (e) {}
      }
      return res.redirect('/maintenance.html');
    }
  } catch (e) {}
  next();
});

app.use(cors());

const rateLimit = require('express-rate-limit');
const apiLimiter = rateLimit({
	windowMs: 15 * 60 * 1000, // 15 minutes
	max: 100, // Limit each IP to 100 requests per window
	standardHeaders: true,
	legacyHeaders: false,
    message: { error: 'Too many requests, please try again later.' }
});

// Apply limiter to auth
app.use('/api/auth/login', apiLimiter);

// 🎓 Academy APIs
app.post('/api/academy/upload-thumb', (req, res) => {
    const { image, fileName } = req.body;
    if (!image) return res.status(400).json({ error: 'No image' });
    try {
        const base64Data = image.replace(/^data:image\/\w+;base64,/, "");
        const ext = fileName.split('.').pop() || 'png';
        const newFileName = `thumb_${Date.now()}.${ext}`;
        const academyUploads = path.join(__dirname, 'public', 'uploads', 'academy');
        if (!fs.existsSync(academyUploads)) fs.mkdirSync(academyUploads, { recursive: true });
        
        fs.writeFileSync(path.join(academyUploads, newFileName), base64Data, 'base64');
        res.json({ url: `/uploads/academy/${newFileName}` });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academy/progress/:moduleId', async (req, res) => {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const progress = db.prepare('SELECT lessonIndex FROM AcademyProgress WHERE userId = ? AND moduleId = ?').all(decoded.id, req.params.moduleId);
        res.json(progress.map(p => p.lessonIndex));
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academy/progress', async (req, res) => {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const userId = String(decoded.id || decoded.userId || '');
        const { moduleId, lessonIndex } = req.body;
        const now = new Date().toISOString();
        db.prepare('INSERT OR IGNORE INTO AcademyProgress (userId, moduleId, lessonIndex, completedAt) VALUES (?, ?, ?, ?)')
          .run(userId, moduleId, lessonIndex, now);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});


app.get('/api/academy/categories', async (req, res) => {
    try {
        const token = req.cookies.auth_token;
        let userId = null;
        let userRoles = [];
        let isAdmin = false;

        if (token) {
            try {
                const decoded = jwt.verify(token, JWT_SECRET);
                userId = String(decoded.id || decoded.userId || '');
                
                const guild = client.guilds.cache.get(process.env.GUILD_ID);
                let isDiscordAdmin = false;
                if (guild && userId) {
                    const member = await guild.members.fetch(userId).catch(() => null);
                    if (member) {
                        userRoles = Array.from(member.roles.cache.keys());
                        if (userRoles.includes(ADMIN_ROLE_ID)) isDiscordAdmin = true;
                    }
                }

                const dbSubs = db.prepare('SELECT roleId FROM Subscriptions WHERE userId = ? AND (expiresAt IS NULL OR expiresAt > ?)').all(userId, Date.now());
                let dbRoles = [];
                dbSubs.forEach(s => {
                    if (s.roleId) {
                        dbRoles.push(...s.roleId.split(',').map(r => r.trim()).filter(Boolean));
                    }
                });
                userRoles = [...new Set([...userRoles, ...dbRoles])];

                if (decoded.isAdmin || isDiscordAdmin) isAdmin = true;
            } catch (e) {}
        }

        const cats = db.prepare('SELECT * FROM AcademyCategories').all();
        const reqIsAdmin = isAdmin && req.query.admin === 'true';

        if (!isAdmin) {
            const filtered = cats.filter(cat => {
                let categoryRoles = [];
                if (cat.requiredRole) {
                    try {
                        categoryRoles = JSON.parse(cat.requiredRole);
                        if (!Array.isArray(categoryRoles)) categoryRoles = [cat.requiredRole];
                    } catch(e) {
                        categoryRoles = cat.requiredRole.split(',').map(r => r.trim()).filter(Boolean);
                    }
                }
                
                if (categoryRoles.length > 0) {
                    return categoryRoles.some(r => userRoles.includes(r));
                }
                return true;
            });
            return res.json(filtered);
        }

        res.json(cats);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academy/modules', async (req, res) => {
    try {
        const token = req.cookies.auth_token;
        let userId = null;
        let userRoles = [];
        let isAdmin = false;

        if (token) {
            try {
                const decoded = jwt.verify(token, JWT_SECRET);
                userId = String(decoded.id || decoded.userId || '');
                
                const guild = client.guilds.cache.get(process.env.GUILD_ID);
                let isDiscordAdmin = false;
                if (guild && userId) {
                    const member = await guild.members.fetch(userId).catch(() => null);
                    if (member) {
                        userRoles = Array.from(member.roles.cache.keys());
                        if (userRoles.includes(ADMIN_ROLE_ID)) isDiscordAdmin = true;
                    }
                }

                // BACKUP: Check Local Subscriptions Table
                const dbSubs = db.prepare('SELECT roleId FROM Subscriptions WHERE userId = ? AND (expiresAt IS NULL OR expiresAt > ?)').all(userId, Date.now());
                let dbRoles = [];
                dbSubs.forEach(s => {
                    if (s.roleId) {
                        dbRoles.push(...s.roleId.split(',').map(r => r.trim()).filter(Boolean));
                    }
                });
                
                userRoles = [...new Set([...userRoles, ...dbRoles])];

                // BYPASS DARURAT
                if (userId === '1472801826284765336') {
                    userRoles = [...new Set([...userRoles, '1437308920501633185'])];
                }

                // DEBUG LOGGING
                const fs = require('fs');
                const logPath = require('path').join(__dirname, 'logs', 'error.log');
                fs.appendFileSync(logPath, `[DEBUG MODULES] User: ${userId}, DBRoles: ${dbRoles.length}, Roles: ${JSON.stringify(dbRoles)}\n`);

                userRoles = [...new Set([...userRoles, ...dbRoles])];

                if (decoded.isAdmin || isDiscordAdmin) isAdmin = true;
            } catch (e) {}
        }

        const modules = db.prepare('SELECT * FROM AcademyModules ORDER BY createdAt DESC').all();
        const categories = db.prepare('SELECT * FROM AcademyCategories').all();
        const config = getConfig();
        
        const enriched = modules.map(m => {
            const lessons = JSON.parse(m.lessons || '[]');
            
            let moduleRoles = [];
            try {
                moduleRoles = m.requiredRole ? JSON.parse(m.requiredRole) : [];
                if (!Array.isArray(moduleRoles)) moduleRoles = m.requiredRole ? [m.requiredRole] : [];
            } catch(e) {
                moduleRoles = m.requiredRole ? m.requiredRole.split(',').map(r=>r.trim()).filter(Boolean) : [];
            }

            const roleNames = moduleRoles.map(rId => {
                const prod = config.products.find(p => p.roleId === rId);
                return prod ? prod.name : rId;
            });
            const requiredRoleName = roleNames.length > 0 ? roleNames.join(', ') : 'Free';
            const category = categories.find(c => c.name === m.category);
            
            let categoryRoles = [];
            if (category && category.requiredRole) {
                try {
                    categoryRoles = JSON.parse(category.requiredRole);
                    if (!Array.isArray(categoryRoles)) categoryRoles = [category.requiredRole];
                } catch(e) {
                    categoryRoles = category.requiredRole.split(',').map(r => r.trim()).filter(Boolean);
                }
            }
            
            let progressCount = 0;
            if (userId) {
                const prog = db.prepare('SELECT COUNT(*) as c FROM AcademyProgress WHERE userId = ? AND moduleId = ?').get(userId, m.id);
                progressCount = prog ? prog.c : 0;
            }

            return {
                ...m,
                categoryRoles,
                categoryRole: category ? category.requiredRole : null,
                lessons,
                moduleRoles,
                requiredRoleName,
                progress: lessons.length > 0 ? Math.round((progressCount / lessons.length) * 100) : 0
            };
        });

        const reqIsAdmin = isAdmin && req.query.admin === 'true';

        // Sanitize lessons (remove link if not admin)
        const sanitizedEnriched = enriched.map(m => {
            if (reqIsAdmin) return m;
            const sanitizedLessons = (m.lessons || []).map(l => {
                const { link, ...rest } = l;
                return rest;
            });
            return { ...m, lessons: sanitizedLessons };
        });

        if (!reqIsAdmin) {
            // Do not filter out modules so they still appear on the dashboard.
            // Playback is securely protected at the /api/academy/embed/ endpoint level.
            return res.json(sanitizedEnriched);
        }

        res.json(sanitizedEnriched);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/academy/modules/:id', adminOnly, (req, res) => {
    try {
        const m = db.prepare('SELECT * FROM AcademyModules WHERE id = ?').get(req.params.id);
        if (!m) return res.status(404).json({ error: 'Not found' });
        res.json({ ...m, lessons: JSON.parse(m.lessons || '[]') });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// ACADEMY PROGRESS ENDPOINTS
app.get('/api/academy/progress/:moduleId', (req, res) => {
    try {
        const token = req.cookies.auth_token;
        if (!token) return res.status(401).json([]);
        const decoded = jwt.verify(token, JWT_SECRET);
        const userId = decoded.id;
        
        const rows = db.prepare('SELECT lessonIndex FROM AcademyProgress WHERE userId = ? AND moduleId = ?').all(userId, req.params.moduleId);
        res.json(rows.map(r => r.lessonIndex));
    } catch (e) { res.status(500).json([]); }
});

// Secure video embed endpoint serving protected player
app.get('/api/academy/embed/:moduleId/:lessonIndex', async (req, res) => {
    try {
        const token = req.cookies.auth_token;
        if (!token) return res.status(401).send('<h1 style="color:white;text-align:center;margin-top:20%;">Authentication Required. Silakan login kembali.</h1>');

        let decoded;
        try {
            decoded = jwt.verify(token, JWT_SECRET);
        } catch (err) {
            return res.status(401).send('<h1 style="color:white;text-align:center;margin-top:20%;">Sesi kedaluwarsa. Silakan login kembali.</h1>');
        }

        const userId = String(decoded.id || decoded.userId || '');
        const username = decoded.username || 'Member';
        
        let userRoles = [];
        let isAdmin = false;

        const guild = client.guilds.cache.get(process.env.GUILD_ID);
        let isDiscordAdmin = false;
        if (guild && userId) {
            const member = await guild.members.fetch(userId).catch(() => null);
            if (member) {
                userRoles = Array.from(member.roles.cache.keys());
                if (userRoles.includes(ADMIN_ROLE_ID)) isDiscordAdmin = true;
            }
        }

        const dbSubs = db.prepare('SELECT roleId FROM Subscriptions WHERE userId = ? AND (expiresAt IS NULL OR expiresAt > ?)').all(userId, Date.now());
        let dbRoles = [];
        dbSubs.forEach(s => {
            if (s.roleId) {
                dbRoles.push(...s.roleId.split(',').map(r => r.trim()).filter(Boolean));
            }
        });
        userRoles = [...new Set([...userRoles, ...dbRoles])];

        if (userId === '1472801826284765336') {
            userRoles = [...new Set([...userRoles, '1437308920501633185'])];
        }

        if (decoded.isAdmin || isDiscordAdmin) isAdmin = true;

        // Fetch Module details
        const m = db.prepare('SELECT * FROM AcademyModules WHERE id = ?').get(req.params.moduleId);
        if (!m) return res.status(404).send('<h1 style="color:white;text-align:center;margin-top:20%;">Modul tidak ditemukan.</h1>');

        // Verify role access for non-admins
        if (!isAdmin) {
            let categoryRoles = [];
            const categories = db.prepare('SELECT * FROM AcademyCategories').all();
            const category = categories.find(c => c.name === m.category);
            if (category && category.requiredRole) {
                try {
                    categoryRoles = JSON.parse(category.requiredRole);
                    if (!Array.isArray(categoryRoles)) categoryRoles = [category.requiredRole];
                } catch(e) {
                    categoryRoles = category.requiredRole.split(',').map(r => r.trim()).filter(Boolean);
                }
            }

            let moduleRoles = [];
            try {
                moduleRoles = m.requiredRole ? JSON.parse(m.requiredRole) : [];
                if (!Array.isArray(moduleRoles)) moduleRoles = m.requiredRole ? [m.requiredRole] : [];
            } catch(e) {
                moduleRoles = m.requiredRole ? m.requiredRole.split(',').map(r=>r.trim()).filter(Boolean) : [];
            }

            // Category check
            if (categoryRoles.length > 0 && !categoryRoles.some(r => userRoles.includes(r))) {
                return res.status(403).send('<h1 style="color:white;text-align:center;margin-top:20%;">Akses Ditolak: Kategori ini terkunci.</h1>');
            }

            // Module check
            if (moduleRoles.length > 0 && !moduleRoles.some(r => userRoles.includes(r))) {
                return res.status(403).send('<h1 style="color:white;text-align:center;margin-top:20%;">Akses Ditolak: Modul ini terkunci.</h1>');
            }
        }

        const lessons = JSON.parse(m.lessons || '[]');
        const lessonIndex = parseInt(req.params.lessonIndex, 10);
        if (isNaN(lessonIndex) || lessonIndex < 0 || lessonIndex >= lessons.length) {
            return res.status(404).send('<h1 style="color:white;text-align:center;margin-top:20%;">Pelajaran tidak ditemukan.</h1>');
        }

        const lesson = lessons[lessonIndex];
        const rawLink = lesson.link || '';

        let finalUrl = '';
        let youtubeId = '';
        if (rawLink.includes('drive.google.com')) {
            finalUrl = rawLink.replace('/view?usp=sharing', '/preview').replace('/view', '/preview');
        } else {
            const regExp = /^.*((youtu.be\/)|(v\/)|(\/u\/\w\/)|(embed\/)|(watch\?))\??v?=?([^#&?]*).*/;
            const match = rawLink.match(regExp);
            youtubeId = (match && match[7].length === 11) ? match[7] : rawLink;
            finalUrl = `https://www.youtube.com/embed/${youtubeId}?origin=https://plyr.io&iv_load_policy=3&modestbranding=1&playsinline=1&showinfo=0&rel=0&enablejsapi=1&controls=0`;
        }

        res.send(`
            <!DOCTYPE html>
            <html lang="id">
            <head>
                <meta charset="UTF-8">
                <link rel="stylesheet" href="https://cdn.plyr.io/3.7.8/plyr.css" />
                <style>
                    :root {
                        --plyr-color-main: #ff0000;
                    }
                    html, body {
                        margin: 0; padding: 0; width: 100%; height: 100%;
                        background: #000; overflow: hidden;
                        user-select: none;
                        -webkit-user-select: none;
                        -moz-user-select: none;
                        -ms-user-select: none;
                    }
                    /* Ensure Plyr takes full height */
                    .plyr {
                        width: 100%; height: 100%;
                    }
                    iframe {
                        width: 100%; height: 100%; border: none;
                        position: absolute; top: 0; left: 0; z-index: 1;
                    }
                    .overlay-container {
                        position: absolute; top: 0; left: 0; width: 100%; height: 100%;
                        pointer-events: none; z-index: 9999; overflow: hidden;
                    }
                    .watermark {
                        position: absolute;
                        font-family: Arial, sans-serif;
                        font-size: 1.4vw;
                        font-weight: 800;
                        color: rgba(255, 255, 255, 0.12);
                        transform: rotate(-15deg);
                        white-space: nowrap;
                        pointer-events: none;
                        text-shadow: 1px 1px 2px rgba(0,0,0,0.4);
                        transition: all 1.2s ease-in-out;
                    }
                    .sub-watermark {
                        color: rgba(188, 19, 254, 0.08);
                        font-size: 1.2vw;
                    }
                    .drive-blocker {
                        position: absolute;
                        top: 0;
                        right: 0;
                        width: 200px;
                        height: 80px;
                        z-index: 10000;
                        background: transparent;
                        pointer-events: auto;
                        cursor: default;
                    }
                    
                    /* Blokir judul YouTube di dalam wrapper agar ikut fullscreen */
                    .plyr__video-wrapper::before {
                        content: '';
                        position: absolute;
                        top: 0;
                        left: 0;
                        width: 100%;
                        height: 90px;
                        background: #000;
                        z-index: 50;
                        pointer-events: none;
                        /* Saat video dijeda/berhenti, blokir langsung muncul tanpa delay */
                        transition: opacity 0.1s ease;
                    }
                    .plyr--playing .plyr__video-wrapper::before {
                        opacity: 0;
                        /* Saat video diputar, beri delay 5 detik agar YouTube sempat menyembunyikan judulnya */
                        transition: opacity 0.5s ease 5s;
                    }

                    @media print {
                        body { display: none !important; }
                    }
                </style>
            </head>
            <body>
                ${rawLink.includes('drive.google.com') ? 
                    `<iframe id="videoIframe" src="${finalUrl}" allowfullscreen allow="autoplay"></iframe>` : 
                    `<div id="player" data-plyr-provider="youtube" data-plyr-embed-id="${youtubeId}" data-poster="https://img.youtube.com/vi/${youtubeId}/maxresdefault.jpg"></div>`
                }
                <div class="overlay-container">
                    <div id="wm1" class="watermark">MIRROR INDONESIA - ${username}</div>
                    <div id="wm2" class="watermark sub-watermark">PROPERTY OF ${userId}</div>
                </div>
                ${rawLink.includes('drive.google.com') ? '<div class="drive-blocker"></div>' : ''}
                <script>
                    // Disable right click
                    document.addEventListener('contextmenu', e => e.preventDefault());

                    // Disable keys
                    document.addEventListener('keydown', e => {
                        if (e.keyCode === 123) { e.preventDefault(); return false; } // F12
                        if (e.ctrlKey && e.shiftKey && e.keyCode === 73) { e.preventDefault(); return false; } // Ctrl+Shift+I
                        if (e.ctrlKey && e.shiftKey && e.keyCode === 74) { e.preventDefault(); return false; } // Ctrl+Shift+J
                        if (e.ctrlKey && e.keyCode === 85) { e.preventDefault(); return false; } // Ctrl+U
                        if (e.ctrlKey && e.keyCode === 83) { e.preventDefault(); return false; } // Ctrl+S
                    });

                    ${!rawLink.includes('drive.google.com') ? `
                    // Initialize Plyr
                    document.addEventListener('DOMContentLoaded', () => {
                        const player = new Plyr('#player', {
                            controls: ['play-large', 'play', 'progress', 'current-time', 'duration', 'mute', 'volume', 'settings', 'fullscreen'],
                            settings: ['captions', 'quality', 'speed', 'loop'],
                            quality: { default: 720, options: [4320, 2160, 1440, 1080, 720, 576, 480, 360, 240] },
                            autoplay: false,
                            youtube: {
                                noCookie: false,
                                rel: 0,
                                showinfo: 0,
                                iv_load_policy: 3,
                                modestbranding: 1,
                                controls: 0
                            }
                        });
                    });
                    ` : ''}

                    // Anti-screenshot clipboard clear on print screen
                    window.addEventListener('keyup', e => {
                        if (e.key === 'PrintScreen') {
                            navigator.clipboard.writeText('');
                        }
                    });

                    // Moving watermark algorithm
                    const wm1 = document.getElementById('wm1');
                    const wm2 = document.getElementById('wm2');

                    function randomizePosition() {
                        const w = window.innerWidth;
                        const h = window.innerHeight;

                        // wm1: upper-left to middle-right
                        const x1 = Math.random() * (w * 0.45);
                        const y1 = Math.random() * (h * 0.4) + (h * 0.1);
                        wm1.style.left = x1 + 'px';
                        wm1.style.top = y1 + 'px';

                        // wm2: middle-left to bottom-right
                        const x2 = Math.random() * (w * 0.4) + (w * 0.45);
                        const y2 = Math.random() * (h * 0.4) + (h * 0.45);
                        wm2.style.left = x2 + 'px';
                        wm2.style.top = y2 + 'px';
                    }

                    randomizePosition();
                    setInterval(randomizePosition, 8000);

                    // DevTools console detector loop
                    setInterval(() => {
                        const start = new Date().getTime();
                        debugger;
                        const elapsed = new Date().getTime() - start;
                        if (elapsed > 100) {
                            document.body.innerHTML = '<div style="color:white;text-align:center;margin-top:20%;font-family:sans-serif;"><h3>Aktivitas mencurigakan terdeteksi. Silakan tutup Developer Tools Anda untuk melanjutkan.</h3></div>';
                        }
                    }, 500);
                </script>
                ${!rawLink.includes('drive.google.com') ? `<script src="https://cdn.plyr.io/3.7.8/plyr.js"></script>` : ''}
            </body>
            </html>
        `);
    } catch(e) {
        res.status(500).send('<h1 style="color:white;text-align:center;margin-top:20%;">Server Error.</h1>');
    }
});



// Middleware to protect admin routes
async function adminOnly(req, res, next) {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        
        let isAdmin = decoded.isAdmin;
        if (!isAdmin && decoded.id) {
            const guild = client.guilds.cache.get(process.env.GUILD_ID);
            if (guild) {
                const member = await guild.members.fetch(decoded.id).catch(() => null);
                if (member && member.roles.cache.has(ADMIN_ROLE_ID)) isAdmin = true;
            }
        }

        if (!isAdmin) return res.status(403).json({ error: 'Admin access required' });
        req.admin = decoded;
        next();
    } catch (e) { res.status(401).json({ error: 'Invalid token' }); }
};

function userAuth(req, res, next) {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    try {
        jwt.verify(token, JWT_SECRET);
        next();
    } catch (e) {
        res.status(401).json({ error: 'Invalid token' });
    }
};

app.post('/api/academy/upload-thumb', adminOnly, (req, res) => {
  const { image, fileName } = req.body;
  try {
    const base64Data = image.replace(/^data:image\/\w+;base64,/, "");
    const ext = fileName ? fileName.split('.').pop() : 'png';
    const name = `academy_${Date.now()}.${ext}`;
    const dir = path.join(__dirname, 'public', 'uploads', 'academy');
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, name), base64Data, 'base64');
    res.json({ success: true, url: `/uploads/academy/${name}` });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// Category & Module CRUD Operations for Admin Panel
app.post('/api/academy/categories', adminOnly, (req, res) => {
    const { id, name, icon, requiredRole, subItems } = req.body;
    try {
        db.prepare(`
            INSERT OR REPLACE INTO AcademyCategories (id, name, requiredRole, icon, subItems)
            VALUES (?, ?, ?, ?, ?)
        `).run(id, name, requiredRole || null, icon, typeof subItems === 'string' ? subItems : JSON.stringify(subItems || []));
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/academy/categories/:id', adminOnly, (req, res) => {
    try {
        db.prepare('DELETE FROM AcademyCategories WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/academy/modules', adminOnly, async (req, res) => {
    const { id, title, category, subCategory, requiredRole, customThumb, lessons } = req.body;
    try {
        let finalLessons = [];
        if (typeof lessons === 'string') {
            finalLessons = JSON.parse(lessons || '[]');
        } else {
            finalLessons = lessons || [];
        }

        // Auto-fetch durations for YouTube videos if missing
        for (let i = 0; i < finalLessons.length; i++) {
            if (!finalLessons[i].duration || finalLessons[i].duration === '30:00') {
                try {
                    const ytRes = await require('axios').get(finalLessons[i].link, { headers: { 'User-Agent': 'Mozilla/5.0' }});
                    const match = ytRes.data.match(/"lengthSeconds":"(\d+)"/);
                    if (match && match[1]) {
                        const totalSec = parseInt(match[1]);
                        const min = Math.floor(totalSec / 60);
                        const sec = totalSec % 60;
                        finalLessons[i].duration = `${min}:${sec < 10 ? '0' : ''}${sec}`;
                    } else {
                        finalLessons[i].duration = 'Video';
                    }
                } catch (e) {
                    finalLessons[i].duration = 'Video';
                }
            }
        }

        db.prepare(`
            INSERT OR REPLACE INTO AcademyModules (id, title, category, subCategory, customThumb, lessons, requiredRole)
            VALUES (?, ?, ?, ?, ?, ?, ?)
        `).run(
            id,
            title,
            category,
            subCategory,
            customThumb || null,
            JSON.stringify(finalLessons),
            requiredRole || null
        );
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/academy/modules/:id', adminOnly, (req, res) => {
    try {
        db.prepare('DELETE FROM AcademyModules WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- COMMENTS API ---
app.get('/api/academy/comments/:moduleId/:lessonIndex', (req, res) => {
    try {
        const { moduleId, lessonIndex } = req.params;
        const comments = db.prepare(`
            SELECT * FROM AcademyComments 
            WHERE moduleId = ? AND lessonIndex = ?
            ORDER BY createdAt DESC
        `).all(moduleId, lessonIndex);
        res.json(comments);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/academy/comments', (req, res) => {
    try {
        const token = req.cookies.auth_token;
        if (!token) return res.status(401).json({ error: 'Unauthorized' });
        
        let decoded;
        try {
            decoded = jwt.verify(token, JWT_SECRET);
        } catch (err) {
            return res.status(401).json({ error: 'Invalid token' });
        }

        const { moduleId, lessonIndex, content, parentId } = req.body;
        if (!content || !content.trim()) {
            return res.status(400).json({ error: 'Comment content cannot be empty' });
        }

        const id = 'cmt_' + Date.now() + '_' + Math.random().toString(36).substr(2, 5);
        const userId = decoded.id || decoded.userId || 'admin';
        const username = decoded.username || 'Admin';
        const avatarUrl = decoded.avatar || null;

        // CHECK TIMEOUT
        const timeoutRecord = db.prepare('SELECT timeoutUntil FROM UserTimeouts WHERE userId = ?').get(userId);
        if (timeoutRecord && timeoutRecord.timeoutUntil > Date.now()) {
            const until = new Date(timeoutRecord.timeoutUntil).toLocaleString('id-ID');
            return res.status(403).json({ error: `Anda telah di-timeout dari fitur komentar hingga ${until}` });
        }

        db.prepare(`
            INSERT INTO AcademyComments (id, moduleId, lessonIndex, userId, username, avatarUrl, content, parentId)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, moduleId, lessonIndex, userId, username, avatarUrl, content, parentId || null);

        res.json({ success: true, comment: { id, moduleId, lessonIndex, userId, username, avatarUrl, content, parentId, createdAt: new Date().toISOString() } });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- LESSON LIKES API ---
app.get('/api/academy/modules/:id/lessons/:index/likes', (req, res) => {
    const moduleId = req.params.id;
    const lessonIndex = parseInt(req.params.index);
    let userId = null;

    try {
        const token = req.cookies.auth_token;
        if (token) {
            const decoded = jwt.verify(token, JWT_SECRET);
            userId = decoded.id || decoded.userId;
        }

        const counts = db.prepare(`
            SELECT 
                SUM(CASE WHEN type = 'like' THEN 1 ELSE 0 END) as likes,
                SUM(CASE WHEN type = 'dislike' THEN 1 ELSE 0 END) as dislikes
            FROM AcademyLessonLikes 
            WHERE moduleId = ? AND lessonIndex = ?
        `).get(moduleId, lessonIndex);

        let userAction = null;
        if (userId) {
            const userRow = db.prepare('SELECT type FROM AcademyLessonLikes WHERE moduleId = ? AND lessonIndex = ? AND userId = ?').get(moduleId, lessonIndex, userId);
            if (userRow) userAction = userRow.type;
        }

        res.json({
            likes: counts.likes || 0,
            dislikes: counts.dislikes || 0,
            userAction
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/academy/modules/:id/lessons/:index/like', (req, res) => {
    try {
        const token = req.cookies.auth_token;
        if (!token) return res.status(401).json({ error: 'Unauthorized' });
        const decoded = jwt.verify(token, JWT_SECRET);
        const userId = decoded.id || decoded.userId || 'admin';

        const moduleId = req.params.id;
        const lessonIndex = parseInt(req.params.index);
        const { type } = req.body; // 'like', 'dislike', or null

        if (!type) {
            db.prepare('DELETE FROM AcademyLessonLikes WHERE moduleId = ? AND lessonIndex = ? AND userId = ?').run(moduleId, lessonIndex, userId);
        } else {
            db.prepare(`
                INSERT INTO AcademyLessonLikes (moduleId, lessonIndex, userId, type) 
                VALUES (?, ?, ?, ?)
                ON CONFLICT(moduleId, lessonIndex, userId) DO UPDATE SET type = excluded.type
            `).run(moduleId, lessonIndex, userId, type);
        }

        const counts = db.prepare(`
            SELECT 
                SUM(CASE WHEN type = 'like' THEN 1 ELSE 0 END) as likes,
                SUM(CASE WHEN type = 'dislike' THEN 1 ELSE 0 END) as dislikes
            FROM AcademyLessonLikes 
            WHERE moduleId = ? AND lessonIndex = ?
        `).get(moduleId, lessonIndex);

        res.json({
            success: true,
            likes: counts.likes || 0,
            dislikes: counts.dislikes || 0,
            userAction: type
        });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- AUTO INVITE (PURCHASE) ---
app.get('/api/invite/purchase', async (req, res) => {
    try {
        const channelId = '1523133301827829910';
        const channel = client.channels.cache.get(channelId);
        
        if (channel) {
            const invite = await channel.createInvite({
                maxAge: 0, // Never expire
                maxUses: 0 // Unlimited uses
            });
            return res.redirect(invite.url);
        }
        
        // Fallback jika bot tidak menemukan channel
        res.redirect('https://discord.com/channels/1522876488863584386/1523133301827829910');
    } catch (e) {
        console.error("Gagal membuat invite:", e);
        res.redirect('https://discord.com/channels/1522876488863584386/1523133301827829910');
    }
});

// --- REPORT COMMENTS API ---
app.post('/api/academy/comments/:id/report', (req, res) => {
    try {
        const { id } = req.params;
        const { reason } = req.body;
        
        // Verify User Auth
        const token = req.cookies.auth_token;
        if (!token) return res.status(401).json({ error: 'Unauthorized' });
        let decoded = jwt.verify(token, JWT_SECRET);
        const reporterId = decoded.id || decoded.userId || 'admin';

        db.prepare(`
            INSERT INTO ReportedComments (commentId, reporterId, reason)
            VALUES (?, ?, ?)
        `).run(id, reporterId, reason || 'Melanggar aturan');

        res.json({ success: true, message: 'Laporan berhasil dikirim' });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

// --- ADMIN REPORTS & TIMEOUTS API ---
const adminAuth = (req, res, next) => {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        if (!decoded.isAdmin) throw new Error();
        next();
    } catch (err) {
        return res.status(401).json({ error: 'Invalid token' });
    }
};

app.get('/api/admin/reports', adminAuth, (req, res) => {
    try {
        // Get all pending reports
        const reports = db.prepare(`
            SELECT r.*, c.content, c.userId as reportedUserId, c.username as reportedUsername
            FROM ReportedComments r
            JOIN AcademyComments c ON r.commentId = c.id
            WHERE r.status = 'pending'
            ORDER BY r.createdAt DESC
        `).all();
        res.json(reports);
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/reports/:id/resolve', adminAuth, (req, res) => {
    try {
        db.prepare("UPDATE ReportedComments SET status = 'resolved' WHERE id = ?").run(req.params.id);
        res.json({ success: true });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

app.delete('/api/admin/comments/:id', adminAuth, (req, res) => {
    try {
        db.prepare("DELETE FROM AcademyComments WHERE id = ?").run(req.params.id);
        db.prepare("DELETE FROM AcademyComments WHERE parentId = ?").run(req.params.id); // delete replies
        db.prepare("UPDATE ReportedComments SET status = 'resolved' WHERE commentId = ?").run(req.params.id);
        res.json({ success: true });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/timeout', adminAuth, (req, res) => {
    try {
        const { userId, durationHours } = req.body;
        let timeoutUntil = Date.now();
        if (durationHours === -1) {
            timeoutUntil += 1000 * 365 * 24 * 60 * 60 * 1000; // 1000 years for permanent
        } else {
            timeoutUntil += durationHours * 60 * 60 * 1000;
        }

        db.prepare(`
            INSERT INTO UserTimeouts (userId, timeoutUntil) 
            VALUES (?, ?) 
            ON CONFLICT(userId) DO UPDATE SET timeoutUntil = excluded.timeoutUntil
        `).run(userId, timeoutUntil);

        res.json({ success: true });
    } catch(e) {
        res.status(500).json({ error: e.message });
    }
});

// 🔑 API - Login
app.post('/api/auth/login', (req, res) => {
  const { password } = req.body;
  const dashboardPassword = process.env.DASHBOARD_PASSWORD || 'admin123';
  
  if (password === dashboardPassword) {
    const token = jwt.sign({ isAdmin: true, username: 'admin' }, JWT_SECRET, { expiresIn: '24h' });
    res.cookie('auth_token', token, { httpOnly: true, maxAge: 86400000, path: '/' });
    res.json({ success: true, message: 'Welcome back, Admin!' });
  } else {
    res.status(401).json({ success: false, message: 'Invalid password' });
  }
});



// --- ADMIN ANALYTICS API ---
app.get('/api/admin/stats', adminOnly, (req, res) => {
    try {
        // 1. Sales Trend (Last 7 Days)
        const salesTrend = [];
        for (let i = 6; i >= 0; i--) {
            const date = new Date();
            date.setDate(date.getDate() - i);
            const dateStr = date.toISOString().split('T')[0];
            
            const dayTotal = db.prepare(`
                SELECT SUM(amount) as total 
                FROM Orders 
                WHERE status = 'approved' AND date(createdAt) = date(?)
            `).get(dateStr).total || 0;
            
            salesTrend.push({ date: date.toLocaleDateString('id-ID', { weekday: 'short' }), total: dayTotal });
        }

        // 2. Module Popularity (Top 5)
        const popularity = db.prepare(`
            SELECT m.title, COUNT(p.userId) as count
            FROM AcademyModules m
            LEFT JOIN AcademyProgress p ON m.id = p.moduleId
            GROUP BY m.id
            ORDER BY count DESC
            LIMIT 5
        `).all();

        res.json({ salesTrend, popularity });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- BROADCAST APIs ---
app.post('/api/admin/broadcast', adminOnly, async (req, res) => {
    const { target, message, link } = req.body;
    try {
        const students = db.prepare('SELECT userId FROM AcademyUsers').all();
        let targetIds = [];

        if (target === 'all') {
            targetIds = students.map(s => s.userId);
        } else if (target === 'expiring') {
            const threeDaysMs = 3 * 24 * 60 * 60 * 1000;
            const subs = db.prepare('SELECT userId FROM Subscriptions WHERE expiresAt > ? AND expiresAt < ?').all(Date.now(), Date.now() + threeDaysMs);
            targetIds = subs.map(s => s.userId);
        } else {
            // Filter by Rank
            for (const s of students) {
                const totalSpend = db.prepare("SELECT SUM(amount) as total FROM Orders WHERE userId = ? AND status = 'approved'").get(s.userId)?.total || 0;
                let rank = 'BRONZE';
                if (totalSpend >= 5000000) rank = 'DIAMOND';
                else if (totalSpend >= 1500000) rank = 'GOLD';
                else if (totalSpend >= 500000) rank = 'SILVER';

                if (rank === target) targetIds.push(s.userId);
            }
        }

        // Send DMs
        let count = 0;
        for (const userId of targetIds) {
            try {
                const user = await client.users.fetch(userId).catch(() => null);
                if (user) {
                    const embed = new EmbedBuilder()
                        .setColor('#bc13fe')
                        .setAuthor({ name: '✧ MIRROR INDONESIA BROADCAST ✧', iconURL: 'https://cdn-icons-png.flaticon.com/512/3671/3671852.png' })
                        .setTitle('📢 Pengumuman Penting')
                        .setDescription(message)
                        .setFooter({ text: 'MIRROR INDONESIA Academy • Official Update' })
                        .setTimestamp();

                    const components = [];
                    if (link) {
                        components.push(new ActionRowBuilder().addComponents(
                            new ButtonBuilder().setLabel('Check Now').setStyle(ButtonStyle.Link).setURL(link)
                        ));
                    }

                    await user.send({ embeds: [embed], components });
                    count++;
                }
            } catch (e) { console.error(`Failed to broadcast to ${userId}`, e.message); }
        }

        res.json({ success: true, count });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

// --- BACKUP & RESTORE APIs ---
const AdmZip = require('adm-zip');
const upload = multer({ dest: 'scratch/' });

app.get('/api/admin/backup/export', adminOnly, async (req, res) => {
    try {
        const dbPath = path.join(__dirname, 'database.sqlite');
        const backupPath = path.join(__dirname, 'database_backup.sqlite');
        
        // Create safe backup of sqlite db
        await db.backup(backupPath);

        const zip = new AdmZip();
        zip.addLocalFile(backupPath);
        
        const configPath = path.join(__dirname, 'config.json');
        if (fs.existsSync(configPath)) {
            zip.addLocalFile(configPath);
        }

        const uploadsPath = path.join(__dirname, 'public', 'uploads');
        if (fs.existsSync(uploadsPath)) {
            zip.addLocalFolder(uploadsPath, 'public/uploads');
        }

        const zipBuffer = zip.toBuffer();
        
        if (fs.existsSync(backupPath)) fs.unlinkSync(backupPath);

        res.set('Content-Disposition', `attachment; filename=mirror_backup_${Date.now()}.zip`);
        res.set('Content-Type', 'application/zip');
        res.send(zipBuffer);
    } catch (e) {
        console.error("Backup Error:", e);
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/admin/backup/import', adminOnly, upload.single('backup'), async (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No backup file uploaded' });
    try {
        const zip = new AdmZip(req.file.path);
        
        // We extract to a temporary folder first to be safe
        const extractTemp = path.join(__dirname, 'scratch', 'temp_restore');
        if (!fs.existsSync(extractTemp)) fs.mkdirSync(extractTemp, { recursive: true });
        zip.extractAllTo(extractTemp, true);

        // Close DB
        try { db.close(); } catch(e) {}

        // Helper to find file/dir regardless of nested folders inside zip
        function findFile(dir, name) {
            let res = null;
            function search(current) {
                if(res) return;
                const items = fs.readdirSync(current);
                for(let item of items) {
                    const full = path.join(current, item);
                    if(fs.statSync(full).isDirectory()) search(full);
                    else if(item === name) res = full;
                }
            }
            search(dir);
            return res;
        }

        function findDir(dir, name) {
            let res = null;
            function search(current) {
                if(res) return;
                const items = fs.readdirSync(current);
                for(let item of items) {
                    const full = path.join(current, item);
                    if(fs.statSync(full).isDirectory()) {
                        if(item === name) res = full;
                        else search(full);
                    }
                }
            }
            search(dir);
            return res;
        }

        // Move files
        const extractedBackup = findFile(extractTemp, 'database_backup.sqlite');
        if (extractedBackup) {
            fs.copyFileSync(extractedBackup, path.join(__dirname, 'database', 'database.sqlite'));
        }

        const extractedConfig = findFile(extractTemp, 'config.json');
        if (extractedConfig) {
            fs.copyFileSync(extractedConfig, path.join(__dirname, 'config.json'));
        }

        const extractedUploads = findDir(extractTemp, 'uploads');
        if (extractedUploads) {
            fs.cpSync(extractedUploads, path.join(__dirname, 'public', 'uploads'), { recursive: true, force: true });
        }

        // Cleanup
        fs.rmSync(extractTemp, { recursive: true, force: true });
        fs.unlinkSync(req.file.path);

        res.json({ success: true, message: 'Restore completed. Server restarting...' });

        // Restart Server
        setTimeout(() => {
            process.exit(1);
        }, 2000);
    } catch (e) {
        console.error("Restore Error:", e);
        if (req.file && fs.existsSync(req.file.path)) fs.unlinkSync(req.file.path);
        res.status(500).json({ error: e.message });
    }
});

// ================================================================
// 📦 DATA MANAGER APIs — Per-category download & restore
// ================================================================

// Helper: get config
function getConfigData() {
    const configPath = path.join(__dirname, 'config.json');
    if (fs.existsSync(configPath)) {
        try { return JSON.parse(fs.readFileSync(configPath, 'utf8')); } catch(e) { return {}; }
    }
    return getConfig ? getConfig() : {};
}

// --- GET endpoints (download) ---
app.get('/api/datamanager/modules', adminOnly, (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM AcademyModules ORDER BY createdAt DESC').all();
        const data = rows.map(r => ({ ...r, lessons: JSON.parse(r.lessons || '[]') }));
        res.json(data);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/datamanager/categories', adminOnly, (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM AcademyCategories').all();
        const data = rows.map(r => {
            let subs = r.subItems;
            try { subs = JSON.parse(r.subItems || '[]'); } catch(e) {}
            return { ...r, subItems: subs };
        });
        res.json(data);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/datamanager/orders', adminOnly, (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM Orders ORDER BY createdAt DESC').all();
        res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/datamanager/subscriptions', adminOnly, (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM Subscriptions ORDER BY createdAt DESC').all();
        res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/datamanager/trials', adminOnly, (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM Trials ORDER BY claimedAt DESC').all();
        res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/datamanager/users', adminOnly, (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM AcademyUsers').all();
        res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/datamanager/research', adminOnly, (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM Research ORDER BY date DESC').all();
        res.json(rows);
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.get('/api/datamanager/config', adminOnly, (req, res) => {
    try {
        res.json(getConfigData());
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// --- POST/Restore endpoints (upload & replace) ---
app.post('/api/datamanager/modules/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!Array.isArray(data)) return res.status(400).json({ error: 'Data harus berupa array' });
        db.prepare('DELETE FROM AcademyModules').run();
        const insert = db.prepare(`INSERT OR REPLACE INTO AcademyModules (id, title, category, subCategory, customThumb, lessons, requiredRole, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        const insertMany = db.transaction((items) => {
            for (const m of items) {
                insert.run(m.id, m.title, m.category, m.subCategory || null, m.customThumb || null,
                    typeof m.lessons === 'string' ? m.lessons : JSON.stringify(m.lessons || []),
                    m.requiredRole || null, m.createdAt || new Date().toISOString());
            }
        });
        insertMany(data);
        res.json({ success: true, count: data.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/datamanager/categories/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!Array.isArray(data)) return res.status(400).json({ error: 'Data harus berupa array' });
        db.prepare('DELETE FROM AcademyCategories').run();
        const insert = db.prepare(`INSERT OR REPLACE INTO AcademyCategories (id, name, icon, requiredRole, subItems) VALUES (?, ?, ?, ?, ?)`);
        const insertMany = db.transaction((items) => {
            for (const c of items) {
                insert.run(c.id, c.name, c.icon || '', c.requiredRole || null,
                    typeof c.subItems === 'string' ? c.subItems : JSON.stringify(c.subItems || []));
            }
        });
        insertMany(data);
        res.json({ success: true, count: data.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/datamanager/orders/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!Array.isArray(data)) return res.status(400).json({ error: 'Data harus berupa array' });
        // Insert orders, skip existing ones (preserve current data, add missing)
        const insert = db.prepare(`INSERT OR IGNORE INTO Orders (id, userId, username, productName, amount, status, createdAt, proofUrl, orderId, roleId) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
        const insertMany = db.transaction((items) => {
            for (const o of items) {
                insert.run(o.id || o.orderId || Date.now().toString(), o.userId || '', o.username || '', o.productName || '', o.amount || 0, o.status || 'pending', o.createdAt || new Date().toISOString(), o.proofUrl || null, o.orderId || null, o.roleId || null);
            }
        });
        insertMany(data);
        res.json({ success: true, count: data.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/datamanager/subscriptions/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!Array.isArray(data)) return res.status(400).json({ error: 'Data harus berupa array' });
        const insert = db.prepare(`INSERT OR IGNORE INTO Subscriptions (id, userId, username, productName, roleId, expiresAt, isLifetime, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
        const insertMany = db.transaction((items) => {
            for (const s of items) {
                insert.run(s.id || Date.now().toString(), s.userId || '', s.username || '', s.productName || '', s.roleId || null, s.expiresAt || null, s.isLifetime || 0, s.createdAt || new Date().toISOString());
            }
        });
        insertMany(data);
        res.json({ success: true, count: data.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/datamanager/trials/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!Array.isArray(data)) return res.status(400).json({ error: 'Data harus berupa array' });
        const insert = db.prepare(`INSERT OR IGNORE INTO Trials (userId, claimedAt, expiresAt, isReminded) VALUES (?, ?, ?, ?)`);
        const insertMany = db.transaction((items) => {
            for (const t of items) {
                insert.run(t.userId || '', t.claimedAt || 0, t.expiresAt || 0, t.isReminded || 0);
            }
        });
        insertMany(data);
        res.json({ success: true, count: data.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/datamanager/users/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!Array.isArray(data)) return res.status(400).json({ error: 'Data harus berupa array' });
        const insert = db.prepare(`INSERT OR IGNORE INTO AcademyUsers (userId, username, avatarUrl, joinedAt, streak, lastActivity) VALUES (?, ?, ?, ?, ?, ?)`);
        const insertMany = db.transaction((items) => {
            for (const u of items) {
                insert.run(u.userId || '', u.username || '', u.avatarUrl || null, u.joinedAt || new Date().toISOString(), u.streak || 0, u.lastActivity || null);
            }
        });
        insertMany(data);
        res.json({ success: true, count: data.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/datamanager/research/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!Array.isArray(data)) return res.status(400).json({ error: 'Data harus berupa array' });
        db.prepare('DELETE FROM Research').run();
        const insert = db.prepare(`INSERT OR REPLACE INTO Research (id, title, date, thumbUrl, pdfUrl) VALUES (?, ?, ?, ?, ?)`);
        const insertMany = db.transaction((items) => {
            for (const r of items) {
                insert.run(r.id, r.title, r.date || '', r.thumbUrl || null, r.pdfUrl || null);
            }
        });
        insertMany(data);
        res.json({ success: true, count: data.length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/datamanager/config/restore', adminOnly, (req, res) => {
    try {
        const { data } = req.body;
        if (!data || typeof data !== 'object') return res.status(400).json({ error: 'Config harus berupa objek' });
        const configPath = path.join(__dirname, 'config.json');
        fs.writeFileSync(configPath, JSON.stringify(data, null, 2), 'utf8');
        res.json({ success: true, count: Object.keys(data).length });
    } catch(e) { res.status(500).json({ error: e.message }); }
});

// --- REAL-TIME UTILITY ---
function broadcastToAdmins(data) {
  const payload = `data: ${JSON.stringify(data)}\n\n`;
  sseClients.forEach(client => client.res.write(payload));
}

// --- USER PROFILE API ---
app.get('/api/user/profile', async (req, res) => {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ error: 'Unauthorized' });
    
    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const userId = String(decoded.userId || decoded.id); 
        console.log(`[PROFILE DEBUG] Fetching data for: ${userId} (${decoded.username})`);
        
        // 1. Get Rank & Stats
        const totalSpend = db.prepare("SELECT SUM(amount) as total FROM Orders WHERE userId = ? AND status = 'approved'").get(userId)?.total || 0;
        const sub = db.prepare("SELECT * FROM Subscriptions WHERE userId = ? ORDER BY expiresAt DESC LIMIT 1").get(userId);
        
        let rank = 'BRONZE';
        let rankColor = '#6B8FA8';
        if (totalSpend >= 5000000) { rank = 'DIAMOND'; rankColor = '#bc13fe'; }
        else if (totalSpend >= 1500000) { rank = 'GOLD'; rankColor = '#FFD166'; }
        else if (totalSpend >= 500000) { rank = 'SILVER'; rankColor = '#00D4FF'; }

        // 2. Get Progress
        const totalModules = db.prepare("SELECT COUNT(*) as count FROM AcademyModules").get().count;
        const completedModules = db.prepare("SELECT COUNT(DISTINCT moduleId) as count FROM AcademyProgress WHERE userId = ?").get(userId).count;
        const progressPercent = totalModules > 0 ? Math.round((completedModules / totalModules) * 100) : 0;

        let activeStatus = 'Free Member';
        let expiryDate = null;
        if (sub) {
            if (sub.isLifetime || String(sub.productName).toLowerCase().includes('lifetime')) {
                activeStatus = 'Lifetime Elite';
            } else {
                const diff = Number(sub.expiresAt) - Date.now();
                if (diff > 0) {
                    activeStatus = 'Active Member';
                    expiryDate = sub.expiresAt;
                } else {
                    activeStatus = 'Expired Member';
                }
            }
        }

        // 3. Get Streak
        const userDb = db.prepare('SELECT streak FROM AcademyUsers WHERE userId = ?').get(userId);
        const streak = userDb?.streak || 0;

        console.log(`[PROFILE DEBUG] Result: Rank=${rank}, Status=${activeStatus}, Progress=${progressPercent}%, Streak=${streak}`);

        res.json({
            username: decoded.username,
            userId: userId,
            rank,
            rankColor,
            totalSpend,
            activeStatus,
            expiry: expiryDate,
            progress: progressPercent,
            completed: completedModules,
            total: totalModules,
            streak: streak
        });
    } catch (e) { 
        console.error("[PROFILE ERROR]", e);
        res.status(500).json({ error: e.message }); 
    }
});

// 🧪 RESEARCH APIs
app.get('/api/academy/research', userAuth, async (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM AcademyResearch ORDER BY createdAt DESC').all();
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academy/research', adminOnly, (req, res) => {
    const { id, title, date, thumbUrl, pdfUrl } = req.body;
    try {
        db.prepare('INSERT OR REPLACE INTO AcademyResearch (id, title, date, thumbUrl, pdfUrl) VALUES (?, ?, ?, ?, ?)')
          .run(id, title, date, thumbUrl, pdfUrl);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academy/research/:id', adminOnly, (req, res) => {
    try {
        db.prepare('DELETE FROM AcademyResearch WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academy/upload-pdf', adminOnly, (req, res) => {
    const { file, fileName } = req.body;
    try {
        const base64Data = file.replace(/^data:application\/pdf;base64,/, "");
        const name = `report_${Date.now()}_${fileName}`;
        const dir = path.join(__dirname, 'public', 'uploads', 'research');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), base64Data, 'base64');
        res.json({ success: true, url: `/uploads/research/${name}` });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

// 📚 E-BOOKS APIs
app.get('/api/academy/ebooks', userAuth, async (req, res) => {
    try {
        const rows = db.prepare('SELECT * FROM AcademyEbooks ORDER BY createdAt DESC').all();
        res.json(rows);
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academy/ebooks', adminOnly, (req, res) => {
    const { id, title, date, thumbUrl, pdfUrl } = req.body;
    try {
        db.prepare('INSERT OR REPLACE INTO AcademyEbooks (id, title, date, thumbUrl, pdfUrl) VALUES (?, ?, ?, ?, ?)')
          .run(id, title, date, thumbUrl, pdfUrl);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.delete('/api/academy/ebooks/:id', adminOnly, (req, res) => {
    try {
        db.prepare('DELETE FROM AcademyEbooks WHERE id = ?').run(req.params.id);
        res.json({ success: true });
    } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/academy/upload-ebook-pdf', adminOnly, (req, res) => {
    const { file, fileName } = req.body;
    try {
        const base64Data = file.replace(/^data:application\/pdf;base64,/, "");
        const name = `ebook_${Date.now()}_${fileName}`;
        const dir = path.join(__dirname, 'public', 'uploads', 'ebooks');
        if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, name), base64Data, 'base64');
        res.json({ success: true, url: `/uploads/ebooks/${name}` });
    } catch (e) { res.status(500).json({ error: e.message }); }
});



app.use(express.static('public'));

// 🔓 User Auth (Discord OAuth2)
app.get('/api/auth/discord/login', (req, res) => {
    const clientId = process.env.CLIENT_ID;
    const tunnelUrl = getTunnelUrl() || `${req.protocol}://${req.get('host')}`;
    const redirectUri = encodeURIComponent(`${tunnelUrl}/api/auth/discord/callback`);
    const url = `https://discord.com/api/oauth2/authorize?client_id=${clientId}&redirect_uri=${redirectUri}&response_type=code&scope=identify%20email%20guilds%20guilds.members.read`;
    res.redirect(url);
});

app.get('/api/auth/discord/callback', async (req, res) => {
    const { code } = req.query;
    const tunnelUrl = getTunnelUrl() || `${req.protocol}://${req.get('host')}`;
    if (!code) return res.redirect('/academy/academy.html?error=no_code');

    try {
        const axios = require('axios');
        const tokenResponse = await axios.post('https://discord.com/api/oauth2/token', new URLSearchParams({
            client_id: process.env.CLIENT_ID,
            client_secret: process.env.CLIENT_SECRET,
            grant_type: 'authorization_code',
            code,
            redirect_uri: `${tunnelUrl}/api/auth/discord/callback`
        }), { headers: { 'Content-Type': 'application/x-www-form-urlencoded' } });

        const { access_token } = tokenResponse.data;
        const userResponse = await axios.get('https://discord.com/api/users/@me', {
            headers: { authorization: `Bearer ${access_token}` }
        });

        const userData = userResponse.data;
        const avatarUrl = userData.avatar ? `https://cdn.discordapp.com/avatars/${userData.id}/${userData.avatar}.png` : null;

        // Check for subscription (roles in Discord)
        const guild = client.guilds.cache.get(process.env.GUILD_ID);
        let hasSubscription = false;
        let isDiscordAdmin = false;
        
        if (guild) {
            try {
                const member = await guild.members.fetch(userData.id).catch(() => null);
                if (member) {
                    const userRoles = Array.from(member.roles.cache.keys());
                    const config = getConfig();
                    const productRoleIds = config.products.map(p => p.roleId);
                    const trialRoleId = config.trialSettings ? config.trialSettings.roleId : null;
                    
                    // Check if user has any product role or trial role or admin role
                    hasSubscription = userRoles.some(roleId => 
                        productRoleIds.includes(roleId) || 
                        roleId === trialRoleId || 
                        roleId === ADMIN_ROLE_ID
                    );
                    
                    if (userRoles.includes(ADMIN_ROLE_ID)) isDiscordAdmin = true;
                }
            } catch (err) {
                console.error('Error fetching member roles:', err);
            }
        }

        if (!hasSubscription && !isDiscordAdmin) {
            return res.redirect('/academy/login.html?error=no_subscription');
        }

        // Save/Update Academy User
        db.prepare(`
            INSERT INTO AcademyUsers (userId, username, email, avatar, lastLogin, lastActivity, status)
            VALUES (?, ?, ?, ?, ?, ?, 'online')
            ON CONFLICT(userId) DO UPDATE SET
                username = excluded.username,
                email = excluded.email,
                avatar = excluded.avatar,
                lastLogin = excluded.lastLogin,
                lastActivity = excluded.lastActivity,
                status = 'online'
        `).run(userData.id, userData.username, userData.email || 'N/A', avatarUrl, Date.now(), Date.now());

        const token = jwt.sign({ 
            id: userData.id, 
            username: userData.username, 
            isAdmin: isDiscordAdmin 
        }, JWT_SECRET, { expiresIn: '7d' });
        
        res.cookie('auth_token', token, { httpOnly: true, maxAge: 7 * 86400000, path: '/' });
        
        res.redirect('/academy/academy.html');
    } catch (e) {
        console.error('OAuth Error:', e.response ? e.response.data : e.message);
        res.redirect('/academy/login.html?error=auth_failed');
    }
});

app.get('/api/auth/me', async (req, res) => {
    const token = req.cookies.auth_token;
    if (!token) return res.status(401).json({ authenticated: false });

    try {
        const decoded = jwt.verify(token, JWT_SECRET);
        const uid = String(decoded.id || decoded.userId || '');
        const username = decoded.username || '';
        let roles = [];
        let avatar = decoded.avatar || null;

        if (!decoded.isAdmin && uid) {
            db.prepare("UPDATE AcademyUsers SET lastActivity = ?, status = 'online' WHERE userId = ?")
              .run(Date.now(), uid);

            const guild = client.guilds.cache.get(process.env.GUILD_ID);
            if (guild) {
                const member = await guild.members.fetch(uid).catch(() => null);
                if (member) {
                    roles = Array.from(member.roles.cache.keys());
                    avatar = member.user.displayAvatarURL();

                    // 🔥 UPDATE STREAK LOGIC
                    const userDb = db.prepare('SELECT streak, lastStreakUpdate FROM AcademyUsers WHERE userId = ?').get(uid);
                    if (userDb) {
                        const now = new Date();
                        now.setHours(0,0,0,0);
                        const lastUpdate = new Date(userDb.lastStreakUpdate || 0);
                        lastUpdate.setHours(0,0,0,0);

                        const diffDays = Math.floor((now - lastUpdate) / (1000 * 60 * 60 * 24));

                        if (diffDays === 1) {
                            db.prepare('UPDATE AcademyUsers SET streak = streak + 1, lastStreakUpdate = ? WHERE userId = ?').run(Date.now(), uid);
                        } else if (diffDays > 1) {
                            db.prepare('UPDATE AcademyUsers SET streak = 1, lastStreakUpdate = ? WHERE userId = ?').run(Date.now(), uid);
                        } else if (userDb.lastStreakUpdate === 0) {
                            db.prepare('UPDATE AcademyUsers SET streak = 1, lastStreakUpdate = ? WHERE userId = ?').run(Date.now(), uid);
                        }
                    }
                }
            }
        }

        // Fetch subscription details
        let sub = db.prepare('SELECT productName, expiresAt FROM Subscriptions WHERE userId = ? ORDER BY expiresAt DESC LIMIT 1').get(uid);
        if (!sub && username) {
            const guild = client.guilds.cache.get(process.env.GUILD_ID);
            if (guild) {
                const member = guild.members.cache.find(m => m.user.username.toLowerCase() === username.toLowerCase());
                if (member) {
                    sub = db.prepare('SELECT productName, expiresAt FROM Subscriptions WHERE userId = ? ORDER BY expiresAt DESC LIMIT 1').get(member.id);
                }
            }
        }

        if (avatar && !avatar.startsWith('http')) {
            avatar = `https://cdn.discordapp.com/avatars/${uid}/${avatar}.png`;
        }

        res.json({
            authenticated: true,
            id: uid,
            username,
            isAdmin: decoded.isAdmin || roles.includes(ADMIN_ROLE_ID),
            roles,
            avatar,
            subscription: sub ? {
                plan: sub.productName,
                expiresAt: sub.expiresAt,
                isLifetime: sub.expiresAt === null
            } : null
        });
    } catch (e) {
        res.status(401).json({ authenticated: false });
    }
});

// API - Academy Students List (Admin Only)
app.get('/api/academy/students', adminOnly, (req, res) => {
    try {
        // Mark inactive users as offline
        db.prepare("UPDATE AcademyUsers SET status = 'offline' WHERE lastActivity < ? AND status = 'online'").run(Date.now() - 300000); // 5 mins

        const students = db.prepare('SELECT * FROM AcademyUsers ORDER BY lastActivity DESC').all();
        res.json({ success: true, data: students });
    } catch (e) {
        res.status(500).json({ success: false, error: e.message });
    }
});

app.get('/api/auth/logout', (req, res) => {
    res.clearCookie('auth_token');
    res.json({ success: true });
});
const uploadsDir = path.join(__dirname, 'public', 'uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });

// API - Chat Image Upload
app.post('/api/chats/upload', (req, res) => {
  const { image, fileName } = req.body;
  if (!image) return res.status(400).json({ success: false, error: 'No image data' });

  try {
    const base64Data = image.replace(/^data:image\/\w+;base64,/, "");
    const ext = fileName.split('.').pop() || 'png';
    const newFileName = `chat_${Date.now()}.${ext}`;
    const filePath = path.join(uploadsDir, newFileName);

    fs.writeFileSync(filePath, base64Data, 'base64');
    
    const url = `/uploads/${newFileName}`;
    res.json({ success: true, url });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// API - Get Config
app.get('/api/config', (req, res) => {
  try {
    const currentConfig = getConfig();
    res.json(currentConfig);
  } catch (error) {
    res.status(500).json({ error: 'Failed to read configuration' });
  }
});

// 📈 ADVANCED ANALYTICS FOR CHARTS
app.get('/api/analytics/detailed', adminOnly, (req, res) => {
  try {
    const last7Days = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      last7Days.push(d.toISOString().split('T')[0]);
    }

    const salesData = last7Days.map(date => {
      const row = db.prepare("SELECT SUM(amount) as total FROM Orders WHERE status = 'approved' AND date(createdAt) = date(?)").get(date);
      return row.total || 0;
    });

    const userData = last7Days.map(date => {
      const row = db.prepare("SELECT COUNT(*) as count FROM Users WHERE date(createdAt) = date(?)").get(date);
      return row.count || 0;
    });

    const popularModules = db.prepare(`
      SELECT m.title, COUNT(p.userId) as completions 
      FROM AcademyModules m 
      LEFT JOIN AcademyProgress p ON m.id = p.moduleId 
      GROUP BY m.id 
      ORDER BY completions DESC 
      LIMIT 5
    `).all();

    const recentActivity = db.prepare(`
      SELECT u.username, m.title as module, p.lessonIndex, p.completedAt 
      FROM AcademyProgress p
      JOIN AcademyUsers u ON p.userId = u.userId
      JOIN AcademyModules m ON p.moduleId = m.id
      ORDER BY p.completedAt DESC
      LIMIT 10
    `).all();

    res.json({
      labels: last7Days.map(d => d.split('-').slice(1).reverse().join('/')),
      sales: salesData,
      users: userData,
      popular: {
        labels: popularModules.map(m => m.title),
        data: popularModules.map(m => m.completions)
      },
      activity: recentActivity
    });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// API - Get Admin Status
app.get('/api/admin-status', (req, res) => {
  try {
    const rec = db.prepare("SELECT value FROM Settings WHERE key = 'admin_status'").get();
    res.json({ success: true, status: rec ? rec.value : 'online' });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});


// API - Set Admin Status
app.post('/api/admin-status', (req, res) => {
  const { status } = req.body;
  if (!['online', 'offline'].includes(status)) return res.status(400).json({ success: false, message: 'Invalid status' });
  try {
    db.prepare("INSERT OR REPLACE INTO Settings (key, value) VALUES ('admin_status', ?)").run(status);
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

app.get('/api/maintenance', adminOnly, (req, res) => {
  try {
    const rec = db.prepare("SELECT value FROM Settings WHERE key = 'maintenance_mode'").get();
    res.json({ enabled: rec ? rec.value === 'true' : false });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

app.post('/api/maintenance', adminOnly, (req, res) => {
  const { enabled } = req.body;
  try {
    db.prepare("INSERT OR REPLACE INTO Settings (key, value) VALUES ('maintenance_mode', ?)").run(String(enabled));
    res.json({ success: true });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// API - Trigger Manual Backup
app.post('/api/admin/backup', adminOnly, async (req, res) => {
  try {
    await backupDatabase(client);
    res.json({ success: true, message: 'Backup initiated successfully' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// API - Save Config
app.post('/api/config', (req, res) => {
  const newConfig = req.body;
  try {
    const result = saveConfig(newConfig);
    if (result.success) {
      res.json({ success: true });
      try {
        const { autoRefreshStore } = require('./events/interactionCreate');
        autoRefreshStore(client);
      } catch (err) {
        console.error("Failed to auto-refresh store panel:", err.message);
      }
      try {
        logAdminAction('DashboardAdmin', 'UPDATE_CONFIG', 'Admin updated global configuration');
      } catch (e) {
        console.error("Failed to log admin action:", e.message);
      }
    } else {
      res.status(500).json(result);
    }
  } catch (e) {
    if (!res.headersSent) {
      res.status(500).json({ success: false, error: e.message });
    } else {
      console.error("Error after headers sent:", e.message);
    }
  }
});

// API - Get Secrets (.env)
app.get('/api/secrets', (req, res) => {
  try {
    const envPath = path.join(__dirname, '.env');
    if (!fs.existsSync(envPath)) return res.json({});
    const content = fs.readFileSync(envPath, 'utf8');
    const secrets = {};
    content.split('\n').forEach(line => {
      const parts = line.split('=');
      if (parts.length >= 2) {
        const key = parts[0].trim();
        const value = parts.slice(1).join('=').trim().replace(/^["']|["']$/g, '');
        // Only return specific keys for security
        const allowed = ['TOKEN', 'CLIENT_ID', 'GUILD_ID', 'TELEGRAM_BOT_TOKEN', 'TELEGRAM_CHAT_ID', 'GEMINI_API_KEY', 'NGROK_TOKEN', 'ADMIN_ORDER_CHANNEL_ID', 'ADMIN_WD_CHANNEL_ID', 'PROOF_CHANNEL_ID'];
        if (allowed.includes(key)) secrets[key] = value;
      }
    });
    res.json(secrets);
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// API - Save Secrets (.env)
app.post('/api/secrets', (req, res) => {
  try {
    const newSecrets = req.body;
    const envPath = path.join(__dirname, '.env');
    let content = fs.existsSync(envPath) ? fs.readFileSync(envPath, 'utf8') : '';
    
    Object.entries(newSecrets).forEach(([key, value]) => {
      const regex = new RegExp(`^${key}=.*`, 'm');
      if (content.match(regex)) {
        content = content.replace(regex, `${key}=${value}`);
      } else {
        content += `\n${key}=${value}`;
      }
    });

    fs.writeFileSync(envPath, content.trim() + '\n');
    logAdminAction('DashboardAdmin', 'UPDATE_SECRETS', 'Admin updated bot credentials in .env');
    res.json({ success: true, message: 'Secrets saved! Restart the bot to apply changes.' });
  } catch (e) { res.status(500).json({ error: e.message }); }
});

// API - Restart Bot
app.post('/api/restart', (req, res) => {
  res.json({ success: true, message: 'Bot sedang merestart...' });
  logAdminAction('DashboardAdmin', 'RESTART_BOT', 'Admin triggered remote restart');
  setTimeout(() => {
    process.exit(0);
  }, 2000);
});

// API - Chat List
app.get('/api/chats', (req, res) => {
  try {
    const chats = db.prepare(`
      SELECT CAST(userId AS TEXT) as userId, username, MAX(timestamp) as lastMessage, 
      (SELECT COUNT(*) FROM ChatMessages WHERE userId = t.userId AND isRead = 0 AND role = 'user') as unreadCount
      FROM ChatMessages t
      GROUP BY userId
      ORDER BY lastMessage DESC
    `).all();
    res.json({ success: true, data: chats });
  } catch (e) { 
    console.error('[API ERROR] /api/chats', e);
    res.status(500).json({ success: false, error: e.message }); 
  }
});

// API - Chat History
app.get('/api/chats/:userId', (req, res) => {
  const { userId } = req.params;
  // Removed verbose log — was causing log spam from admin chat polling
  try {
    const messages = db.prepare('SELECT * FROM ChatMessages WHERE userId = ? ORDER BY timestamp ASC').all(String(userId));
    // Mark as read
    db.prepare("UPDATE ChatMessages SET isRead = 1 WHERE userId = ? AND role = 'user'").run(String(userId));
    res.json({ success: true, data: messages });
  } catch (e) { 
    console.error('[API ERROR] /api/chats/:userId', e);
    res.status(500).json({ success: false, error: e.message }); 
  }
});

// API - Send Chat Message
app.post('/api/chats/:userId', async (req, res) => {
  const { userId } = req.params;
  const { message } = req.body;
  if (!message) return res.status(400).json({ success: false, error: 'Message required' });

  try {
    // 1. ALWAYS save to DB first so chat history is preserved
    const timestamp = Date.now();
    db.prepare('INSERT INTO ChatMessages (userId, username, role, message, timestamp, isRead) VALUES (?, ?, ?, ?, ?, ?)')
      .run(String(userId), 'Admin', 'admin', message, timestamp, 1);

    // 2. Real-time broadcast to user-side (SSE)
    broadcastSupport({ userId, username: 'Admin', message, sender: 'admin', timestamp });

    // 3. Try to send Discord DM (best-effort, non-blocking for the response)
    let dmSent = false;
    try {
      const user = await client.users.fetch(userId).catch(() => null);
      if (user) {
        const { EmbedBuilder, AttachmentBuilder } = require('discord.js');
        const { COLORS } = require('./utils/embeds');
        
        let options = { embeds: [] };
        const embed = new EmbedBuilder()
          .setColor(COLORS.CYAN)
          .setAuthor({ name: '✧ MIRROR INDONESIA SUPPORT ✧', iconURL: 'https://cdn-icons-png.flaticon.com/512/3671/3671852.png' })
          .setFooter({ text: 'Official 24/7 Support Matrix' });

        if (message.startsWith('[IMAGE] ')) {
          const relativePath = message.replace('[IMAGE] ', '');
          const fullPath = path.join(__dirname, 'public', relativePath);
          
          if (fs.existsSync(fullPath)) {
            const attachment = new AttachmentBuilder(fullPath);
            embed.setImage(`attachment://${path.basename(fullPath)}`);
            options.embeds = [embed];
            options.files = [attachment];
          } else {
            embed.setDescription(message);
            options.embeds = [embed];
          }
        } else {
          embed.setDescription(message);
          options.embeds = [embed];
        }

        await user.send(options);
        dmSent = true;
      }
    } catch (dmErr) {
      console.warn('[CHAT] Discord DM failed (message still saved to DB):', dmErr.message);
    }

    res.json({ success: true, dmSent });
  } catch (e) { 
    console.error('[SEND CHAT ERROR]', e);
    res.status(500).json({ success: false, error: e.message }); 
  }
});

// API - Bot Status
app.get('/api/status', (req, res) => {
  res.json({
    online: client.isReady(),
    uptime: process.uptime(),
    ping: client.ws.ping,
    users: client.users.cache.size,
    guilds: client.guilds.cache.size
  });
});

// API - Analytics (extended: 7-day + affiliates)
app.get('/api/analytics', (req, res) => {
  try {
    const today = new Date(); today.setHours(0, 0, 0, 0);
    const todayISO = today.toISOString();

    // Daily totals
    const dailySales = db.prepare("SELECT productId, amount FROM Orders WHERE status = 'approved' AND createdAt >= ?").all(todayISO);
    let totalSales = 0; const salesByProduct = {};
    dailySales.forEach(o => {
      totalSales += o.amount;
      const baseId = o.productId.split(':')[0];
      salesByProduct[baseId] = (salesByProduct[baseId] || 0) + 1;
    });

    // Last 7 days revenue
    const sevenDays = [];
    for (let i = 6; i >= 0; i--) {
      const d = new Date(); d.setDate(d.getDate() - i); d.setHours(0,0,0,0);
      const dEnd = new Date(d); dEnd.setHours(23,59,59,999);
      const row = db.prepare("SELECT SUM(amount) as total FROM Orders WHERE status='approved' AND createdAt >= ? AND createdAt <= ?").get(d.toISOString(), dEnd.toISOString());
      sevenDays.push({ date: d.toLocaleDateString('id-ID', {weekday:'short', day:'numeric'}), total: row.total || 0 });
    }

    // Monthly revenue
    const thisMonthStart = new Date(); thisMonthStart.setDate(1); thisMonthStart.setHours(0,0,0,0);
    const lastMonthStart = new Date(thisMonthStart); lastMonthStart.setMonth(lastMonthStart.getMonth()-1);
    const lastMonthEnd = new Date(thisMonthStart); lastMonthEnd.setMilliseconds(-1);
    const thisMonth = db.prepare("SELECT SUM(amount) as t FROM Orders WHERE status='approved' AND createdAt >= ?").get(thisMonthStart.toISOString()).t || 0;
    const lastMonth = db.prepare("SELECT SUM(amount) as t FROM Orders WHERE status='approved' AND createdAt >= ? AND createdAt <= ?").get(lastMonthStart.toISOString(), lastMonthEnd.toISOString()).t || 0;

    // Top affiliates
    const topAffiliates = db.prepare("SELECT code, totalEarned, monthlyEarned FROM Affiliates ORDER BY monthlyEarned DESC LIMIT 5").all();

    // Top clicks
    const clicksData = db.prepare("SELECT * FROM ProductClicks ORDER BY clicks DESC LIMIT 5").all();

    // Total subscribers active
    const activeSubscribers = db.prepare("SELECT COUNT(*) as c FROM Subscriptions WHERE expiresAt IS NULL OR expiresAt > ?").get(Date.now()).c;

    res.json({
      success: true,
      data: { totalDailySales: totalSales, salesCount: dailySales.length, salesByProduct, topClicks: clicksData, sevenDays, thisMonth, lastMonth, topAffiliates, activeSubscribers }
    });
  } catch (error) {
    res.status(500).json({ success: false, error: error.message });
  }
});



// API - Orders List
app.get('/api/orders', (req, res) => {
  try {
    const { status, limit = 50 } = req.query;
    let query = 'SELECT * FROM Orders';
    const params = [];
    if (status && status !== 'all') { query += ' WHERE status = ?'; params.push(status); }
    query += ' ORDER BY createdAt DESC LIMIT ?';
    params.push(parseInt(limit));
    const orders = db.prepare(query).all(...params);
    res.json({ success: true, data: orders });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// API - Approve/Reject Order from Dashboard
app.post('/api/orders/:orderId/:action', async (req, res) => {
    const { orderId, action } = req.params;
    const { supportScreenshot } = req.body;
    try {
        const { approveOrder, rejectOrder } = require('./utils/adminActions');
        let result;
        if (action === 'approve') result = await approveOrder(client, orderId, 'dashboard', 'WebAdmin', supportScreenshot);
        else if (action === 'reject') result = await rejectOrder(client, orderId, 'dashboard', 'WebAdmin');
        else return res.status(400).json({ success: false, message: 'Invalid action' });
    
    if (result.success) {
      broadcastSSE('order_update', { orderId, status: action === 'approve' ? 'approved' : 'rejected' });
      try {
        logAdminAction('WebAdmin', action.toUpperCase() + '_ORDER', `Order ${orderId} ${action} via dashboard`);
      } catch (e) {
        console.error("Failed to log admin action:", e.message);
      }
    }
    res.json(result);
  } catch (e) { 
    console.error('[API ERROR] Order Action:', e);
    res.status(500).json({ success: false, message: e.message }); 
  }
});

// API - Subscribers List
app.get('/api/subscribers', (req, res) => {
  try {
    const now = Date.now();
    const subs = db.prepare('SELECT * FROM Subscriptions ORDER BY expiresAt ASC').all();
    const enriched = subs.map(s => ({
      ...s,
      isExpired: s.expiresAt !== null && s.expiresAt <= now,
      daysLeft: s.expiresAt ? Math.ceil((s.expiresAt - now) / 86400000) : null
    }));
    res.json({ success: true, data: enriched });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// API - Broadcast DM to all active subscribers
app.post('/api/broadcast', async (req, res) => {
  const { message, imageUrl } = req.body;
  if (!message) return res.status(400).json({ success: false, error: 'Message required' });
  try {
    const subs = db.prepare('SELECT DISTINCT userId FROM Subscriptions WHERE expiresAt IS NULL OR expiresAt > ?').all(Date.now());
    const uniqueIds = [...new Set(subs.map(s => s.userId))];
    let sent = 0, failed = 0;

    const { EmbedBuilder } = require('discord.js');
    const { COLORS } = require('./utils/embeds');

    for (const userId of uniqueIds) {
      try {
        const user = await client.users.fetch(userId).catch(() => null);
        if (user) { 
          if (imageUrl) {
            const embed = new EmbedBuilder()
              .setColor(COLORS.GOLD || '#FFD700')
              .setAuthor({ name: '📢 MIRROR INDONESIA ANNOUNCEMENT', iconURL: 'https://cdn-icons-png.flaticon.com/512/3671/3671852.png' })
              .setDescription(message)
              .setImage(imageUrl)
              .setTimestamp()
              .setFooter({ text: 'Official Broadcast System' });
            await user.send({ embeds: [embed] }).catch(() => null);
          } else {
            await user.send({ content: message }).catch(() => null); 
          }
          sent++; 
        }
        else failed++;
      } catch(e) { failed++; }
    }
    res.json({ success: true, sent, failed, total: uniqueIds.length });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// API - Send Promo Message to Discord Channel (Bot sends it)
app.post('/api/send-promo', async (req, res) => {
  const { channelId, messageText, imageBase64, imageFileName, mentionEveryone, selectedButtonIds } = req.body;
  if (!channelId) return res.status(400).json({ success: false, error: 'Channel ID wajib diisi.' });
  if (!messageText && !imageBase64) return res.status(400).json({ success: false, error: 'Pesan atau gambar wajib diisi.' });

  try {
    const channel = await client.channels.fetch(channelId).catch(() => null);
    if (!channel) return res.status(404).json({ success: false, error: 'Channel tidak ditemukan atau bot tidak punya akses.' });

    const { ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    const config = getConfig();

    // Build content with optional @everyone
    let content = '';
    if (mentionEveryone) content += '@everyone\n';
    if (messageText) content += messageText;

    // Build files array if image is provided
    const files = [];
    if (imageBase64) {
      const base64Data = imageBase64.replace(/^data:image\/\w+;base64,/, '');
      const ext = (imageFileName || 'image.png').split('.').pop() || 'png';
      const tempName = `promo_${Date.now()}.${ext}`;
      const tempDir = path.join(__dirname, 'public', 'uploads', 'promo');
      if (!fs.existsSync(tempDir)) fs.mkdirSync(tempDir, { recursive: true });
      const tempPath = path.join(tempDir, tempName);
      fs.writeFileSync(tempPath, base64Data, 'base64');
      files.push(new AttachmentBuilder(tempPath, { name: tempName }));
    }

    // Build button rows from selected custom buttons
    const components = [];
    if (selectedButtonIds && selectedButtonIds.length > 0 && config.customButtons) {
      const btnRow = new ActionRowBuilder();
      let count = 0;
      for (const btnId of selectedButtonIds) {
        if (count >= 5) break;
        const cb = config.customButtons.find(b => b.id === btnId);
        if (!cb || !cb.url) continue;
        const btn = new ButtonBuilder()
          .setLabel(cb.label)
          .setStyle(ButtonStyle.Link)
          .setURL(cb.url);
        if (cb.emoji) {
          try {
            const match = cb.emoji.match(/<a?:[^:]+:(\d+)>/);
            if (match) btn.setEmoji(match[1]);
            else btn.setEmoji(cb.emoji);
          } catch (e) {}
        }
        btnRow.addComponents(btn);
        count++;
      }
      if (count > 0) components.push(btnRow);
    }

    const msgPayload = {};
    if (content.trim()) msgPayload.content = content;
    if (files.length > 0) msgPayload.files = files;
    if (components.length > 0) msgPayload.components = components;

    const sentMsg = await channel.send(msgPayload);
    res.json({ success: true, messageId: sentMsg.id, channelId: channel.id });
  } catch (e) {
    console.error('[PROMO SEND ERROR]', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// API - Trials List
app.get('/api/trials', (req, res) => {
  try {
    const trials = db.prepare('SELECT * FROM Trials ORDER BY claimedAt DESC').all();
    res.json({ success: true, data: trials });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// API - Send DM to Trial User
app.post('/api/trials/dm', async (req, res) => {
  const { userId, message } = req.body;
  if (!userId || !message) return res.status(400).json({ success: false, error: 'User ID and message required' });
  try {
    const user = await client.users.fetch(userId).catch(() => null);
    if (!user) return res.status(404).json({ success: false, error: 'User not found' });
    await user.send({ content: message });
    res.json({ success: true, message: 'DM sent successfully' });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// API - Flash Sales
app.get('/api/flash-sales', (req, res) => {
  try {
    const sale = db.prepare('SELECT * FROM FlashSales WHERE expiresAt > ? ORDER BY id DESC LIMIT 1').get(Date.now());
    res.json({ success: true, data: sale || null });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

app.post('/api/flash-sales', async (req, res) => {
  const { productId, discountPercentage, durationMs } = req.body;
  if (!productId || !discountPercentage || !durationMs) return res.status(400).json({ success: false, error: 'Missing parameters' });
  
  try {
    const expiresAt = Date.now() + parseInt(durationMs);
    const result = db.prepare('INSERT INTO FlashSales (productId, discountPercentage, expiresAt, createdAt) VALUES (?, ?, ?, ?)').run(productId, discountPercentage, expiresAt, Date.now());
    
    // Broadcast logic
    const config = getConfig();
    const product = config.products.find(p => p.id === productId);
    const { EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle } = require('discord.js');
    const { COLORS } = require('./utils/embeds');

    const cleanName = product ? product.name.replace(/<a?:[^:]+:\d+>/g, '').trim() : productId;
    
    const embed = new EmbedBuilder()
      .setColor('#FF0000')
      .setAuthor({ name: '⚡ FLASH SALE ALERT ⚡', iconURL: 'https://cdn-icons-png.flaticon.com/512/3671/3671852.png' })
      .setTitle(`🔥  DISCOUNT ${discountPercentage}% AKTIF!  🔥`)
      .setDescription(
        `💠  **Produk:** ${cleanName}\n` +
        `📉  **Potongan:** \`${discountPercentage}%\`\n` +
        `⏰  **Berakhir pada:** <t:${Math.floor(expiresAt / 1000)}:F> (<t:${Math.floor(expiresAt / 1000)}:R>)\n\n` +
        `> *Segera gunakan kesempatan terbatas ini untuk mendapatkan akses premium dengan harga miring!*`
      )
      .setImage('https://media.giphy.com/media/v1.Y2lkPTc5MGI3NjExM2o0ZzR6Z3R6Z3R6Z3R6Z3R6Z3R6Z3R6Z3R6Z3R6Z3R6Z3R6Z3JpZCZlcD12MV9pbnRlcm5hbF9naWZfYnlfaWQmY3Q9Zw/L1FDH7NnB7vM/giphy.gif') // Flashy gif
      .setFooter({ text: 'MIRROR INDONESIA — Limited Time Offer' });

    const row = new ActionRowBuilder().addComponents(
      new ButtonBuilder().setLabel('🛒 Buy Now').setStyle(ButtonStyle.Link).setURL(`https://discord.com/channels/${config.GUILD_ID}/${config.storeChannelId}`)
    );

    // Discord Broadcast
    const notifChan = client.channels.cache.get(config.notificationChannelId || config.storeChannelId);
    if (notifChan) {
      await notifChan.send({ content: '@everyone ⚡ **FLASH SALE DIMULAI!**', embeds: [embed], components: [row] }).catch(() => null);
    }

    // Telegram Broadcast
    try {
      const { sendTelegramMessage } = require('./utils/telegram');
      const tgText = 
        `⚡ <b>FLASH SALE ALERT</b> ⚡\n\n` +
        `🔥 <b>DISCOUNT ${discountPercentage}% AKTIF!</b>\n\n` +
        `💠 Produk: ${cleanName}\n` +
        `📉 Potongan: ${discountPercentage}%\n` +
        `⏰ Berakhir: ${new Date(expiresAt).toLocaleString('id-ID')}\n\n` +
        `Segera amankan slot Anda!`;
      await sendTelegramMessage(tgText);
    } catch(e) {}

    res.json({ success: true, saleId: result.lastInsertRowid });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

app.delete('/api/flash-sales', (req, res) => {
  try {
    db.prepare('UPDATE FlashSales SET expiresAt = ? WHERE expiresAt > ?').run(Date.now(), Date.now());
    res.json({ success: true });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// API - Revenue Analytics (Last 7 Days)
app.get('/api/analytics/revenue', (req, res) => {
  try {
    const data = [];
    const now = new Date();
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(now.getDate() - i);
      const dateStr = d.toISOString().split('T')[0];
      
      const row = db.prepare(`
        SELECT SUM(amount) as total 
        FROM Orders 
        WHERE status = 'approved' 
        AND date(createdAt) = date(?)
      `).get(dateStr);
      
      data.push({
        date: d.toLocaleDateString('id-ID', { weekday: 'short', day: 'numeric', month: 'short' }),
        total: row.total || 0
      });
    }
    res.json({ success: true, data });
  } catch (e) { res.status(500).json({ success: false, error: e.message }); }
});

// API - Export Orders to Excel
app.get('/api/export-orders', async (req, res) => {
  try {
    const ExcelJS = require('exceljs');
    const workbook = new ExcelJS.Workbook();
    const sheet = workbook.addWorksheet('Mirror Indonesia Orders');

    sheet.columns = [
      { header: 'Order ID', key: 'orderId', width: 15 },
      { header: 'User ID', key: 'userId', width: 20 },
      { header: 'Product', key: 'productName', width: 30 },
      { header: 'Amount', key: 'amount', width: 15 },
      { header: 'Status', key: 'status', width: 15 },
      { header: 'Date', key: 'createdAt', width: 25 },
      { header: 'Affiliate', key: 'affiliateCodeUsed', width: 15 }
    ];

    const orders = db.prepare('SELECT * FROM Orders ORDER BY createdAt DESC').all();
    orders.forEach(o => {
      sheet.addRow({
        ...o,
        amount: `Rp ${o.amount.toLocaleString('id-ID')}`,
        createdAt: new Date(o.createdAt).toLocaleString('id-ID')
      });
    });

    // Formatting
    sheet.getRow(1).font = { bold: true };
    sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD1D1D1' } };

    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', 'attachment; filename=mirror indonesia_orders_report.xlsx');

    await workbook.xlsx.write(res);
    res.end();
    logInfo(`Orders exported to Excel by dashboard admin.`);
  } catch (e) { res.status(500).send(e.message); }
});

// API - Get Public Tunnel URL
app.get('/api/tunnel', (req, res) => {
  res.json({ success: true, url: getTunnelUrl() });
});

// API - Reset All Trials
app.post('/api/trials/reset', (req, res) => {
  try {
    db.prepare('DELETE FROM Trials').run();
    res.json({ success: true, message: 'Semua trial telah di-reset. Semua user kini bisa mencoba trial kembali!' });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// --- SUPPORT CHAT APIs ---
app.get('/api/support/stream', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  
  // Padding for some proxies/browsers to start streaming immediately
  res.write(':' + ' '.repeat(2048) + '\n\n');
  
  supportClients.add(res);
  req.on('close', () => supportClients.delete(res));
});

// API - Admin/Support Upload
app.post('/api/chats/upload', async (req, res) => {
  const { image, fileName } = req.body;
  if (!image) return res.status(400).json({ success: false, error: 'No image data' });

  try {
    const base64Data = image.replace(/^data:image\/\w+;base64,/, "");
    const extension = fileName ? fileName.split('.').pop() : 'png';
    const newFileName = `admin_ss_${Date.now()}.${extension}`;
    const filePath = path.join(__dirname, 'public', 'uploads', newFileName);
    
    if (!fs.existsSync(path.join(__dirname, 'public', 'uploads'))) {
        fs.mkdirSync(path.join(__dirname, 'public', 'uploads'), { recursive: true });
    }

    fs.writeFileSync(filePath, base64Data, 'base64');
    const imageUrl = `/uploads/${newFileName}`; // Return relative path
    res.json({ success: true, url: imageUrl });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// Admin Support Chat Endpoints
app.get('/api/chats', adminOnly, (req, res) => {
  try {
    const chatUsers = db.prepare(`
      SELECT 
        userId,
        username,
        MAX(timestamp) as lastMessage,
        SUM(CASE WHEN role = 'user' AND isRead = 0 THEN 1 ELSE 0 END) as unreadCount
      FROM ChatMessages
      GROUP BY userId
      ORDER BY lastMessage DESC
    `).all();

    const enriched = chatUsers.map(user => {
      const dbUser = db.prepare('SELECT avatar FROM AcademyUsers WHERE userId = ?').get(user.userId);
      return {
        ...user,
        avatar: dbUser ? dbUser.avatar : null
      };
    });

    res.json({ success: true, data: enriched });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/chats/:userId', adminOnly, (req, res) => {
  const { userId } = req.params;
  try {
    db.prepare("UPDATE ChatMessages SET isRead = 1 WHERE userId = ? AND role = 'user'").run(userId);
    const msgs = db.prepare('SELECT role, message, timestamp FROM ChatMessages WHERE userId = ? ORDER BY timestamp ASC').all(userId);
    res.json({ success: true, data: msgs });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/chats/:userId', adminOnly, async (req, res) => {
  const { userId } = req.params;
  const { message, sender } = req.body;
  const timestamp = Date.now();
  try {
    const userDb = db.prepare('SELECT username FROM ChatMessages WHERE userId = ? LIMIT 1').get(userId);
    const username = userDb ? userDb.username : 'User';

    db.prepare('INSERT INTO ChatMessages (userId, username, role, message, timestamp, isRead) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, username, sender || 'admin', message, timestamp, 1);

    broadcastSupport({ userId, username, message, sender: sender || 'admin', timestamp });

    if (sender === 'admin') {
      try {
        const discordUser = await client.users.fetch(userId).catch(() => null);
        if (discordUser) {
          await discordUser.send(`**[ADMIN]**: ${message}`);
        }
      } catch (err) { console.error('Failed to sync message to Discord DM:', err.message); }
    }

    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

app.get('/api/support/history', (req, res) => {
  const { userId } = req.query;
  if (!userId) return res.status(400).json({ success: false });
  try {
    const msgs = db.prepare('SELECT message, role as sender, timestamp FROM ChatMessages WHERE userId = ? ORDER BY timestamp ASC').all(userId);
    res.json({ success: true, data: msgs });
  } catch (e) { res.status(500).json({ success: false }); }
});

app.post('/api/support/upload-proof', async (req, res) => {
  const { userId, username, image, fileName } = req.body;
  if (!userId || !image) return res.status(400).json({ success: false, error: 'Data tidak lengkap' });

  try {
    const base64Data = image.replace(/^data:image\/\w+;base64,/, "");
    const extension = fileName ? fileName.split('.').pop() : 'png';
    const newFileName = `proof_web_${userId}_${Date.now()}.${extension}`;
    const filePath = path.join(__dirname, 'public', 'uploads', newFileName);
    
    if (!fs.existsSync(path.join(__dirname, 'public', 'uploads'))) {
        fs.mkdirSync(path.join(__dirname, 'public', 'uploads'), { recursive: true });
    }

    fs.writeFileSync(filePath, base64Data, 'base64');
    const imageUrl = `${req.protocol}://${req.get('host')}/uploads/${newFileName}`;

    // Find last pending order for this user
    const order = db.prepare('SELECT * FROM orders WHERE userId = ? AND status = ? ORDER BY createdAt DESC LIMIT 1').get(userId, 'pending');

    if (order) {
      // Update order with proof URL and change status to waiting_approval
      db.prepare('UPDATE orders SET proofUrl = ?, status = ? WHERE orderId = ?')
        .run(imageUrl, 'waiting_approval', order.orderId);
    }

    // Save to Chat History
    db.prepare('INSERT INTO ChatMessages (userId, username, role, message, timestamp) VALUES (?, ?, ?, ?, ?)')
      .run(userId, username, 'user', `[IMAGE] ${imageUrl}`, Date.now());

    // Broadcast to Admin SSE
    broadcastSupport({ userId, username, message: `[IMAGE] ${imageUrl}`, sender: 'user', timestamp: Date.now() });

    // Notify Admin Channel on Discord
    try {
        const adminChannel = await client.channels.fetch(config.adminChannelId || process.env.ADMIN_CHANNEL_ID).catch(() => null);
        if (adminChannel) {
            const embed = new EmbedBuilder()
                .setTitle('📥 BUKTI PEMBAYARAN BARU (WEB)')
                .setDescription(`User **${username}** (\`${userId}\`) baru saja mengirimkan bukti pembayaran melalui Web Support.`)
                .addFields(
                    { name: 'Pesanan Terdeteksi', value: order ? `ID: \`${order.orderId}\` (${order.productName})` : '⚠️ Tidak ditemukan pesanan PENDING untuk user ini.' },
                    { name: 'Aksi Selanjutnya', value: 'Periksa menu **Orders** di Dashboard untuk memproses pesanan ini.' }
                )
                .setImage(imageUrl)
                .setColor('#3b82f6')
                .setTimestamp();
            
            await adminChannel.send({ embeds: [embed] });
        }
    } catch(err) { console.error('Discord Notify Error:', err); }

    res.json({ success: true, url: imageUrl });
  } catch (e) {
    console.error('Proof upload error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

app.post('/api/support/send', async (req, res) => {
  const { userId, username, message, sender } = req.body;
  const timestamp = Date.now();
  try {
    db.prepare('INSERT INTO ChatMessages (userId, username, role, message, timestamp) VALUES (?, ?, ?, ?, ?)')
      .run(userId, username, sender, message, timestamp);
    
    broadcastSupport({ userId, username, message, sender, timestamp });
    
    // SYNC: If admin sends message, also send to Discord DM
    if (sender === 'admin') {
      try {
        const discordUser = await client.users.fetch(userId).catch(() => null);
        if (discordUser) {
          await discordUser.send(`**[ADMIN]**: ${message}`);
        }
      } catch (err) { console.error('Failed to sync message to Discord DM:', err.message); }
    }

    // If sender is user and admin is offline, send auto-reply
    if (sender === 'user') {
      const rec = db.prepare("SELECT value FROM Settings WHERE key = 'admin_status'").get();
      if (rec && rec.value === 'offline') {
        const reply = "Halo! Admin saat ini sedang beristirahat. Pesan Anda telah kami terima dan akan dibalas secepatnya (sekitar 10-60 menit). Mohon ditunggu ya!";
        setTimeout(async () => {
          const autoTimestamp = Date.now();
          db.prepare('INSERT INTO ChatMessages (userId, username, role, message, timestamp) VALUES (?, ?, ?, ?, ?)')
            .run(userId, 'System', 'admin', reply, autoTimestamp);
          broadcastSupport({ userId, username: 'System', message: reply, sender: 'admin', timestamp: autoTimestamp });
          
          // Also send auto-reply to Discord DM
          try {
            const discordUser = await client.users.fetch(userId).catch(() => null);
            if (discordUser) await discordUser.send(`**[SYSTEM]**: ${reply}`);
          } catch(e) {}
        }, 1500);
      }
    }
    
    res.json({ success: true });
  } catch (e) { 
    console.error('Error in support send:', e);
    res.status(500).json({ success: false }); 
  }
});

// API - SSE Live Notifications
// --- API AFILIASI (INVITE-BASED) ---
app.get('/api/affiliates/stats', adminOnly, async (req, res) => {
  try {
    const totalAffiliates = db.prepare("SELECT COUNT(DISTINCT inviterId) as count FROM Referrals").get().count || 0;
    const setting = db.prepare("SELECT value FROM AffiliateSettings WHERE key = 'komisiPersen'").get();
    const komisiPersen = setting ? parseInt(setting.value) : 10;
    const totalReferrals = db.prepare("SELECT COUNT(*) as count FROM Referrals").get().count || 0;
    
    // Hitung total komisi dibagikan
    const totalKomisiRow = db.prepare("SELECT SUM(balance) as t FROM Users WHERE balance > 0").get();
    const totalKomisi = totalKomisiRow && totalKomisiRow.t ? totalKomisiRow.t : 0;

    // Leaderboard with details (exclude bot itself)
    const botUserId = client.user ? client.user.id : '';
    const leaderboard = db.prepare(`
      SELECT 
        r.inviterId as userId, 
        COUNT(*) as totalInvites,
        COALESCE(u.balance, 0) as balance,
        a.code as affiliateCode,
        COALESCE(a.totalEarned, 0) as totalEarned
      FROM Referrals r
      LEFT JOIN Users u ON u.userId = r.inviterId
      LEFT JOIN Affiliates a ON a.userId = r.inviterId
      WHERE r.inviterId != ?
      GROUP BY r.inviterId 
      ORDER BY totalInvites DESC 
      LIMIT 22
    `).all(botUserId);

    // Resolve Discord usernames
    const guild = client.guilds.cache.first();
    for (const entry of leaderboard) {
      try {
        const member = guild ? await guild.members.fetch(entry.userId).catch(() => null) : null;
        entry.username = member ? member.user.username : `User#${entry.userId.slice(-4)}`;
        entry.displayName = member ? (member.displayName || member.user.username) : entry.username;
        entry.avatar = member ? member.user.displayAvatarURL({ size: 64, format: 'png' }) : null;
        entry.isBot = member ? member.user.bot : false;
      } catch { entry.username = `User#${entry.userId.slice(-4)}`; entry.displayName = entry.username; entry.avatar = null; entry.isBot = false; }
    }

    // All affiliates list (with code)
    const allAffiliates = db.prepare(`
      SELECT 
        COALESCE(a.code, '-') as code, 
        u.userId, 
        COALESCE(a.totalEarned, 0) as totalEarned, 
        COALESCE(a.monthlyEarned, 0) as monthlyEarned, 
        COALESCE(u.balance, 0) as balance,
        (SELECT COUNT(*) FROM Referrals WHERE inviterId = u.userId) as totalInvites
      FROM Users u
      LEFT JOIN Affiliates a ON u.userId = a.userId
      WHERE u.userId IN (
        SELECT userId FROM Affiliates 
        UNION 
        SELECT userId FROM UserInvites 
        UNION 
        SELECT inviterId FROM Referrals
      )
      ORDER BY totalInvites DESC
    `).all();

    for (const aff of allAffiliates) {
      try {
        const member = guild ? await guild.members.fetch(aff.userId).catch(() => null) : null;
        aff.username = member ? member.user.username : `User#${aff.userId.slice(-4)}`;
        aff.displayName = member ? (member.displayName || member.user.username) : aff.username;
        aff.avatar = member ? member.user.displayAvatarURL({ size: 64, format: 'png' }) : null;
      } catch { aff.username = `User#${aff.userId.slice(-4)}`; aff.displayName = aff.username; aff.avatar = null; }
    }

    // Recent referrals (last 20)
    const recentReferrals = db.prepare(`
      SELECT newMemberId, inviterId, joinedAt FROM Referrals ORDER BY joinedAt DESC LIMIT 20
    `).all();
    for (const ref of recentReferrals) {
      try {
        const newMember = guild ? await guild.members.fetch(ref.newMemberId).catch(() => null) : null;
        ref.newMemberName = newMember ? newMember.user.username : `User#${ref.newMemberId.slice(-4)}`;
        ref.newMemberAvatar = newMember ? newMember.user.displayAvatarURL({ size: 32, format: 'png' }) : null;
        const inviter = guild ? await guild.members.fetch(ref.inviterId).catch(() => null) : null;
        ref.inviterName = inviter ? inviter.user.username : `User#${ref.inviterId.slice(-4)}`;
      } catch { ref.newMemberName = `User#${ref.newMemberId.slice(-4)}`; ref.inviterName = `User#${ref.inviterId.slice(-4)}`; }
    }

    res.json({ totalAffiliates, totalKomisi, komisiPersen, totalReferrals, leaderboard, allAffiliates, recentReferrals });
  } catch (e) {
    console.error('[AFFILIATE STATS ERROR]', e);
    res.status(500).json({ error: e.message });
  }
});

app.get('/api/affiliates/logs', adminOnly, (req, res) => {
  try {
    const logs = db.prepare("SELECT * FROM AffiliateLogs ORDER BY createdAt DESC LIMIT 50").all();
    res.json(logs);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/affiliates/settings', adminOnly, (req, res) => {
  try {
    const { komisiPersen } = req.body;
    if (komisiPersen !== undefined) {
      db.prepare("INSERT OR REPLACE INTO AffiliateSettings (key, value) VALUES ('komisiPersen', ?)").run(komisiPersen.toString());
    }
    res.json({ success: true });
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

// --- WITHDRAWALS MANAGEMENT ---
app.get('/api/withdrawals', adminOnly, async (req, res) => {
  try {
    const withdrawals = db.prepare("SELECT * FROM Withdrawals ORDER BY createdAt DESC").all();
    const guild = client.guilds.cache.first();
    
    for (const wd of withdrawals) {
      try {
        const member = guild ? await guild.members.fetch(wd.userId).catch(() => null) : null;
        wd.username = member ? member.user.username : `User#${wd.userId.slice(-4)}`;
        wd.avatar = member ? member.user.displayAvatarURL({ size: 64, format: 'png' }) : null;
      } catch {
        wd.username = `User#${wd.userId.slice(-4)}`;
        wd.avatar = null;
      }
    }
    res.json(withdrawals);
  } catch (e) {
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/withdrawals/:id/approve', adminOnly, wdUpload.single('proof'), async (req, res) => {
  try {
    const withdrawalId = req.params.id;
    const withdrawal = db.prepare("SELECT * FROM Withdrawals WHERE withdrawalId = ?").get(withdrawalId);
    
    if (!withdrawal) return res.status(404).json({ error: 'Withdrawal not found' });
    if (withdrawal.status !== 'pending') return res.status(400).json({ error: 'Withdrawal is already processed' });
    if (!req.file) return res.status(400).json({ error: 'Proof image is required' });

    // The file is saved in public/uploads/...
    // We store the relative path or URL
    const proofUrl = `/uploads/${req.file.filename}`;
    
    // Update status in DB
    db.prepare("UPDATE Withdrawals SET status = 'approved', proofUrl = ? WHERE withdrawalId = ?").run(proofUrl, withdrawalId);

    // Send DM to the user via Discord
    try {
      const user = await client.users.fetch(withdrawal.userId);
      const attachment = new AttachmentBuilder(req.file.path);
      const embed = new EmbedBuilder()
        .setColor('#10b981') // Green success
        .setTitle('✅ Penarikan Komisi Berhasil')
        .setDescription(`Permintaan penarikan komisi Anda sebesar **Rp ${withdrawal.amount.toLocaleString('id-ID')}** telah berhasil ditransfer ke rekening/e-wallet Anda.`)
        .addFields({ name: 'Tujuan Bank', value: `\`\`\`${withdrawal.bankDetails}\`\`\`` })
        .setImage(`attachment://${req.file.filename}`)
        .setFooter({ text: 'Mirror Indonesia Partner Network' })
        .setTimestamp();

      await user.send({ embeds: [embed], files: [attachment] });
    } catch (err) {
      console.error(`Failed to send DM to user ${withdrawal.userId}:`, err);
      // We don't fail the API request if DM fails, maybe user has DMs disabled
    }

    res.json({ success: true, proofUrl });
  } catch (e) {
    console.error('Approve WD Error:', e);
    res.status(500).json({ error: e.message });
  }
});

app.post('/api/withdrawals/:id/reject', adminOnly, async (req, res) => {
  try {
    const withdrawalId = req.params.id;
    const withdrawal = db.prepare("SELECT * FROM Withdrawals WHERE withdrawalId = ?").get(withdrawalId);
    
    if (!withdrawal) return res.status(404).json({ error: 'Withdrawal not found' });
    if (withdrawal.status !== 'pending') return res.status(400).json({ error: 'Withdrawal is already processed' });
    
    // Begin transaction
    const tx = db.transaction(() => {
      // 1. Update status to rejected
      db.prepare("UPDATE Withdrawals SET status = 'rejected' WHERE withdrawalId = ?").run(withdrawalId);
      // 2. Refund balance
      db.prepare("UPDATE AffiliateStats SET balance = balance + ? WHERE userId = ?").run(withdrawal.amount, withdrawal.userId);
    });
    tx();
    
    // Notify via DM
    try {
      const user = await client.users.fetch(withdrawal.userId);
      const embed = new EmbedBuilder()
        .setColor('#ef4444') // Red
        .setTitle('❌ Penarikan Komisi Ditolak')
        .setDescription(`Permintaan penarikan komisi Anda sebesar **Rp ${withdrawal.amount.toLocaleString('id-ID')}** tidak dapat diproses (Ditolak Admin). Saldo telah dikembalikan ke akun Anda.`)
        .addFields({ name: 'ID Penarikan', value: `\`${withdrawal.withdrawalId}\`` })
        .setFooter({ text: 'Mirror Indonesia Partner Network' })
        .setTimestamp();

      await user.send({ embeds: [embed] });
    } catch (err) {
      console.error(`Failed to send DM to user ${withdrawal.userId}:`, err);
    }
    
    res.json({ success: true });
  } catch (e) {
    console.error('Reject WD Error:', e);
    res.status(500).json({ error: e.message });
  }
});

// --- DATA MANAGER (DOWNLOAD & RESTORE) ---
app.get('/api/datamanager/orders', adminOnly, (req, res) => {
  try { res.json(db.prepare("SELECT * FROM Orders").all()); } catch(e) { res.status(500).json({error:e.message}); }
});
app.post('/api/datamanager/orders/restore', adminOnly, (req, res) => {
  try {
    const data = req.body.data; if (!Array.isArray(data)) throw new Error('Data must be array');
    const insert = db.prepare("INSERT OR REPLACE INTO Orders (orderId, userId, guildId, productId, amount, status, proofUrl, affiliateCodeUsed, createdAt) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)");
    const tx = db.transaction((rows) => { for (let r of rows) insert.run(r.orderId, r.userId, r.guildId, r.productId, r.amount, r.status, r.proofUrl, r.affiliateCodeUsed, r.createdAt); });
    tx(data); res.json({success:true, count:data.length});
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.get('/api/datamanager/subscriptions', adminOnly, (req, res) => {
  try { res.json(db.prepare("SELECT * FROM Subscriptions").all()); } catch(e) { res.status(500).json({error:e.message}); }
});
app.post('/api/datamanager/subscriptions/restore', adminOnly, (req, res) => {
  try {
    const data = req.body.data; if (!Array.isArray(data)) throw new Error('Data must be array');
    const insert = db.prepare("INSERT OR REPLACE INTO Subscriptions (id, userId, roleId, productName, expiresAt, guildId, isReminded) VALUES (?, ?, ?, ?, ?, ?, ?)");
    const tx = db.transaction((rows) => { for (let r of rows) insert.run(r.id, r.userId, r.roleId, r.productName, r.expiresAt, r.guildId, r.isReminded); });
    tx(data); res.json({success:true, count:data.length});
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.get('/api/datamanager/trials', adminOnly, (req, res) => {
  try { res.json(db.prepare("SELECT * FROM Trials").all()); } catch(e) { res.status(500).json({error:e.message}); }
});
app.post('/api/datamanager/trials/restore', adminOnly, (req, res) => {
  try {
    const data = req.body.data; if (!Array.isArray(data)) throw new Error('Data must be array');
    const insert = db.prepare("INSERT OR REPLACE INTO Trials (userId, claimedAt, expiresAt, isReminded) VALUES (?, ?, ?, ?)");
    const tx = db.transaction((rows) => { for (let r of rows) insert.run(r.userId, r.claimedAt, r.expiresAt, r.isReminded); });
    tx(data); res.json({success:true, count:data.length});
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.get('/api/datamanager/users', adminOnly, (req, res) => {
  try { res.json(db.prepare("SELECT * FROM Users").all()); } catch(e) { res.status(500).json({error:e.message}); }
});
app.post('/api/datamanager/users/restore', adminOnly, (req, res) => {
  try {
    const data = req.body.data; if (!Array.isArray(data)) throw new Error('Data must be array');
    const insert = db.prepare("INSERT OR REPLACE INTO Users (userId, balance, createdAt) VALUES (?, ?, ?)");
    const tx = db.transaction((rows) => { for (let r of rows) insert.run(r.userId, r.balance, r.createdAt); });
    tx(data); res.json({success:true, count:data.length});
  } catch(e) { res.status(500).json({error:e.message}); }
});

app.get('/api/datamanager/config', adminOnly, (req, res) => {
  try { res.sendFile(path.join(__dirname, 'config.json')); } catch(e) { res.status(500).json({error:e.message}); }
});
app.post('/api/datamanager/config/restore', adminOnly, (req, res) => {
  try {
    const data = req.body.data; if (typeof data !== 'object') throw new Error('Invalid config');
    fs.writeFileSync(path.join(__dirname, 'config.json'), JSON.stringify(data, null, 2));
    res.json({success:true, count:1});
  } catch(e) { res.status(500).json({error:e.message}); }
});


app.get('/api/sse', (req, res) => {
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  res.write(`event: connected\ndata: {"msg":"SSE connected"}\n\n`);
  // Store raw res (consistent with broadcastSSE)
  sseClients.add(res);
  req.on('close', () => sseClients.delete(res));
});



// NOTE: Full /api/config GET route is already defined above (line ~833). This duplicate is removed to prevent override.



// --- END ACADEMY ROUTES ---

const PORT = process.env.PORT || 3000;
app.listen(PORT, '127.0.0.1', async () => {
  console.log(`[WEB] 🔥 MIRROR INDONESIA V2.5 DASHBOARD 🔥 is running on http://127.0.0.1:${PORT}`);
  // 🚀 Start Public Tunnel
  await startTunnel(PORT);
});

client.login(process.env.TOKEN);

module.exports = { client, sseClients, getTunnelUrl, broadcastSupport };
