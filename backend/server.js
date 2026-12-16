
/* =====================================================
   BREBREHOST — BACKEND
   Comptes + SQLite + Sessions sécurisées
   Java Forge + Bedrock + Modrinth
===================================================== */

const http = require("http");
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const { spawn, execFile } = require("child_process");
const bcrypt = require("bcryptjs");
const Database = require("better-sqlite3");

/* =====================================================
   1. CONFIGURATION
===================================================== */

const CONFIG = {
    PORT: Number(process.env.PORT) || 3001,
    HOST: process.env.HOST || "127.0.0.1",
    ROOT: path.resolve(__dirname, ".."),

    JAVA: process.env.JAVA_PATH ||
        "C:\\Program Files\\Eclipse Adoptium\\jdk-17.0.21.10002-hotspot\\bin\\java.exe",

    MINECRAFT_VERSION: "1.20.1",
    FORGE_VERSION: "47.4.28",
    INSTALLER_NAME: "forge-1.20.1-47.4.28-installer.jar",

    MODRINTH_API: "https://api.modrinth.com/v2",
    MODRINTH_USER_AGENT: "BrebreHost/1.0 (local Minecraft server manager)",

    MAX_LOG_LINES: 500,
    MAX_DOWNLOAD_SIZE: 300 * 1024 * 1024,
    SESSION_DAYS: 7
};

const SERVERS_DIR = path.join(CONFIG.ROOT, "servers");
const DATA_DIR = path.join(__dirname, "data");
const DATABASE_FILE = path.join(DATA_DIR, "brebrehost.sqlite");

const INSTALLER_SOURCE = path.join(
    SERVERS_DIR,
    "Serveur-01",
    CONFIG.INSTALLER_NAME
);

const INSTALLER_BACKUP = path.join(
    __dirname,
    CONFIG.INSTALLER_NAME
);

const processes = new Map();
const logs = new Map();
const onlinePlayers = new Map();
const installations = new Set();
const deletions = new Set();
const serverStartTimes = new Map();
const cpuSamples = new Map();

/* =====================================================
   2. BASE DE DONNÉES
===================================================== */

fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new Database(DATABASE_FILE);

db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

db.exec(`
    CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT NOT NULL COLLATE NOCASE UNIQUE,
        password_hash TEXT NOT NULL,
        created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        expires_at INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(user_id) REFERENCES users(id) ON DELETE CASCADE
    );

    CREATE INDEX IF NOT EXISTS idx_sessions_token
    ON sessions(token_hash);

    CREATE INDEX IF NOT EXISTS idx_sessions_expiry
    ON sessions(expires_at);
`);

const findUserByUsername = db.prepare(`
    SELECT * FROM users WHERE username = ?
`);

const findUserById = db.prepare(`
    SELECT id, username, created_at FROM users WHERE id = ?
`);

const insertUser = db.prepare(`
    INSERT INTO users (username, password_hash, created_at)
    VALUES (?, ?, ?)
`);

const insertSession = db.prepare(`
    INSERT INTO sessions (user_id, token_hash, expires_at, created_at)
    VALUES (?, ?, ?, ?)
`);

const findSession = db.prepare(`
    SELECT
        sessions.id AS session_id,
        sessions.user_id,
        sessions.expires_at,
        users.username
    FROM sessions
    JOIN users ON users.id = sessions.user_id
    WHERE sessions.token_hash = ?
`);

const deleteSession = db.prepare(`
    DELETE FROM sessions WHERE token_hash = ?
`);

const deleteExpiredSessions = db.prepare(`
    DELETE FROM sessions WHERE expires_at <= ?
`);

const countUsers = db.prepare(`
    SELECT COUNT(*) AS total FROM users
`);

/* =====================================================
   3. OUTILS HTTP ET SÉCURITÉ
===================================================== */

function send(res, status, data, extraHeaders = {}) {
    if (res.writableEnded) return;

    res.writeHead(status, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        ...extraHeaders
    });

    res.end(JSON.stringify(data));
}

function parseCookies(header = "") {
    const cookies = {};

    for (const part of header.split(";")) {
        const separator = part.indexOf("=");

        if (separator === -1) continue;

        const key = part.slice(0, separator).trim();
        const value = part.slice(separator + 1).trim();

        try {
            cookies[key] = decodeURIComponent(value);
        } catch {
            cookies[key] = "";
        }
    }

    return cookies;
}

function hashToken(token) {
    return crypto
        .createHash("sha256")
        .update(token)
        .digest("hex");
}

function createSession(userId) {
    const token = crypto.randomBytes(32).toString("hex");
    const tokenHash = hashToken(token);
    const expiresAt = Date.now() +
        CONFIG.SESSION_DAYS * 24 * 60 * 60 * 1000;

    insertSession.run(
        userId,
        tokenHash,
        expiresAt,
        new Date().toISOString()
    );

    return { token, expiresAt };
}

function sessionCookie(token, maxAge) {
    const secure = process.env.NODE_ENV === "production";

    return [
        `brebrehost_session=${encodeURIComponent(token)}`,
        "HttpOnly",
        "SameSite=Lax",
        "Path=/",
        `Max-Age=${maxAge}`,
        secure ? "Secure" : ""
    ].filter(Boolean).join("; ");
}

function clearSessionCookie() {
    const secure = process.env.NODE_ENV === "production";

    return [
        "brebrehost_session=",
        "HttpOnly",
        "SameSite=Lax",
        "Path=/",
        "Max-Age=0",
        secure ? "Secure" : ""
    ].filter(Boolean).join("; ");
}

function getAuthenticatedUser(req) {
    const cookies = parseCookies(req.headers.cookie || "");
    const token = cookies.brebrehost_session;

    if (!token || !/^[a-f0-9]{64}$/.test(token)) {
        return null;
    }

    const tokenHash = hashToken(token);
    const session = findSession.get(tokenHash);

    if (!session) return null;

    if (session.expires_at <= Date.now()) {
        deleteSession.run(tokenHash);
        return null;
    }

    return {
        id: session.user_id,
        username: session.username,
        tokenHash
    };
}

async function readJson(req) {
    let body = "";

    for await (const chunk of req) {
        body += chunk;

        if (body.length > 10000) {
            throw new Error("Requête trop volumineuse.");
        }
    }

    if (!body) return {};

    try {
        return JSON.parse(body);
    } catch {
        throw new Error("Données JSON invalides.");
    }
}

function getAddresses() {
    const addresses = ["localhost"];

    for (const list of Object.values(os.networkInterfaces())) {
        for (const item of list || []) {
            if (item.family === "IPv4" && !item.internal) {
                addresses.push(item.address);
            }
        }
    }

    return [...new Set(addresses)];
}

function getServerFolder(id) {
    if (!/^[a-zA-Z0-9_-]+$/.test(id)) return null;

    const folder = path.resolve(SERVERS_DIR, id);

    if (!folder.startsWith(path.resolve(SERVERS_DIR) + path.sep)) {
        return null;
    }

    return folder;
}

async function readMetadata(folder) {
    try {
        return JSON.parse(
            await fs.promises.readFile(
                path.join(folder, "brebrehost.json"),
                "utf8"
            )
        );
    } catch {
        return {};
    }
}

async function writeMetadata(folder, metadata) {
    await fs.promises.writeFile(
        path.join(folder, "brebrehost.json"),
        JSON.stringify(metadata, null, 2),
        "utf8"
    );
}

async function isEulaAccepted(folder, edition) {
    if (edition === "bedrock") {
        const metadata = await readMetadata(folder);
        return metadata.eulaAccepted === true;
    }

    try {
        const content = await fs.promises.readFile(
            path.join(folder, "eula.txt"),
            "utf8"
        );

        return /^\s*eula\s*=\s*true\s*$/im.test(content);
    } catch {
        return false;
    }
}

function addLog(id, message) {
    if (!logs.has(id)) logs.set(id, []);
    if (!onlinePlayers.has(id)) onlinePlayers.set(id, new Set());

    const lines = String(message).split(/\r?\n/).filter(Boolean);
    const serverLogs = logs.get(id);
    const players = onlinePlayers.get(id);

    for (const line of lines) {
        serverLogs.push(line);

        const joined = line.match(
            /:\s*([A-Za-z0-9_]{1,16}) joined the game\s*$/i
        );

        const left = line.match(
            /:\s*([A-Za-z0-9_]{1,16}) left the game\s*$/i
        );

        if (joined) players.add(joined[1]);
        if (left) players.delete(left[1]);

        const listMatch = line.match(
            /There are \d+ of a max of \d+ players online:\s*(.*)$/i
        );

        if (listMatch) {
            players.clear();

            listMatch[1].split(",").forEach(name => {
                const player = name.trim();

                if (/^[A-Za-z0-9_]{1,16}$/.test(player)) {
                    players.add(player);
                }
            });
        }
    }

    if (serverLogs.length > CONFIG.MAX_LOG_LINES) {
        logs.set(id, serverLogs.slice(-CONFIG.MAX_LOG_LINES));
    }
}

function waitForProcessClose(child, timeoutMs = 20000) {
    return new Promise(resolve => {
        if (child.exitCode !== null) return resolve(true);

        let finished = false;

        const done = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            resolve(true);
        };

        const timer = setTimeout(() => {
            if (finished) return;
            finished = true;
            resolve(false);
        }, timeoutMs);

        child.once("close", done);
        child.once("exit", done);
    });
}

/* =====================================================
   4. MIGRATION DES ANCIENS SERVEURS
===================================================== */

// Les serveurs déjà présents sont attribués au premier compte créé.
// Cela permet de conserver les serveurs de ton installation actuelle.
async function claimLegacyServers(userId) {
    await fs.promises.mkdir(SERVERS_DIR, { recursive: true });

    const entries = await fs.promises.readdir(
        SERVERS_DIR,
        { withFileTypes: true }
    );

    for (const entry of entries) {
        if (!entry.isDirectory()) continue;

        const folder = getServerFolder(entry.name);
        if (!folder) continue;

        const metadata = await readMetadata(folder);

        if (!metadata.ownerId) {
            metadata.ownerId = userId;
            await writeMetadata(folder, metadata);
        }
    }
}

/* =====================================================
   5. AUTHENTIFICATION
===================================================== */

async function handleAuthRoutes(req, res, url) {
    if (url.pathname === "/api/auth/me" && req.method === "GET") {
        const user = getAuthenticatedUser(req);

        if (!user) {
            return send(res, 200, {
                authenticated: false,
                user: null
            });
        }

        return send(res, 200, {
            authenticated: true,
            user: {
                id: user.id,
                username: user.username
            }
        });
    }

    if (url.pathname === "/api/auth/register" && req.method === "POST") {
        const body = await readJson(req);

        const username = String(body.username || "").trim();
        const password = String(body.password || "");

        if (!/^[a-zA-Z0-9_-]{3,20}$/.test(username)) {
            return send(res, 400, {
                error: "Le pseudo doit contenir 3 à 20 caractères : lettres, chiffres, _ ou -."
            });
        }

        if (password.length < 8 || password.length > 128) {
            return send(res, 400, {
                error: "Le mot de passe doit contenir entre 8 et 128 caractères."
            });
        }

        if (findUserByUsername.get(username)) {
            return send(res, 409, {
                error: "Ce pseudo est déjà utilisé."
            });
        }

        const isFirstUser = countUsers.get().total === 0;
        const passwordHash = await bcrypt.hash(password, 12);

        let result;

        try {
            result = insertUser.run(
                username,
                passwordHash,
                new Date().toISOString()
            );
        } catch (error) {
            if (String(error.message).includes("UNIQUE")) {
                return send(res, 409, {
                    error: "Ce pseudo est déjà utilisé."
                });
            }

            throw error;
        }

        const userId = Number(result.lastInsertRowid);

        if (isFirstUser) {
            await claimLegacyServers(userId);
        }

        const session = createSession(userId);

        return send(
            res,
            201,
            {
                success: true,
                authenticated: true,
                user: { id: userId, username }
            },
            {
                "Set-Cookie": sessionCookie(
                    session.token,
                    CONFIG.SESSION_DAYS * 24 * 60 * 60
                )
            }
        );
    }

    if (url.pathname === "/api/auth/login" && req.method === "POST") {
        const body = await readJson(req);

        const username = String(body.username || "").trim();
        const password = String(body.password || "");

        const user = findUserByUsername.get(username);

        if (!user || !(await bcrypt.compare(password, user.password_hash))) {
            return send(res, 401, {
                error: "Pseudo ou mot de passe incorrect."
            });
        }

        const session = createSession(user.id);

        return send(
            res,
            200,
            {
                success: true,
                authenticated: true,
                user: {
                    id: user.id,
                    username: user.username
                }
            },
            {
                "Set-Cookie": sessionCookie(
                    session.token,
                    CONFIG.SESSION_DAYS * 24 * 60 * 60
                )
            }
        );
    }

    if (url.pathname === "/api/auth/logout" && req.method === "POST") {
        const user = getAuthenticatedUser(req);

        if (user) {
            deleteSession.run(user.tokenHash);
        }

        return send(
            res,
            200,
            { success: true },
            { "Set-Cookie": clearSessionCookie() }
        );
    }

    return null;
}

/* =====================================================
   6. STATISTIQUES
===================================================== */

function getProcessStats(pid) {
    return new Promise(resolve => {
        if (!pid) return resolve(null);

        const script = `
            $proc = Get-Process -Id ${Number(pid)} -ErrorAction SilentlyContinue
            if ($proc) {
                [PSCustomObject]@{
                    pid = $proc.Id
                    ramMB = [math]::Round($proc.WorkingSet64 / 1MB, 1)
                    cpuSeconds = [math]::Round($proc.CPU, 2)
                } | ConvertTo-Json -Compress
            }
        `;

        execFile(
            "powershell.exe",
            ["-NoProfile", "-Command", script],
            { windowsHide: true, timeout: 8000 },
            (error, stdout) => {
                if (error || !stdout.trim()) return resolve(null);

                try {
                    resolve(JSON.parse(stdout.trim()));
                } catch {
                    resolve(null);
                }
            }
        );
    });
}

function getJavaStats() {
    return new Promise(resolve => {
        const script = `
            $java = Get-CimInstance Win32_Process |
                Where-Object {
                    $_.Name -match '^javaw?\\.exe$' -and
                    $_.CommandLine -match 'forge/1\\.20\\.1-47\\.4\\.28'
                } |
                Select-Object -First 1

            if ($java) {
                $proc = Get-Process -Id $java.ProcessId -ErrorAction SilentlyContinue

                if ($proc) {
                    [PSCustomObject]@{
                        pid = $proc.Id
                        ramMB = [math]::Round($proc.WorkingSet64 / 1MB, 1)
                        cpuSeconds = [math]::Round($proc.CPU, 2)
                    } | ConvertTo-Json -Compress
                }
            }
        `;

        execFile(
            "powershell.exe",
            ["-NoProfile", "-Command", script],
            { windowsHide: true, timeout: 8000 },
            (error, stdout) => {
                if (error || !stdout.trim()) return resolve(null);

                try {
                    resolve(JSON.parse(stdout.trim()));
                } catch {
                    resolve(null);
                }
            }
        );
    });
}

function getPlayerStats(id) {
    const serverLogs = logs.get(id) || [];

    for (let i = serverLogs.length - 1; i >= 0; i--) {
        const match = serverLogs[i].match(
            /There are (\d+)(?: of a max of |\/)(\d+) players online/i
        );

        if (match) {
            return {
                playersOnline: Number(match[1]),
                maxPlayers: Number(match[2])
            };
        }
    }

    return { playersOnline: 0, maxPlayers: 0 };
}

async function getServerStats(id, folder, edition) {
    const child = processes.get(id);

    if (!child) {
        return {
            online: false,
            ramMB: 0,
            cpuPercent: 0,
            uptimeSeconds: 0,
            playersOnline: 0,
            maxPlayers: 0
        };
    }

    const stats = edition === "bedrock"
        ? await getProcessStats(child.pid)
        : await getJavaStats(child);

    if (!stats) {
        return {
            online: true,
            ramMB: 0,
            cpuPercent: 0,
            uptimeSeconds: Math.floor(
                (Date.now() - (serverStartTimes.get(id) || Date.now())) / 1000
            ),
            playersOnline: 0,
            maxPlayers: 0
        };
    }

    const now = Date.now();
    const previous = cpuSamples.get(id);
    let cpuPercent = 0;

    if (previous && now > previous.time) {
        const elapsed = (now - previous.time) / 1000;
        const cpu = stats.cpuSeconds - previous.cpuSeconds;

        cpuPercent = Math.max(0, Math.min(100, (cpu / elapsed) * 100));
    }

    cpuSamples.set(id, {
        time: now,
        cpuSeconds: stats.cpuSeconds
    });

    const players = getPlayerStats(id);

    return {
        online: true,
        ramMB: stats.ramMB,
        cpuPercent: Math.round(cpuPercent),
        uptimeSeconds: Math.floor(
            (now - (serverStartTimes.get(id) || now)) / 1000
        ),
        playersOnline: players.playersOnline,
        maxPlayers: players.maxPlayers
    };
}

/* =====================================================
   7. INSTALLATION JAVA / FORGE
===================================================== */

async function ensureInstaller() {
    await fs.promises.mkdir(SERVERS_DIR, { recursive: true });

    if (fs.existsSync(INSTALLER_BACKUP)) {
        return INSTALLER_BACKUP;
    }

    if (!fs.existsSync(INSTALLER_SOURCE)) {
        throw new Error(
            "Installateur Forge introuvable : " + CONFIG.INSTALLER_NAME
        );
    }

    await fs.promises.copyFile(INSTALLER_SOURCE, INSTALLER_BACKUP);
    return INSTALLER_BACKUP;
}

async function installForge(folder) {
    const installer = await ensureInstaller();
    const installerCopy = path.join(folder, CONFIG.INSTALLER_NAME);

    await fs.promises.copyFile(installer, installerCopy);

    return new Promise((resolve, reject) => {
        const child = spawn(
            CONFIG.JAVA,
            ["-jar", installerCopy, "--installServer"],
            { cwd: folder, windowsHide: true }
        );

        let output = "";

        child.stdout.on("data", data => output += data.toString());
        child.stderr.on("data", data => output += data.toString());

        child.on("error", reject);

        child.on("close", code => {
            if (code === 0 && fs.existsSync(path.join(folder, "run.bat"))) {
                resolve(output);
            } else {
                reject(new Error(output || "Installation Forge échouée."));
            }
        });
    });
}

/* =====================================================
   8. INSTALLATION BEDROCK
===================================================== */

async function getBedrockDownload() {
    const response = await fetch(
        "https://net-secondary.web.minecraft-services.net/api/v1.0/download/links",
        { signal: AbortSignal.timeout(20000) }
    );

    if (!response.ok) {
        throw new Error("Impossible de récupérer les liens Bedrock officiels.");
    }

    const data = await response.json();

    const link = data?.result?.links?.find(
        item => item.downloadType === "serverBedrockWindows"
    );

    if (!link || !link.downloadUrl) {
        throw new Error("Lien officiel Bedrock Windows introuvable.");
    }

    const parsed = new URL(link.downloadUrl);

    if (
        parsed.protocol !== "https:" ||
        parsed.hostname !== "www.minecraft.net" ||
        !parsed.pathname.startsWith("/bedrockdedicatedserver/bin-win/")
    ) {
        throw new Error("Lien de téléchargement Bedrock non autorisé.");
    }

    return link.downloadUrl;
}

async function installBedrock(folder) {
    const downloadUrl = await getBedrockDownload();

    const response = await fetch(downloadUrl, {
        signal: AbortSignal.timeout(120000)
    });

    if (!response.ok) {
        throw new Error("Téléchargement Bedrock impossible.");
    }

    const buffer = Buffer.from(await response.arrayBuffer());

    if (!buffer.length || buffer.length > CONFIG.MAX_DOWNLOAD_SIZE) {
        throw new Error("Taille du ZIP Bedrock invalide.");
    }

    const zipFile = path.join(folder, "bedrock-server.zip");
    await fs.promises.writeFile(zipFile, buffer);

    const escapedZip = zipFile.replace(/'/g, "''");
    const escapedFolder = folder.replace(/'/g, "''");

    await new Promise((resolve, reject) => {
        execFile(
            "powershell.exe",
            [
                "-NoProfile",
                "-Command",
                `Expand-Archive -LiteralPath '${escapedZip}' -DestinationPath '${escapedFolder}' -Force`
            ],
            { windowsHide: true, timeout: 180000 },
            error => error ? reject(error) : resolve()
        );
    });

    await fs.promises.rm(zipFile, { force: true });

    if (!fs.existsSync(path.join(folder, "bedrock_server.exe"))) {
        throw new Error("bedrock_server.exe introuvable après extraction.");
    }

    return downloadUrl;
}

/* =====================================================
   9. PROCESSUS SERVEURS
===================================================== */

function startServerProcess(id, folder, edition) {
    let child;

    if (edition === "bedrock") {
        child = spawn(
            path.join(folder, "bedrock_server.exe"),
            [],
            {
                cwd: folder,
                windowsHide: true,
                stdio: ["pipe", "pipe", "pipe"]
            }
        );
    } else {
        child = spawn(
            "cmd.exe",
            ["/c", "run.bat", "nogui"],
            {
                cwd: folder,
                windowsHide: true,
                stdio: ["pipe", "pipe", "pipe"]
            }
        );
    }

    processes.set(id, child);
    serverStartTimes.set(id, Date.now());
    cpuSamples.delete(id);

    addLog(id, "Démarrage du serveur " + edition + "...");

    child.stdout.on("data", data => addLog(id, data.toString()));
    child.stderr.on("data", data => addLog(id, data.toString()));

    child.on("error", error => {
        addLog(id, "Erreur : " + error.message);
        processes.delete(id);
        serverStartTimes.delete(id);
        cpuSamples.delete(id);
    });

    child.on("close", code => {
        addLog(id, `Serveur arrêté (code ${code}).`);
        processes.delete(id);
        serverStartTimes.delete(id);
        cpuSamples.delete(id);
    });

    return child;
}

async function sendServerCommand(id, command) {
    const child = processes.get(id);

    if (!child || !child.stdin || child.stdin.destroyed) {
        throw new Error("Le serveur n'accepte pas de commandes.");
    }

    if (/[\r\n]/.test(command)) {
        throw new Error("Une seule commande à la fois.");
    }

    child.stdin.write(command + "\n");
    return true;
}

async function stopServerProcess(id) {
    const child = processes.get(id);

    if (!child) {
        throw new Error("Le serveur n'est pas démarré.");
    }

    try {
        child.stdin.write("stop\n");
    } catch {
        // Le processus peut déjà être en cours d'arrêt.
    }

    const stopped = await waitForProcessClose(child, 25000);

    if (!stopped && child.pid) {
        await new Promise(resolve => {
            execFile(
                "taskkill.exe",
                ["/PID", String(child.pid), "/T", "/F"],
                { windowsHide: true, timeout: 10000 },
                () => resolve()
            );
        });
    }

    return true;
}

/* =====================================================
   10. LISTE DES SERVEURS
===================================================== */

async function listServers(userId) {
    await fs.promises.mkdir(SERVERS_DIR, { recursive: true });

    const entries = await fs.promises.readdir(
        SERVERS_DIR,
        { withFileTypes: true }
    );

    const result = [];

    for (const entry of entries) {
        if (!entry.isDirectory()) continue;

        const folder = getServerFolder(entry.name);
        if (!folder) continue;

        const metadata = await readMetadata(folder);

        // Un compte ne voit que ses propres serveurs.
        if (Number(metadata.ownerId) !== Number(userId)) continue;

        const edition = metadata.edition || "java";
        const hasJava = fs.existsSync(path.join(folder, "run.bat"));
        const hasBedrock = fs.existsSync(
            path.join(folder, "bedrock_server.exe")
        );

        if (
            (edition === "bedrock" && !hasBedrock) ||
            (edition !== "bedrock" && !hasJava)
        ) continue;

        const eulaAccepted = await isEulaAccepted(folder, edition);

        result.push({
            id: entry.name,
            name: metadata.name || entry.name,
            edition,
            version: metadata.version || (
                edition === "bedrock" ? "Latest" : CONFIG.MINECRAFT_VERSION
            ),
            software: metadata.software || (
                edition === "bedrock"
                    ? "Bedrock Dedicated Server"
                    : `Forge ${CONFIG.FORGE_VERSION}`
            ),
            online: processes.has(entry.name),
            eulaAccepted,
            addresses: getAddresses()
        });
    }

    return result;
}

/* =====================================================
   11. MODRINTH
===================================================== */

async function modrinthRequest(endpoint) {
    const response = await fetch(
        `${CONFIG.MODRINTH_API}${endpoint}`,
        {
            headers: {
                "User-Agent": CONFIG.MODRINTH_USER_AGENT,
                "Accept": "application/json"
            },
            signal: AbortSignal.timeout(15000)
        }
    );

    if (!response.ok) {
        throw new Error(`Modrinth a répondu avec le code ${response.status}.`);
    }

    return response.json();
}

async function searchMods(query) {
    const facets = [
        ["project_type:mod"],
        [`versions:${CONFIG.MINECRAFT_VERSION}`],
        ["categories:forge"]
    ];

    const params = new URLSearchParams({
        query,
        facets: JSON.stringify(facets),
        limit: "20",
        index: "relevance"
    });

    const data = await modrinthRequest(`/search?${params.toString()}`);

    return {
        totalHits: data.total_hits || 0,
        mods: (data.hits || []).map(mod => ({
            id: mod.project_id,
            slug: mod.slug,
            name: mod.title,
            description: mod.description,
            author: mod.author,
            icon: mod.icon_url,
            downloads: mod.downloads,
            categories: mod.categories
        }))
    };
}

async function getModVersions(projectId) {
    if (!/^[a-zA-Z0-9_-]+$/.test(projectId)) {
        throw new Error("Identifiant de mod invalide.");
    }

    const params = new URLSearchParams({
        game_versions: JSON.stringify([CONFIG.MINECRAFT_VERSION]),
        loaders: JSON.stringify(["forge"])
    });

    const versions = await modrinthRequest(
        `/project/${encodeURIComponent(projectId)}/version?${params}`
    );

    return versions.map(version => ({
        id: version.id,
        name: version.name,
        versionNumber: version.version_number,
        gameVersions: version.game_versions,
        loaders: version.loaders,
        files: (version.files || []).map(file => ({
            name: file.filename,
            url: file.url,
            size: file.size,
            primary: file.primary
        }))
    }));
}

const MAX_MOD_SIZE = 100 * 1024 * 1024;

async function downloadModFile(fileUrl, destination) {
    const parsedUrl = new URL(fileUrl);

    if (
        parsedUrl.protocol !== "https:" ||
        parsedUrl.hostname !== "cdn.modrinth.com"
    ) {
        throw new Error("Adresse de téléchargement Modrinth non autorisée.");
    }

    const response = await fetch(fileUrl, {
        headers: { "User-Agent": CONFIG.MODRINTH_USER_AGENT },
        signal: AbortSignal.timeout(60000)
    });

    if (!response.ok || !response.body) {
        throw new Error("Impossible de télécharger le mod.");
    }

    const reader = response.body.getReader();
    const chunks = [];
    let totalSize = 0;

    while (true) {
        const { done, value } = await reader.read();
        if (done) break;

        totalSize += value.length;

        if (totalSize > MAX_MOD_SIZE) {
            await reader.cancel();
            throw new Error("Le mod dépasse la limite de 100 MB.");
        }

        chunks.push(Buffer.from(value));
    }

    if (!totalSize) throw new Error("Fichier téléchargé vide.");

    await fs.promises.writeFile(destination, Buffer.concat(chunks));
    return totalSize;
}

async function listInstalledMods(folder) {
    const modsFolder = path.join(folder, "mods");
    await fs.promises.mkdir(modsFolder, { recursive: true });

    const entries = await fs.promises.readdir(
        modsFolder,
        { withFileTypes: true }
    );

    const result = [];

    for (const entry of entries) {
        if (
            !entry.isFile() ||
            !entry.name.toLowerCase().endsWith(".jar")
        ) continue;

        const stats = await fs.promises.stat(
            path.join(modsFolder, entry.name)
        );

        result.push({
            name: entry.name,
            size: stats.size
        });
    }

    return result;
}

async function installMod(folder, projectId, versionId) {
    const versions = await getModVersions(projectId);
    const version = versions.find(item => item.id === versionId);

    if (!version) {
        throw new Error("Version incompatible avec Forge 1.20.1.");
    }

    const file =
        version.files.find(item => item.primary) ||
        version.files[0];

    if (!file || !file.url || !file.name) {
        throw new Error("Aucun fichier disponible.");
    }

    const filename = path.basename(file.name);

    if (
        filename !== file.name ||
        !/^[a-zA-Z0-9._ -]+\.jar$/i.test(filename)
    ) {
        throw new Error("Nom de fichier invalide.");
    }

    const modsFolder = path.join(folder, "mods");
    await fs.promises.mkdir(modsFolder, { recursive: true });

    const destination = path.join(modsFolder, filename);

    if (fs.existsSync(destination)) {
        throw new Error("Ce mod est déjà installé.");
    }

    const temporaryFile = destination + `.download-${Date.now()}`;

    try {
        const size = await downloadModFile(file.url, temporaryFile);
        await fs.promises.rename(temporaryFile, destination);

        return {
            success: true,
            name: filename,
            size,
            version: version.versionNumber
        };
    } catch (error) {
        await fs.promises.rm(temporaryFile, { force: true });
        throw error;
    }
}

async function removeInstalledMod(folder, filename) {
    if (
        !filename ||
        filename !== path.basename(filename) ||
        !/^[a-zA-Z0-9._ -]+\.jar$/i.test(filename)
    ) {
        throw new Error("Nom de fichier invalide.");
    }

    const filePath = path.join(folder, "mods", filename);

    if (!fs.existsSync(filePath)) {
        throw new Error("Mod introuvable.");
    }

    await fs.promises.unlink(filePath);
    return { success: true, name: filename };
}

/* =====================================================
   12. ROUTES MODRINTH PUBLIQUES
===================================================== */

async function handlePublicModRoutes(req, res, url, parts) {
    if (
        req.method === "GET" &&
        url.pathname === "/api/mods/search"
    ) {
        const query = String(url.searchParams.get("q") || "").trim();

        if (!query || query.length > 100) {
            return send(res, 400, {
                error: "Indique un nom de mod à rechercher."
            });
        }

        return send(res, 200, await searchMods(query));
    }

    if (
        req.method === "GET" &&
        parts[0] === "api" &&
        parts[1] === "mods" &&
        parts[2] &&
        parts[3] === "versions" &&
        parts.length === 4
    ) {
        return send(res, 200, {
            projectId: parts[2],
            versions: await getModVersions(parts[2])
        });
    }

    return null;
}

/* =====================================================
   13. ROUTES SERVEURS — PROPRIÉTAIRE OBLIGATOIRE
===================================================== */

async function handleServerRoutes(req, res, url, user) {
    const parts = url.pathname.split("/").filter(Boolean);

    if (parts[0] !== "api" || parts[1] !== "servers") {
        return null;
    }

    // GET /api/servers
    if (parts.length === 2 && req.method === "GET") {
        return send(res, 200, await listServers(user.id));
    }

    // POST /api/servers
    if (parts.length === 2 && req.method === "POST") {
        const body = await readJson(req);
        const result = await createServer(body, user.id);
        return send(res, 201, result);
    }

    const id = parts[2];

    if (!id) return null;

    const folder = getServerFolder(id);

    if (!folder || !fs.existsSync(folder)) {
        return send(res, 404, { error: "Serveur introuvable." });
    }

    if (deletions.has(id)) {
        return send(res, 409, {
            error: "Ce serveur est en cours de suppression."
        });
    }

    const metadata = await readMetadata(folder);

    // Contrôle d'accès : le serveur doit appartenir à l'utilisateur connecté.
    if (Number(metadata.ownerId) !== Number(user.id)) {
        return send(res, 404, { error: "Serveur introuvable." });
    }

    const edition = metadata.edition || "java";
    const action = parts[3];

    // GET /api/servers/:id/logs
    if (action === "logs" && req.method === "GET") {
        return send(res, 200, {
            logs: logs.get(id) || []
        });
    }

    // GET /api/servers/:id/stats
    if (action === "stats" && req.method === "GET") {
        return send(
            res,
            200,
            await getServerStats(id, folder, edition)
        );
    }

    // GET /api/servers/:id/players
    if (action === "players" && req.method === "GET") {
        return send(res, 200, {
            players: Array.from(onlinePlayers.get(id) || [])
        });
    }

    // GET /api/servers/:id/mods
    if (action === "mods" && req.method === "GET" && parts.length === 4) {
        if (edition !== "java") {
            return send(res, 400, {
                error: "Les mods sont disponibles uniquement sur Java."
            });
        }

        return send(res, 200, {
            mods: await listInstalledMods(folder)
        });
    }

    // POST /api/servers/:id/mods
    if (action === "mods" && req.method === "POST" && parts.length === 4) {
        if (edition !== "java") {
            return send(res, 400, {
                error: "Les mods sont disponibles uniquement sur Java."
            });
        }

        if (processes.has(id)) {
            return send(res, 409, {
                error: "Arrête le serveur avant d'installer un mod."
            });
        }

        const body = await readJson(req);
        const projectId = String(body.projectId || "");
        const versionId = String(body.versionId || "");

        if (!projectId || !versionId) {
            return send(res, 400, {
                error: "Projet ou version manquant."
            });
        }

        return send(
            res,
            200,
            await installMod(folder, projectId, versionId)
        );
    }

    // DELETE /api/servers/:id/mods/:filename
    if (
        action === "mods" &&
        req.method === "DELETE" &&
        parts.length === 5
    ) {
        if (edition !== "java") {
            return send(res, 400, {
                error: "Les mods sont disponibles uniquement sur Java."
            });
        }

        if (processes.has(id)) {
            return send(res, 409, {
                error: "Arrête le serveur avant de supprimer un mod."
            });
        }

        return send(
            res,
            200,
            await removeInstalledMod(folder, decodeURIComponent(parts[4]))
        );
    }

    // POST /api/servers/:id/eula
    if (action === "eula" && req.method === "POST") {
        if (installations.has(id)) {
            return send(res, 409, {
                error: "L'installation du serveur est encore en cours."
            });
        }

        const body = await readJson(req);

        if (body.accepted !== true) {
            return send(res, 400, {
                error: "Tu dois accepter l'EULA pour continuer."
            });
        }

        if (edition === "java") {
            const eulaPath = path.join(folder, "eula.txt");

            await fs.promises.writeFile(
                eulaPath,
                "# Accepted by the user through BrebreHost\r\neula=true\r\n",
                "utf8"
            );

            if (!(await isEulaAccepted(folder, edition))) {
                return send(res, 500, {
                    error: "Impossible de vérifier l'acceptation de l'EULA."
                });
            }
        }

        metadata.eulaAccepted = true;
        metadata.eulaAcceptedAt = new Date().toISOString();

        await writeMetadata(folder, metadata);
        addLog(id, "EULA acceptée.");

        return send(res, 200, {
            success: true,
            message: "EULA acceptée.",
            eulaAccepted: true
        });
    }

    // POST /api/servers/:id/start
    if (action === "start" && req.method === "POST") {
        if (installations.has(id)) {
            return send(res, 409, {
                error: "Une installation ou une opération est en cours."
            });
        }

        if (processes.has(id)) {
            return send(res, 409, {
                error: "Le serveur est déjà démarré."
            });
        }

        if (edition === "bedrock") {
            if (!fs.existsSync(path.join(folder, "bedrock_server.exe"))) {
                return send(res, 400, {
                    error: "Fichier bedrock_server.exe introuvable."
                });
            }

            if (!(await isEulaAccepted(folder, edition))) {
                return send(res, 403, {
                    error: "Tu dois accepter l'EULA avant de démarrer le serveur.",
                    eulaRequired: true
                });
            }
        } else {
            if (!fs.existsSync(path.join(folder, "run.bat"))) {
                return send(res, 400, {
                    error: "run.bat introuvable. Vérifie l'installation de Forge."
                });
            }

            if (!(await isEulaAccepted(folder, edition))) {
                metadata.eulaAccepted = false;
                await writeMetadata(folder, metadata);

                return send(res, 403, {
                    error: "Tu dois accepter l'EULA avant de démarrer le serveur.",
                    eulaRequired: true
                });
            }
        }

        startServerProcess(id, folder, edition);

        return send(res, 200, {
            success: true,
            message: "Démarrage du serveur lancé."
        });
    }

    // POST /api/servers/:id/stop
    if (action === "stop" && req.method === "POST") {
        if (!processes.has(id)) {
            return send(res, 400, {
                error: "Le serveur n'est pas démarré."
            });
        }

        await stopServerProcess(id);

        return send(res, 200, {
            success: true,
            message: "Arrêt du serveur demandé."
        });
    }

    // POST /api/servers/:id/command
    if (action === "command" && req.method === "POST") {
        if (!processes.has(id)) {
            return send(res, 400, {
                error: "Le serveur n'est pas démarré."
            });
        }

        const body = await readJson(req);
        const command = String(body.command || "").trim();

        if (!command) {
            return send(res, 400, { error: "Commande vide." });
        }

        if (command.length > 500) {
            return send(res, 400, {
                error: "Commande trop longue."
            });
        }

        await sendServerCommand(id, command);

        return send(res, 200, { success: true });
    }

    // DELETE /api/servers/:id
    if (parts.length === 3 && req.method === "DELETE") {
        if (processes.has(id)) {
            return send(res, 409, {
                error: "Arrête le serveur avant de le supprimer."
            });
        }

        if (installations.has(id)) {
            return send(res, 409, {
                error: "Une opération est en cours sur ce serveur."
            });
        }

        deletions.add(id);

        try {
            await fs.promises.rm(folder, {
                recursive: true,
                force: true
            });

            logs.delete(id);
            onlinePlayers.delete(id);
            serverStartTimes.delete(id);
            cpuSamples.delete(id);

            return send(res, 200, {
                success: true,
                message: "Serveur supprimé."
            });
        } finally {
            deletions.delete(id);
        }
    }

    return send(res, 404, { error: "Action serveur inconnue." });
}

/* =====================================================
   14. CRÉATION SERVEUR
===================================================== */

async function createServer(body, ownerId) {
    const name = String(body.name || "").trim();
    const edition = String(body.edition || "java").toLowerCase();

    if (!name || name.length > 30) {
        throw new Error("Le nom doit contenir entre 1 et 30 caractères.");
    }

    if (!["java", "bedrock"].includes(edition)) {
        throw new Error("Édition invalide.");
    }

    const slug = name
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .replace(/[^a-zA-Z0-9_-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 25) || "Serveur";

    const id = `${slug}-${Date.now()}`;
    const folder = getServerFolder(id);

    installations.add(id);

    try {
        await fs.promises.mkdir(folder, { recursive: true });

        let version;
        let software;

        if (edition === "java") {
            const output = await installForge(folder);
            addLog(id, output);

            version = CONFIG.MINECRAFT_VERSION;
            software = `Forge ${CONFIG.FORGE_VERSION}`;
        } else {
            const downloadUrl = await installBedrock(folder);
            const match = downloadUrl.match(/bedrock-server-([\d.]+)\.zip/i);

            version = match ? match[1] : "Latest";
            software = "Bedrock Dedicated Server";

            addLog(id, `Bedrock ${version} installé.`);
        }

        await writeMetadata(folder, {
            ownerId,
            name,
            edition,
            version,
            software,
            eulaAccepted: false,
            createdAt: new Date().toISOString()
        });

        return {
            success: true,
            id,
            name,
            edition,
            version,
            software,
            online: false,
            eulaAccepted: false,
            addresses: getAddresses()
        };
    } catch (error) {
        await fs.promises.rm(folder, {
            recursive: true,
            force: true
        });

        throw new Error(
            `Installation ${edition} impossible : ${error.message}`
        );
    } finally {
        installations.delete(id);
    }
}

/* =====================================================
   15. FICHIERS DU SITE
===================================================== */

const FRONTEND_FILES = {
    "/": {
        file: "index.html",
        type: "text/html; charset=utf-8"
    },
    "/index.html": {
        file: "index.html",
        type: "text/html; charset=utf-8"
    },
    "/script.js": {
        file: "script.js",
        type: "text/javascript; charset=utf-8"
    },
    "/style.css": {
        file: "style.css",
        type: "text/css; charset=utf-8"
    },
    "/logo.png": {
        file: "logo.png",
        type: "image/png"
    },
    "/favicon.ico": {
        file: "favicon.ico",
        type: "image/x-icon"
    }
};

async function serveFrontend(req, res, pathname) {
    if (req.method !== "GET" && req.method !== "HEAD") {
        return send(res, 405, {
            error: "Méthode non autorisée."
        });
    }

    const asset = FRONTEND_FILES[pathname];

    if (!asset) {
        return send(res, 404, {
            error: "Fichier introuvable."
        });
    }

    try {
        const filePath = path.join(CONFIG.ROOT, asset.file);
        const content = await fs.promises.readFile(filePath);

        res.writeHead(200, {
            "Content-Type": asset.type,
            "Content-Length": content.length,
            "Cache-Control": "no-cache",
            "X-Content-Type-Options": "nosniff"
        });

        if (req.method === "HEAD") return res.end();
        return res.end(content);
    } catch {
        return send(res, 404, {
            error: `Fichier frontend introuvable : ${asset.file}`
        });
    }
}

/* =====================================================
   16. SERVEUR HTTP ET ROUTAGE
===================================================== */

const allowedOrigins = new Set([
    "http://127.0.0.1:5500",
    "http://localhost:5500",
    "http://127.0.0.1:5501",
    "http://localhost:5501"
]);

if (process.env.FRONTEND_ORIGIN) {
    allowedOrigins.add(process.env.FRONTEND_ORIGIN);
}

const server = http.createServer(async (req, res) => {
    res.setHeader("X-Content-Type-Options", "nosniff");

    const origin = req.headers.origin;

    if (origin && !allowedOrigins.has(origin)) {
        return send(res, 403, {
            error: "Origine non autorisée."
        });
    }

    if (origin) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Access-Control-Allow-Credentials", "true");
        res.setHeader("Vary", "Origin");
    }

    res.setHeader(
        "Access-Control-Allow-Methods",
        "GET, POST, DELETE, OPTIONS"
    );

    res.setHeader(
        "Access-Control-Allow-Headers",
        "Content-Type"
    );

    if (req.method === "OPTIONS") {
        res.writeHead(204);
        return res.end();
    }

    let url;

    try {
        url = new URL(
            req.url,
            `http://${CONFIG.HOST}:${CONFIG.PORT}`
        );
    } catch {
        return send(res, 400, {
            error: "Adresse de requête invalide."
        });
    }

    try {
        // Routes d'authentification
        if (url.pathname.startsWith("/api/auth/")) {
            const result = await handleAuthRoutes(req, res, url);

            if (result !== null) return result;

            return send(res, 404, {
                error: "Route d'authentification introuvable."
            });
        }

        // Recherche Modrinth : pas besoin de compte pour rechercher.
        const parts = url.pathname.split("/").filter(Boolean);

        const publicModResult = await handlePublicModRoutes(
            req,
            res,
            url,
            parts
        );

        if (publicModResult !== null) return publicModResult;

        if (url.pathname.startsWith("/api/")) {
            // Les autres routes API nécessitent une session.
            const user = getAuthenticatedUser(req);

            if (!user) {
                return send(res, 401, {
                    error: "Tu dois être connecté.",
                    authenticated: false
                });
            }

            // Protection supplémentaire des requêtes qui modifient des données.
            if (["POST", "DELETE"].includes(req.method) && origin) {
                if (!allowedOrigins.has(origin)) {
                    return send(res, 403, {
                        error: "Requête non autorisée."
                    });
                }
            }

            if (url.pathname.startsWith("/api/servers")) {
                return await handleServerRoutes(req, res, url, user);
            }

            return send(res, 404, {
                error: "Route API introuvable."
            });
        }

        return await serveFrontend(req, res, url.pathname);

    } catch (error) {
        console.error("[BrebreHost]", error);

        if (!res.headersSent) {
            return send(res, 500, {
                error: error.message || "Erreur interne du serveur."
            });
        }

        res.end();
    }
});

/* =====================================================
   17. DÉMARRAGE
===================================================== */

async function startBackend() {
    try {
        await fs.promises.mkdir(SERVERS_DIR, { recursive: true });

        deleteExpiredSessions.run(Date.now());

        if (
            fs.existsSync(INSTALLER_SOURCE) &&
            !fs.existsSync(INSTALLER_BACKUP)
        ) {
            await fs.promises.copyFile(
                INSTALLER_SOURCE,
                INSTALLER_BACKUP
            );
        }

        server.on("error", error => {
            console.error("[BrebreHost] Erreur réseau :", error.message);

            if (error.code === "EADDRINUSE") {
                console.error(`Le port ${CONFIG.PORT} est déjà utilisé.`);
            }

            process.exitCode = 1;
        });

        server.listen(CONFIG.PORT, CONFIG.HOST, () => {
            console.log("");
            console.log("====================================");
            console.log("          BREBREHOST");
            console.log("====================================");
            console.log(`Site : http://${CONFIG.HOST}:${CONFIG.PORT}`);
            console.log(`API : http://${CONFIG.HOST}:${CONFIG.PORT}/api`);
            console.log("Comptes : SQLite + bcrypt");
            console.log("Sessions : cookies HttpOnly");
            console.log("Java : Forge 1.20.1");
            console.log("Bedrock : Dedicated Server");
            console.log("Mods : Modrinth (Java uniquement)");
            console.log("====================================");
            console.log("");
        });
    } catch (error) {
        console.error(
            "[BrebreHost] Impossible de démarrer :",
            error
        );

        process.exitCode = 1;
    }
}

startBackend();
