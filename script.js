
document.addEventListener("DOMContentLoaded", () => {
    "use strict";

    // =====================================================
    // CONFIGURATION
    // =====================================================

    const API = "http://127.0.0.1:3001/api";

    const links = document.querySelectorAll("nav a");
    const topbarTitle = document.querySelector(".topbar span:first-child");
    const heading = document.querySelector("#page-title");
    const description = document.querySelector("#page-description");
    const pageContent = document.querySelector("#page-content");

    if (!pageContent) {
        console.error("BrebreHost : élément #page-content introuvable.");
        return;
    }

    let servers = [];
    let currentPage = "Dashboard";
    let consoleTimer = null;
    let dashboardTimer = null;
    let dashboardStats = {};
    let modSearchResults = [];

    let consoleRequestInProgress = false;
    let playersRequestInProgress = false;

    const pages = {
        Dashboard: "Welcome to your hosting dashboard.",
        Servers: "Manage all your Minecraft servers.",
        Console: "Monitor your server activity.",
        Files: "Manage your server files.",
        Worlds: "Manage your Minecraft worlds.",
        Mods: "Install and manage Minecraft mods.",
        Backups: "Protect your Minecraft worlds.",
        Settings: "Configure your BrebreHost account.",
        "Mode d'emploi": "Guide d'utilisation de BrebreHost."
    };

    // =====================================================
    // OUTILS
    // =====================================================

    function escapeHTML(value) {
        return String(value ?? "").replace(/[&<>"']/g, character => ({
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#039;"
        })[character]);
    }

    function showError(message) {
        alert(message || "Une erreur inattendue est survenue.");
    }

    function setMessage(element, message, color = "") {
        if (!element) return;

        element.textContent = message;

        if (color) {
            element.style.color = color;
        }
    }

    async function apiRequest(endpoint, options = {}) {
        let response;

        try {
            response = await fetch(API + endpoint, {
                ...options,
                headers: {
                    ...(options.headers || {}),
                    ...(options.body ? {
                        "Content-Type": "application/json"
                    } : {})
                }
            });
        } catch {
            throw new Error(
                "Impossible de contacter BrebreHost. Vérifie que le backend Node.js fonctionne."
            );
        }

        const contentType = response.headers.get("content-type") || "";
        let data = {};

        if (contentType.includes("application/json")) {
            try {
                data = await response.json();
            } catch {
                throw new Error("Le backend a renvoyé un JSON invalide.");
            }
        } else {
            const responseText = await response.text();
            data = responseText ? { message: responseText } : {};
        }

        if (!response.ok) {
            throw new Error(
                data.error ||
                data.message ||
                `Erreur HTTP ${response.status}`
            );
        }

        return data;
    }

    async function refreshServers() {
        const data = await apiRequest("/servers");

        servers = Array.isArray(data)
            ? data
            : Array.isArray(data.servers)
                ? data.servers
                : [];

        return servers;
    }

    function getSelectedServer() {
        const savedId = localStorage.getItem(
            "brebrehost_selected_server"
        );

        return servers.find(server => server.id === savedId) || servers[0];
    }

    function getSelectedServerId() {
        return getSelectedServer()?.id || null;
    }

    function isBedrockServer(server) {
        return String(server?.edition || "java").toLowerCase() === "bedrock";
    }

    function getEditionLabel(server) {
        return isBedrockServer(server)
            ? "Minecraft Bedrock"
            : "Minecraft Java";
    }

    function getServerSoftware(server) {
        return server?.software || (
            isBedrockServer(server)
                ? "Bedrock Dedicated Server"
                : "Forge 1.20.1"
        );
    }

    function getServerAddress(server) {
        if (server?.address) return server.address;

        if (Array.isArray(server?.addresses) && server.addresses.length) {
            return server.addresses.find(address => address !== "localhost")
                || server.addresses[0];
        }

        return isBedrockServer(server)
            ? "localhost:19132"
            : "localhost:25565";
    }

    function formatUptime(seconds) {
        seconds = Math.max(0, Math.floor(Number(seconds) || 0));

        const days = Math.floor(seconds / 86400);
        const hours = Math.floor((seconds % 86400) / 3600);
        const minutes = Math.floor((seconds % 3600) / 60);
        const secs = seconds % 60;

        if (days > 0) {
            return `${days}j ${hours}h ${minutes}m`;
        }

        return `${hours}h ${minutes}m ${secs}s`;
    }

    function getPlayerName(player) {
        if (typeof player === "string") return player;

        return String(
            player?.name ||
            player?.username ||
            player?.playerName ||
            ""
        );
    }

    function getSelectedConsoleServer() {
        const select = document.querySelector("#console-server");

        if (select) {
            return servers.find(server => server.id === select.value);
        }

        return getSelectedServer();
    }

    // =====================================================
    // STATISTIQUES
    // =====================================================

    async function refreshDashboardStats() {
        const onlineServers = servers.filter(server => server.online);

        const results = await Promise.all(
            onlineServers.map(async server => {
                try {
                    const stats = await apiRequest(
                        `/servers/${encodeURIComponent(server.id)}/stats`
                    );

                    return {
                        id: server.id,
                        ...stats
                    };
                } catch (error) {
                    console.error("Erreur statistiques :", error);

                    return {
                        id: server.id,
                        online: false
                    };
                }
            })
        );

        dashboardStats = {};

        results.forEach(stats => {
            dashboardStats[stats.id] = stats;
        });

        if (currentPage === "Dashboard") {
            renderDashboard();
        }
    }

    function startDashboardRefresh() {
        clearInterval(dashboardTimer);

        dashboardTimer = setInterval(async () => {
            if (currentPage !== "Dashboard") return;

            try {
                await refreshServers();
                await refreshDashboardStats();
            } catch (error) {
                console.error("Erreur dashboard :", error);
            }
        }, 3000);
    }

    function renderDashboard() {
        const online = servers.filter(server => server.online);
        const recent = [...servers].slice(-3).reverse();

        const statsList = online
            .map(server => dashboardStats[server.id])
            .filter(stats => stats && stats.online !== false);

        const totalRAM = statsList.reduce(
            (sum, stats) => sum + (Number(stats.ramMB) || 0),
            0
        );

        const averageCPU = statsList.length
            ? statsList.reduce(
                (sum, stats) => sum + (Number(stats.cpuPercent) || 0),
                0
            ) / statsList.length
            : 0;

        const totalPlayers = statsList.reduce(
            (sum, stats) => sum + (Number(stats.playersOnline) || 0),
            0
        );

        const totalMaxPlayers = statsList.reduce(
            (sum, stats) => sum + (Number(stats.maxPlayers) || 0),
            0
        );

        const uptime = statsList.length
            ? Math.max(
                ...statsList.map(stats => Number(stats.uptimeSeconds) || 0)
            )
            : 0;

        const ramPercentage = Math.min(100, (totalRAM / 2048) * 100);
        const cpuPercentage = Math.min(100, Math.max(0, averageCPU));

        pageContent.innerHTML = `
            <div class="dashboard-stats">

                <div class="stat-card">
                    <p>Total Servers</p>
                    <h2>${servers.length}</h2>
                    <span>Created servers</span>
                </div>

                <div class="stat-card">
                    <p>Online Servers</p>
                    <h2>${online.length}</h2>
                    <span>Currently running</span>
                </div>

                <div class="stat-card">
                    <p>RAM Usage</p>
                    <h2>${totalRAM.toFixed(1)} MB</h2>
                    <span>Memory usage</span>
                    <div class="stat-progress">
                        <div class="stat-progress-fill"
                            style="width:${ramPercentage}%"></div>
                    </div>
                </div>

                <div class="stat-card">
                    <p>CPU Usage</p>
                    <h2>${averageCPU.toFixed(0)}%</h2>
                    <span>Server processes</span>
                    <div class="stat-progress">
                        <div class="stat-progress-fill"
                            style="width:${cpuPercentage}%"></div>
                    </div>
                </div>

                <div class="stat-card">
                    <p>Players Online</p>
                    <h2>${totalPlayers}</h2>
                    <span>
                        ${totalMaxPlayers > 0
                            ? `Sur ${totalMaxPlayers} places`
                            : "Connected players"}
                    </span>
                </div>

                <div class="stat-card">
                    <p>Uptime</p>
                    <h2>${formatUptime(uptime)}</h2>
                    <span>Server running time</span>
                </div>

            </div>

            <div class="recent-servers">
                <h2>Recent Servers</h2>

                ${
                    recent.length === 0
                        ? `<p class="empty-message">No servers created yet.</p>`
                        : recent.map(server => `
                            <div class="recent-server">
                                <div>
                                    <strong>${escapeHTML(server.name)}</strong>
                                    <p>
                                        ${escapeHTML(getEditionLabel(server))}
                                        · ${escapeHTML(getServerSoftware(server))}
                                    </p>
                                </div>

                                <span class="server-status ${server.online ? "online" : ""}">
                                    ${server.online ? "Online" : "Offline"}
                                </span>
                            </div>
                        `).join("")
                }
            </div>
        `;
    }

    // =====================================================
    // SERVEURS
    // =====================================================

    function renderServers() {
        const cards = servers.length === 0
            ? `
                <div class="welcome-card">
                    <h2>No servers yet</h2>
                    <p>Create your first Minecraft server!</p>
                </div>
            `
            : `
                <div class="server-grid">
                    ${servers.map(server => {
                        const bedrock = isBedrockServer(server);
                        const eulaRequired = !bedrock && !server.eulaAccepted;

                        return `
                            <div class="server-card">
                                <h3>${escapeHTML(server.name)}</h3>

                                <p class="server-info">
                                    ${escapeHTML(getEditionLabel(server))}
                                    · ${escapeHTML(server.version || "Version automatique")}
                                </p>

                                <p class="server-info">
                                    ${escapeHTML(getServerSoftware(server))}
                                </p>

                                <div class="server-status ${server.online ? "online" : ""}">
                                    ${server.online ? "Online" : "Offline"}
                                </div>

                                <p style="margin-top:12px;color:#21D4FD;font-size:13px;">
                                    Adresse : ${escapeHTML(getServerAddress(server))}
                                </p>

                                ${eulaRequired ? `
                                    <p style="color:#f0ad4e;font-size:12px;">
                                        EULA à accepter
                                    </p>
                                ` : ""}

                                <div class="server-actions">
                                    <button
                                        data-action="${server.online ? "stop" : "start"}"
                                        data-id="${escapeHTML(server.id)}"
                                        ${eulaRequired ? "disabled" : ""}>
                                        ${server.online ? "Stop" : "Start"}
                                    </button>

                                    <button
                                        data-action="manage"
                                        data-id="${escapeHTML(server.id)}">
                                        Manage
                                    </button>

                                    <button
                                        data-action="delete"
                                        data-id="${escapeHTML(server.id)}"
                                        style="background:#b83245;">
                                        Delete
                                    </button>
                                </div>
                            </div>
                        `;
                    }).join("")}
                </div>
            `;

        pageContent.innerHTML = `
            <div class="servers-header">
                <h2>My Servers (${servers.length})</h2>

                <button class="primary-button" id="create-server">
                    + Create Server
                </button>
            </div>

            <div id="create-form-container"></div>

            ${cards}
        `;
    }

    function showCreateForm() {
        const container = document.querySelector("#create-form-container");

        if (!container) return;

        container.innerHTML = `
            <div class="server-card" style="margin-bottom:25px;">
                <h3>Create a Minecraft Server</h3>

                <form id="server-form">

                    <label for="server-name">Server name</label>

                    <input
                        id="server-name"
                        name="serverName"
                        type="text"
                        placeholder="My Minecraft Server"
                        maxlength="30"
                        required
                    >

                    <label for="server-edition">Minecraft Edition</label>

                    <select id="server-edition" required>
                        <option value="java">Minecraft Java Edition</option>
                        <option value="bedrock">Minecraft Bedrock Edition</option>
                    </select>

                    <div id="java-options">

                        <label>Server software</label>
                        <input value="Forge 1.20.1 - 47.4.28" disabled>

                        <label style="display:flex;gap:10px;align-items:center;margin-top:15px;">
                            <input
                                type="checkbox"
                                id="eula-accept"
                                required
                                style="width:auto;"
                            >
                            J'accepte les conditions EULA de Minecraft.
                        </label>

                    </div>

                    <div id="bedrock-options" style="display:none;">
                        <label>Server software</label>
                        <input value="Bedrock Dedicated Server" disabled>

                        <p style="color:#21D4FD;font-size:13px;margin-top:10px;">
                            Version officielle Minecraft Bedrock.
                        </p>
                    </div>

                    <div class="server-actions" style="margin-top:20px;">
                        <button type="submit">Create Server</button>
                        <button type="button" id="cancel-create">Cancel</button>
                    </div>

                    <p id="creation-message" style="margin-top:12px;"></p>

                </form>
            </div>
        `;

        const editionSelect = document.querySelector("#server-edition");
        const javaOptions = document.querySelector("#java-options");
        const bedrockOptions = document.querySelector("#bedrock-options");
        const eulaCheckbox = document.querySelector("#eula-accept");

        editionSelect.addEventListener("change", () => {
            const isJava = editionSelect.value === "java";

            javaOptions.style.display = isJava ? "block" : "none";
            bedrockOptions.style.display = isJava ? "none" : "block";

            eulaCheckbox.required = isJava;

            if (!isJava) {
                eulaCheckbox.checked = false;
            }
        });

        document.querySelector("#server-name")?.focus();
    }

    // =====================================================
    // CONSOLE
    // =====================================================

    function renderConsole() {
        if (servers.length === 0) {
            pageContent.innerHTML = `
                <div class="welcome-card">
                    <h2>Aucun serveur disponible</h2>
                    <p>Crée un serveur pour accéder à la console.</p>
                </div>
            `;
            return;
        }

        const selected = getSelectedServer();

        if (!selected) return;

        localStorage.setItem(
            "brebrehost_selected_server",
            selected.id
        );

        pageContent.innerHTML = `
            <div class="console-page">

                <div class="console-top">
                    <div>
                        <h2>Console serveur</h2>
                        <p>Surveille et contrôle ton serveur Minecraft.</p>
                    </div>

                    <div class="console-live-badge">
                        <span></span> LIVE
                    </div>
                </div>

                <div class="console-overview">

                    <div class="console-info-card">
                        <span>Serveur sélectionné</span>
                        <strong id="console-server-name">
                            ${escapeHTML(selected.name)}
                        </strong>
                        <small>${escapeHTML(getEditionLabel(selected))}</small>
                    </div>

                    <div class="console-info-card">
                        <span>État du serveur</span>
                        <strong id="console-server-status"
                            class="${selected.online ? "status-online" : "status-offline"}">
                            ${selected.online ? "● Online" : "● Offline"}
                        </strong>
                        <small>Statut actuel</small>
                    </div>

                    <div class="console-info-card">
                        <span>Logiciel</span>
                        <strong id="console-server-software">
                            ${escapeHTML(getServerSoftware(selected))}
                        </strong>
                        <small>${escapeHTML(getEditionLabel(selected))}</small>
                    </div>

                </div>

                <div class="console-selector">
                    <label for="console-server">Choisir un serveur</label>

                    <select id="console-server">
                        ${servers.map(server => `
                            <option
                                value="${escapeHTML(server.id)}"
                                ${server.id === selected.id ? "selected" : ""}>
                                ${escapeHTML(server.name)}
                            </option>
                        `).join("")}
                    </select>
                </div>

                <div class="console-admin-card" style="
                    background:#0D1728;
                    border:1px solid #203653;
                    border-radius:12px;
                    padding:18px;
                    margin:20px 0;
                ">
                    <h3 style="margin-top:0;">Administration du serveur</h3>

                    <div style="display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
                        <strong>Joueurs connectés</strong>
                        <button type="button" data-action="refresh-players">
                            Actualiser
                        </button>
                        <span id="admin-player-count">Chargement...</span>
                    </div>

                    <div id="admin-player-list" style="margin:12px 0;">
                        <p>Aucun joueur détecté pour le moment.</p>
                    </div>

                    <hr style="border-color:#203653;margin:18px 0;">

                    
<div class="admin-quick-panel">
    <h3>⚡ Commandes rapides</h3>

    <div class="admin-player-tools">
        <label for="admin-player">JOUEUR CIBLÉ</label>
        <select id="admin-player">
            <option value="">Choisir un joueur connecté</option>
        </select>
    </div>

    <div class="admin-command-category">
        <span>Modes de jeu</span>

        <div class="admin-command-grid">
            <button class="admin-command-btn success"
                type="button" data-admin-command="gamemode" data-mode="survival">
                <span class="admin-command-icon">⚔</span> Survie
            </button>

            <button class="admin-command-btn success"
                type="button" data-admin-command="gamemode" data-mode="creative">
                <span class="admin-command-icon">✦</span> Créatif
            </button>

            <button class="admin-command-btn"
                type="button" data-admin-command="gamemode" data-mode="adventure">
                <span class="admin-command-icon">🧭</span> Aventure
            </button>

            <button class="admin-command-btn"
                type="button" data-admin-command="gamemode" data-mode="spectator">
                <span class="admin-command-icon">◉</span> Spectateur
            </button>
        </div>
    </div>

    <div class="admin-command-category">
        <span>Actions joueur</span>

        <div class="admin-command-grid">
            <button class="admin-command-btn danger"
                type="button" data-admin-command="kill">
                <span class="admin-command-icon">✕</span> Kill
            </button>

            <button class="admin-command-btn danger"
                type="button" data-admin-command="kick">
                <span class="admin-command-icon">➜</span> Kick
            </button>

            <button class="admin-command-btn danger"
                type="button" data-admin-command="ban">
                <span class="admin-command-icon">⊘</span> Ban
            </button>
        </div>
    </div>

    <div class="admin-command-category">
        <span>Permissions</span>

        <div class="admin-command-grid">
            <button class="admin-command-btn success"
                type="button" data-admin-command="op">
                <span class="admin-command-icon">♛</span> Donner OP
            </button>

            <button class="admin-command-btn danger"
                type="button" data-admin-command="deop">
                <span class="admin-command-icon">♙</span> Retirer OP
            </button>
        </div>
    </div>
</div>

<label for="admin-reason" style="display:block;margin-top:15px;">
    Raison du kick / ban (facultatif)
</label>

<input id="admin-reason" type="text"
    maxlength="100" placeholder="Raison...">

<div style="margin-top:15px;">
    <label for="admin-offline-player">
        Joueur hors ligne (pardon)
    </label>

    <div style="display:flex;gap:8px;flex-wrap:wrap;">
        <input id="admin-offline-player" type="text"
            maxlength="16" placeholder="Pseudo Minecraft">

        <button type="button" data-admin-command="pardon">
            Pardon
        </button>
    </div>
</div>

                    <hr style="border-color:#203653;margin:18px 0;">

                    <h3>Option Vanish</h3>

                    <label style="display:flex;align-items:center;gap:10px;">
                        <input type="checkbox" id="vanish-option" style="width:auto;">
                        Activer l'option Vanish
                    </label>

                    <div id="vanish-controls" style="display:none;margin-top:15px;">
                        <p id="vanish-status">Vérification de Vanishmod...</p>

                        <div id="vanish-installed" style="display:none;">
                            <label for="vanish-player">Joueur à rendre invisible</label>

                            <input
                                id="vanish-player"
                                type="text"
                                maxlength="16"
                                placeholder="Pseudo Minecraft"
                            >

                            <button type="button" data-action="toggle-vanish">
                                Activer / Désactiver Vanish
                            </button>
                        </div>

                        <button
                            type="button"
                            id="vanish-get-plugin"
                            data-action="get-vanish-plugin"
                            style="display:none;"
                        >
                            Get the plugin
                        </button>
                    </div>

                    <p id="admin-message" style="margin:12px 0 0;"></p>
                </div>

                <div class="console-panel">

                    <div class="console-header">
                        <div class="console-header-left">
                            <span class="terminal-icon">></span>
                            <div>
                                <strong>BREBREHOST TERMINAL</strong>
                                <small>Console Minecraft</small>
                            </div>
                        </div>

                        <span class="console-indicator" id="console-indicator">
                            ● CONNECTING
                        </span>
                    </div>

                    <div class="console-output" id="console-output">
                        <p class="console-system">
                            BrebreHost Terminal initialisé.
                        </p>
                        <p class="console-system">
                            Connexion au serveur...
                        </p>
                    </div>

                    <form id="console-form" class="console-input-area">
                        <span class="command-symbol">></span>

                        <input
                            type="text"
                            id="console-command"
                            placeholder="Entrez une commande Minecraft..."
                            autocomplete="off"
                        >

                        <button type="submit">Envoyer</button>
                    </form>

                </div>

                <div class="console-footer">
                    <span>BrebreHost Console</span>
                    <span>${escapeHTML(getServerSoftware(selected))}</span>
                </div>

            </div>
        `;

        const vanishOption = document.querySelector("#vanish-option");
        const vanishControls = document.querySelector("#vanish-controls");

        const vanishEnabled =
            localStorage.getItem("brebrehost_vanish_enabled") === "true";

        if (vanishOption) vanishOption.checked = vanishEnabled;

        if (vanishControls) {
            vanishControls.style.display = vanishEnabled ? "block" : "none";
        }

        refreshConsole();
        refreshAdminPlayers();
        refreshVanishStatus();
        startConsoleRefresh();
    }

    async function refreshConsole() {
        if (consoleRequestInProgress) return;

        const select = document.querySelector("#console-server");
        const output = document.querySelector("#console-output");
        const indicator = document.querySelector("#console-indicator");

        if (!select || !output) return;

        const id = select.value;
        const server = servers.find(item => item.id === id);

        if (!server) return;

        consoleRequestInProgress = true;

        try {
            const data = await apiRequest(
                `/servers/${encodeURIComponent(id)}/logs`
            );

            if (
                !document.querySelector("#console-output") ||
                document.querySelector("#console-server")?.value !== id
            ) {
                return;
            }

            output.textContent = "";

            (Array.isArray(data.logs) ? data.logs : []).forEach(message => {
                const line = document.createElement("p");
                line.textContent = String(message);
                output.appendChild(line);
            });

            if (!data.logs?.length) {
                const line = document.createElement("p");
                line.className = "console-system";
                line.textContent = server.online
                    ? "En attente des messages du serveur..."
                    : "Le serveur est arrêté.";

                output.appendChild(line);
            }

            output.scrollTop = output.scrollHeight;

            if (indicator) {
                indicator.textContent = server.online
                    ? "● CONNECTED"
                    : "● OFFLINE";
            }

        } catch (error) {
            if (indicator) indicator.textContent = "● ERROR";
            console.error("Erreur console :", error);
        } finally {
            consoleRequestInProgress = false;
        }
    }

    async function refreshAdminPlayers() {
        if (playersRequestInProgress) return;

        const select = document.querySelector("#console-server");
        const list = document.querySelector("#admin-player-list");
        const count = document.querySelector("#admin-player-count");
        const playerSelect = document.querySelector("#admin-player");

        if (!select || !list || !count || !playerSelect) return;

        const id = select.value;

        if (!id) return;

        playersRequestInProgress = true;

        try {
            const data = await apiRequest(
                `/servers/${encodeURIComponent(id)}/players`
            );

            if (document.querySelector("#console-server")?.value !== id) {
                return;
            }

            const players = Array.isArray(data.players)
                ? data.players
                : [];

            const previousSelection = playerSelect.value;

            const names = players
                .map(getPlayerName)
                .filter(name => /^[A-Za-z0-9_]{1,16}$/.test(name));

            count.textContent = `${names.length} joueur(s) connecté(s)`;

            list.innerHTML = names.length
                ? names.map(name => `
                    <p>${escapeHTML(name)}</p>
                `).join("")
                : "<p>Aucun joueur connecté.</p>";

            playerSelect.innerHTML =
                '<option value="">Choisir un joueur connecté</option>' +
                names.map(name => `
                    <option value="${escapeHTML(name)}">
                        ${escapeHTML(name)}
                    </option>
                `).join("");

            if (names.includes(previousSelection)) {
                playerSelect.value = previousSelection;
            }

        } catch (error) {
            count.textContent = "Indisponible";
            list.textContent = error.message;
        } finally {
            playersRequestInProgress = false;
        }
    }

    function startConsoleRefresh() {
        clearInterval(consoleTimer);

        consoleTimer = setInterval(async () => {
            if (currentPage !== "Console") return;

            try {
                await refreshServers();

                await Promise.all([
                    refreshConsole(),
                    refreshAdminPlayers(),
                    refreshVanishStatus()
                ]);

            } catch (error) {
                const indicator = document.querySelector("#console-indicator");

                if (indicator) {
                    indicator.textContent = "● BACKEND ERROR";
                }

                console.error("Actualisation console :", error);
            }
        }, 2000);
    }

    async function refreshVanishStatus() {
        const select = document.querySelector("#console-server");
        const status = document.querySelector("#vanish-status");
        const installedPanel = document.querySelector("#vanish-installed");
        const getButton = document.querySelector("#vanish-get-plugin");

        if (!select || !status) return;

        try {
            const data = await apiRequest(
                `/servers/${encodeURIComponent(select.value)}/vanish-status`
            );

            if (data.installed) {
                status.textContent = "Vanishmod est installé.";
                status.style.color = "#36D399";

                if (installedPanel) installedPanel.style.display = "block";
                if (getButton) getButton.style.display = "none";

            } else {
                status.textContent = "Vanishmod n'est pas installé.";
                status.style.color = "#FBBF24";

                if (installedPanel) installedPanel.style.display = "none";
                if (getButton) getButton.style.display = "inline-block";
            }

        } catch (error) {
            status.textContent = "Impossible de vérifier Vanishmod.";
            console.error("Vanish :", error);
        }
    }

    // =====================================================
    // COMMANDES ADMINISTRATION
    // =====================================================

    async function executeAdminCommand(button) {
        const select = document.querySelector("#console-server");
        const playerSelect = document.querySelector("#admin-player");
        const reasonInput = document.querySelector("#admin-reason");
        const offlineInput = document.querySelector("#admin-offline-player");
        const message = document.querySelector("#admin-message");

        const id = select?.value;
        const server = servers.find(item => item.id === id);

        if (!server?.online) {
            showError("Le serveur doit être démarré.");
            return;
        }

        const action = button.dataset.adminCommand;

        const player = action === "pardon"
            ? offlineInput?.value.trim()
            : playerSelect?.value.trim();

        if (!player || !/^[A-Za-z0-9_]{1,16}$/.test(player)) {
            showError(
                action === "pardon"
                    ? "Entre un pseudo Minecraft valide."
                    : "Sélectionne un joueur connecté."
            );
            return;
        }

        let command = "";

        if (action === "gamemode") {
            const mode = button.dataset.mode;

            if (!["survival", "creative", "adventure", "spectator"].includes(mode)) {
                showError("Mode de jeu invalide.");
                return;
            }

            command = `gamemode ${mode} ${player}`;

        } else if (action === "kill") {
            if (!confirm(`Confirmer la commande kill sur ${player} ?`)) return;

            command = `kill ${player}`;

        } else if (action === "kick" || action === "ban") {
            const reason = reasonInput?.value.trim() || "Action d'administration";

            if (action === "ban" && !confirm(`Confirmer le bannissement de ${player} ?`)) {
                return;
            }

            command = `${action} ${player} ${JSON.stringify(reason)}`;

        } else if (["op", "deop", "pardon"].includes(action)) {
            command = `${action} ${player}`;
        }

        if (!command) return;

        button.disabled = true;

        try {
            await apiRequest(
                `/servers/${encodeURIComponent(id)}/command`,
                {
                    method: "POST",
                    body: JSON.stringify({ command })
                }
            );

            if (message) {
                message.textContent = `Commande envoyée : ${command}`;
                message.style.color = "#36D399";
            }

            await refreshConsole();
            await refreshAdminPlayers();

        } catch (error) {
            showError(error.message);
        } finally {
            button.disabled = false;
        }
    }

    // =====================================================
    // MODRINTH
    // =====================================================

    function getSelectedModServer() {
        const select = document.querySelector("#mods-server");

        if (select) {
            return servers.find(server => server.id === select.value);
        }

        return getSelectedServer();
    }

    async function renderMods() {
        const javaServers = servers.filter(
            server => !isBedrockServer(server)
        );

        if (javaServers.length === 0) {
            pageContent.innerHTML = `
                <div class="welcome-card">
                    <h2>Aucun serveur Java disponible</h2>
                    <p>
                        Modrinth et les mods Forge sont disponibles
                        uniquement pour tes serveurs Minecraft Java compatibles.
                    </p>
                    <p>
                        Crée un serveur Java pour pouvoir installer des mods.
                    </p>
                </div>
            `;
            return;
        }

        const savedId = localStorage.getItem(
            "brebrehost_selected_server"
        );

        const selected =
            javaServers.find(server => server.id === savedId) ||
            javaServers[0];

        localStorage.setItem(
            "brebrehost_selected_server",
            selected.id
        );

        pageContent.innerHTML = `
            <div class="mods-page">

                <div class="mods-header">
                    <div>
                        <h2>Modrinth Marketplace</h2>
                        <p>Recherche et installation de mods Minecraft.</p>
                    </div>

                    <span class="mods-badge">FORGE 1.20.1</span>
                </div>

                <div class="mods-panel">
                    <label for="mods-server">Serveur sélectionné</label>

                    <select id="mods-server">
                        ${javaServers.map(server => `
                            <option
                                value="${escapeHTML(server.id)}"
                                ${server.id === selected.id ? "selected" : ""}>
                                ${escapeHTML(server.name)}
                                (${server.online ? "Online" : "Offline"})
                            </option>
                        `).join("")}
                    </select>

                    <p id="mods-server-status">
                        ${selected.online
                            ? "Arrête le serveur avant d'installer ou supprimer des mods."
                            : "Serveur arrêté : installation et suppression disponibles."}
                    </p>
                </div>

                <div class="mods-panel">
                    <h3>Rechercher des mods</h3>

                    <form id="mods-search-form" class="mods-search-form">
                        <input
                            id="mods-search-input"
                            type="search"
                            placeholder="Exemple : JEI, JourneyMap, Create..."
                            required
                        >

                        <button type="submit">Rechercher</button>
                    </form>

                    <div id="mods-results">
                        <p class="empty-message">
                            Recherche un mod pour commencer.
                        </p>
                    </div>
                </div>

                <div class="mods-panel">
                    <h3>Mods installés</h3>

                    <div id="installed-mods">
                        <p>Chargement des mods...</p>
                    </div>
                </div>

            </div>
        `;

        await refreshInstalledMods();
    }

    async function refreshInstalledMods() {
        const container = document.querySelector("#installed-mods");
        const select = document.querySelector("#mods-server");

        if (!container || !select) return;

        const id = select.value;

        try {
            const data = await apiRequest(
                `/servers/${encodeURIComponent(id)}/mods`
            );

            if (document.querySelector("#mods-server")?.value !== id) {
                return;
            }

            const mods = Array.isArray(data.mods) ? data.mods : [];

            if (mods.length === 0) {
                container.innerHTML = `
                    <p class="empty-message">
                        Aucun mod installé sur ce serveur.
                    </p>
                `;
                return;
            }

            const server = servers.find(item => item.id === id);

            container.innerHTML = mods.map(mod => {
                const filename = mod.filename || mod.name || mod.file || "";

                return `
                    <div class="installed-mod">
                        <div>
                            <strong>${escapeHTML(filename)}</strong>
                            <small>
                                ${((Number(mod.size) || 0) / 1024 / 1024).toFixed(2)} MB
                            </small>
                        </div>

                        <button
                            type="button"
                            data-action="remove-mod"
                            data-filename="${escapeHTML(filename)}"
                            ${server?.online ? "disabled" : ""}>
                            Supprimer
                        </button>
                    </div>
                `;
            }).join("");

        } catch (error) {
            container.innerHTML = `
                <p class="error-message">
                    ${escapeHTML(error.message)}
                </p>
            `;
        }
    }

    async function searchMods(query) {
        const container = document.querySelector("#mods-results");

        if (!container) return;

        container.innerHTML = `<p>Recherche sur Modrinth...</p>`;

        try {
            const data = await apiRequest(
                `/mods/search?q=${encodeURIComponent(query)}`
            );

            modSearchResults = data.mods || data.hits || data.results || [];

            if (modSearchResults.length === 0) {
                container.innerHTML = `
                    <p class="empty-message">Aucun mod trouvé.</p>
                `;
                return;
            }

            container.innerHTML = modSearchResults.map((mod, index) => {
                const projectId = mod.projectId || mod.id;
                const title = mod.title || mod.name || mod.slug || "Mod sans nom";
                const modDescription = mod.description || "Aucune description disponible.";
                const icon = mod.iconUrl || mod.icon_url || mod.icon || "";

                return `
                    <div class="mod-result">

                        <div class="mod-result-info">

                            ${icon && String(icon).startsWith("https://")
                                ? `<img src="${escapeHTML(icon)}" alt="" class="mod-icon">`
                                : `<div class="mod-icon-placeholder">M</div>`
                            }

                            <div>
                                <strong>${escapeHTML(title)}</strong>
                                <p>${escapeHTML(modDescription)}</p>
                                <small>
                                    ${Number(mod.downloads || 0).toLocaleString("fr-FR")}
                                    téléchargements
                                </small>
                            </div>

                        </div>

                        <button
                            type="button"
                            data-action="load-mod-versions"
                            data-project-id="${escapeHTML(projectId)}"
                            data-index="${index}">
                            Choisir une version
                        </button>

                        <div class="mod-version-area" id="mod-versions-${index}"></div>

                    </div>
                `;
            }).join("");

        } catch (error) {
            container.innerHTML = `
                <p class="error-message">
                    Erreur Modrinth : ${escapeHTML(error.message)}
                </p>
            `;
        }
    }

    async function loadModVersions(projectId, index) {
        const container = document.querySelector(`#mod-versions-${index}`);

        if (!container) return;

        container.innerHTML = `<p>Chargement des versions compatibles...</p>`;

        try {
            const data = await apiRequest(
                `/mods/${encodeURIComponent(projectId)}/versions`
            );

            const versions = Array.isArray(data.versions)
                ? data.versions
                : [];

            if (versions.length === 0) {
                container.innerHTML = `
                    <p class="error-message">
                        Aucune version compatible Forge 1.20.1 trouvée.
                    </p>
                `;
                return;
            }

            container.innerHTML = `
                <label for="mod-version-${index}">Version du mod</label>

                <select id="mod-version-${index}">
                    ${versions.map(version => `
                        <option value="${escapeHTML(version.id)}">
                            ${escapeHTML(
                                version.name ||
                                version.versionNumber ||
                                version.id
                            )}
                        </option>
                    `).join("")}
                </select>

                <button
                    type="button"
                    data-action="install-mod"
                    data-project-id="${escapeHTML(projectId)}"
                    data-index="${index}">
                    Installer ce mod
                </button>
            `;

        } catch (error) {
            container.innerHTML = `
                <p class="error-message">
                    ${escapeHTML(error.message)}
                </p>
            `;
        }
    }

    async function installMod(button) {
        const selected = getSelectedModServer();

        if (!selected) return;

        if (isBedrockServer(selected)) {
            showError("Les mods Forge ne sont pas compatibles avec Bedrock.");
            return;
        }

        if (selected.online) {
            showError("Arrête le serveur avant d'installer un mod.");
            return;
        }

        const index = button.dataset.index;
        const versionSelect = document.querySelector(`#mod-version-${index}`);

        if (!versionSelect) {
            showError("Sélectionne d'abord une version du mod.");
            return;
        }

        button.disabled = true;
        button.textContent = "Installation...";

        try {
            await apiRequest(
                `/servers/${encodeURIComponent(selected.id)}/mods`,
                {
                    method: "POST",
                    body: JSON.stringify({
                        projectId: button.dataset.projectId,
                        versionId: versionSelect.value
                    })
                }
            );

            await refreshInstalledMods();

            button.textContent = "Installé";
            showError("Mod installé avec succès !");

        } catch (error) {
            showError("Erreur : " + error.message);

            button.disabled = false;
            button.textContent = "Installer ce mod";
        }
    }

    async function removeMod(button) {
        const selected = getSelectedModServer();

        if (!selected) return;

        if (selected.online) {
            showError("Arrête le serveur avant de supprimer un mod.");
            return;
        }

        const filename = button.dataset.filename;

        if (!filename) {
            showError("Nom de fichier invalide.");
            return;
        }

        if (!confirm(`Supprimer le mod "${filename}" ?`)) return;

        button.disabled = true;

        try {
            await apiRequest(
                `/servers/${encodeURIComponent(selected.id)}/mods/${encodeURIComponent(filename)}`,
                { method: "DELETE" }
            );

            await refreshInstalledMods();
            showError("Mod supprimé avec succès !");

        } catch (error) {
            showError(error.message);
            button.disabled = false;
        }
    }

    // =====================================================
    // GUIDE
    // =====================================================

    function renderHelp() {
        pageContent.innerHTML = `
            <div class="help-page">

                <div class="help-header">
                    <div>
                        <span class="help-eyebrow">CENTRE D'ASSISTANCE</span>
                        <h2>Guide d'utilisation</h2>
                        <p>
                            Tout ce qu'il faut savoir pour créer et gérer
                            ton serveur Minecraft avec BrebreHost.
                        </p>
                    </div>

                    <div class="help-header-icon">?</div>
                </div>

                <div class="help-welcome">
                    <div class="help-welcome-icon">✦</div>
                    <div>
                        <h3>Bienvenue sur BrebreHost</h3>
                        <p>
                            Ce guide t'accompagne de la création de ton premier
                            serveur jusqu'à l'installation de tes mods.
                        </p>
                    </div>
                </div>

                <div class="help-section-title">
                    <h3>PREMIERS PAS</h3>
                    <span>01 — 03</span>
                </div>

                <div class="help-grid">

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">01</span>
                            <span class="help-tag">CONFIGURATION</span>
                        </div>

                        <h3>Créer un serveur</h3>
                        <p>Commence par créer ton premier serveur Minecraft.</p>

                        <ol>
                            <li>Ouvre la rubrique <strong>Servers</strong>.</li>
                            <li>Clique sur <strong>Create Server</strong>.</li>
                            <li>Choisis le nom de ton serveur.</li>
                            <li>Choisis Java ou Bedrock.</li>
                            <li>Valide la création.</li>
                        </ol>
                    </div>

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">02</span>
                            <span class="help-tag">OBLIGATOIRE</span>
                        </div>

                        <h3>Accepter la EULA</h3>
                        <p>
                            Minecraft Java nécessite l'acceptation
                            de son contrat d'utilisation.
                        </p>

                        <ol>
                            <li>Lis les conditions de la EULA officielle.</li>
                            <li>Coche la case d'acceptation pour Java.</li>
                            <li>BrebreHost enregistre cette acceptation.</li>
                        </ol>

                        <div class="help-notice">
                            <strong>À savoir</strong>
                            <p>Cette case concerne la création d'un serveur Java.</p>
                        </div>
                    </div>

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">03</span>
                            <span class="help-tag">DÉMARRAGE</span>
                        </div>

                        <h3>Démarrer ton serveur</h3>
                        <p>BrebreHost permet de démarrer ton serveur depuis son interface.</p>

                        <ol>
                            <li>Ouvre la rubrique <strong>Servers</strong>.</li>
                            <li>Repère le serveur à démarrer.</li>
                            <li>Clique sur <strong>Start</strong>.</li>
                            <li>Attends que son statut passe à <strong>Online</strong>.</li>
                            <li>Ouvre la console pour suivre son démarrage.</li>
                        </ol>
                    </div>

                </div>

                <div class="help-section-title">
                    <h3>GESTION DU SERVEUR</h3>
                    <span>04 — 06</span>
                </div>

                <div class="help-grid">

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">04</span>
                            <span class="help-tag">CONTRÔLE</span>
                        </div>

                        <h3>Démarrer et arrêter</h3>

                        <ol>
                            <li>Sélectionne ton serveur.</li>
                            <li>Clique sur <strong>Start</strong> pour le démarrer.</li>
                            <li>Clique sur <strong>Stop</strong> pour l'arrêter.</li>
                            <li>Attends la confirmation de son arrêt.</li>
                        </ol>
                    </div>

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">05</span>
                            <span class="help-tag">CONSOLE</span>
                        </div>

                        <h3>Utiliser la console</h3>
                        <p>La console permet de suivre l'activité et d'envoyer des commandes Minecraft.</p>

                        <ol>
                            <li>Ouvre la rubrique <strong>Console</strong>.</li>
                            <li>Sélectionne ton serveur.</li>
                            <li>Consulte les messages.</li>
                            <li>Saisis une commande.</li>
                        </ol>

                        <div class="help-code">
                            <span>QUELQUES COMMANDES</span>
                            <code>help</code>
                            <code>list</code>
                            <code>time set day</code>
                        </div>
                    </div>

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">06</span>
                            <span class="help-tag">MODRINTH</span>
                        </div>

                        <h3>Installer des mods</h3>
                        <p>Ajoute de nouveaux contenus à ton serveur grâce à Modrinth.</p>

                        <ol>
                            <li>Arrête ton serveur Java.</li>
                            <li>Ouvre la rubrique <strong>Mods</strong>.</li>
                            <li>Sélectionne ton serveur.</li>
                            <li>Recherche le mod souhaité.</li>
                            <li>Choisis une version compatible.</li>
                            <li>Clique sur <strong>Installer</strong>.</li>
                        </ol>

                        <div class="help-notice">
                            <strong>Compatibilité</strong>
                            <p>Les mods Forge ne sont pas compatibles avec les serveurs Bedrock.</p>
                        </div>
                    </div>

                </div>

                <div class="help-section-title">
                    <h3>CONNEXION ET BONNES PRATIQUES</h3>
                    <span>07 — 09</span>
                </div>

                <div class="help-grid">

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">07</span>
                            <span class="help-tag">MULTIJOUEUR</span>
                        </div>

                        <h3>Rejoindre ton serveur</h3>

                        <p>Pour Minecraft Java :</p>

                        <ol>
                            <li>Lance Minecraft avec la bonne version.</li>
                            <li>Ouvre <strong>Multijoueur</strong>.</li>
                            <li>Clique sur <strong>Connexion directe</strong>.</li>
                            <li>Entre l'adresse du serveur.</li>
                        </ol>

                        <div class="help-code">
                            <span>JAVA LOCAL</span>
                            <code>localhost:25565</code>
                        </div>

                        <div class="help-code">
                            <span>BEDROCK LOCAL</span>
                            <code>localhost:19132</code>
                        </div>
                    </div>

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">08</span>
                            <span class="help-tag">SURVEILLANCE</span>
                        </div>

                        <h3>Comprendre les statuts</h3>

                        <div class="help-status-list">
                            <div>
                                <span class="help-status-dot online"></span>
                                <div>
                                    <strong>Online</strong>
                                    <p>Le serveur est démarré.</p>
                                </div>
                            </div>

                            <div>
                                <span class="help-status-dot offline"></span>
                                <div>
                                    <strong>Offline</strong>
                                    <p>Le serveur est arrêté.</p>
                                </div>
                            </div>

                            <div>
                                <span class="help-status-dot warning"></span>
                                <div>
                                    <strong>Console</strong>
                                    <p>Affiche les événements du serveur.</p>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div class="help-card">
                        <div class="help-card-top">
                            <span class="help-number">09</span>
                            <span class="help-tag">SÉCURITÉ</span>
                        </div>

                        <h3>Conseils importants</h3>

                        <ul>
                            <li>Arrête ton serveur avant de modifier ses fichiers.</li>
                            <li>Effectue régulièrement des sauvegardes.</li>
                            <li>Vérifie toujours la compatibilité des mods.</li>
                            <li>Garde le terminal Node.js ouvert.</li>
                            <li>Ne partage jamais tes informations privées.</li>
                        </ul>
                    </div>

                </div>

                <div class="help-footer">
                    <div>
                        <span class="help-footer-icon">✦</span>
                        <div>
                            <h3>Besoin d'aide ?</h3>
                            <p>Consulte les différentes sections de BrebreHost pour gérer ton serveur.</p>
                        </div>
                    </div>

                    <span class="help-footer-version">BREBREHOST</span>
                </div>

            </div>
        `;
    }

    // =====================================================
    // NAVIGATION
    // =====================================================

    async function showPage(page) {
        if (!pages[page]) return;

        currentPage = page;

        clearInterval(consoleTimer);
        clearInterval(dashboardTimer);

        consoleRequestInProgress = false;
        playersRequestInProgress = false;

        localStorage.setItem("brebrehost_current_page", page);

        if (topbarTitle) topbarTitle.textContent = page;
        if (heading) heading.textContent = page;
        if (description) description.textContent = pages[page];

        links.forEach(link => {
            const label = link.textContent.trim();
            const normalized = label === "Guide"
                ? "Mode d'emploi"
                : label;

            link.classList.toggle("active", normalized === page);
        });

        try {
            await refreshServers();
        } catch (error) {
            pageContent.innerHTML = `
                <div class="welcome-card">
                    <h2>Backend non connecté</h2>
                    <p>${escapeHTML(error.message)}</p>
                    <p>Vérifie que le terminal Node.js est toujours ouvert.</p>
                </div>
            `;
            return;
        }

        if (page === "Dashboard") {
            renderDashboard();
            await refreshDashboardStats();
            startDashboardRefresh();

        } else if (page === "Servers") {
            renderServers();

        } else if (page === "Console") {
            renderConsole();

        } else if (page === "Mods") {
            await renderMods();

        } else if (page === "Mode d'emploi") {
            renderHelp();

        } else {
            pageContent.innerHTML = `
                <div class="welcome-card">
                    <h2>${escapeHTML(page)}</h2>
                    <p>This section is under development.</p>
                </div>
            `;
        }
    }

    links.forEach(link => {
        link.addEventListener("click", event => {
            event.preventDefault();

            const label = link.textContent.trim();

            const aliases = {
                "Guide": "Mode d'emploi",
                "Mode d'emploi": "Mode d'emploi"
            };

            showPage(aliases[label] || label);
        });
    });

    // =====================================================
    // ACTIONS DES BOUTONS
    // =====================================================

    pageContent.addEventListener("click", async event => {
        const button = event.target.closest("button");

        if (!button || button.disabled) return;

        // Administration
        if (button.hasAttribute("data-admin-command")) {
            await executeAdminCommand(button);
            return;
        }

        const action = button.dataset.action;

        // Actualiser les joueurs
        if (action === "refresh-players") {
            await refreshAdminPlayers();
            return;
        }

        // Obtenir Vanishmod
        if (action === "get-vanish-plugin") {
            window.open(
                "https://modrinth.com/project/MihN2cw5",
                "_blank",
                "noopener,noreferrer"
            );
            return;
        }

        // Commande Vanish
        if (action === "toggle-vanish") {
            const playerInput = document.querySelector("#vanish-player");
            const select = document.querySelector("#console-server");
            const player = playerInput?.value.trim();

            if (!player || !/^[A-Za-z0-9_]{1,16}$/.test(player)) {
                showError("Entre un pseudo Minecraft valide.");
                return;
            }

            const server = servers.find(item => item.id === select?.value);

            if (!server?.online) {
                showError("Le serveur doit être démarré.");
                return;
            }

            button.disabled = true;

            try {
                await apiRequest(
                    `/servers/${encodeURIComponent(select.value)}/command`,
                    {
                        method: "POST",
                        body: JSON.stringify({
                            command: `v toggle ${player}`
                        })
                    }
                );

                showError(`Commande Vanish envoyée pour ${player}.`);
                await refreshConsole();

            } catch (error) {
                showError(error.message);
            } finally {
                button.disabled = false;
            }

            return;
        }

        // Modrinth : versions
        if (action === "load-mod-versions") {
            await loadModVersions(
                button.dataset.projectId,
                button.dataset.index
            );
            return;
        }

        // Modrinth : installer
        if (action === "install-mod") {
            await installMod(button);
            return;
        }

        // Modrinth : supprimer
        if (action === "remove-mod") {
            await removeMod(button);
            return;
        }

        // Création serveur
        if (button.id === "create-server") {
            showCreateForm();
            return;
        }

        // Annuler création
        if (button.id === "cancel-create") {
            const container = document.querySelector("#create-form-container");

            if (container) container.innerHTML = "";

            return;
        }

        const id = button.dataset.id;

        if (!action || !id) return;

        // Gérer serveur
        if (action === "manage") {
            localStorage.setItem(
                "brebrehost_selected_server",
                id
            );

            await showPage("Console");
            return;
        }

        // Supprimer serveur
        if (action === "delete") {
            const target = servers.find(server => server.id === id);

            if (!target) return;

            if (target.online) {
                showError("Arrête le serveur avant de le supprimer.");
                return;
            }

            const confirmed = confirm(
                `Supprimer définitivement "${target.name}" ?\n\nTous les fichiers et le monde seront supprimés.`
            );

            if (!confirmed) return;

            button.disabled = true;

            try {
                await apiRequest(
                    `/servers/${encodeURIComponent(id)}`,
                    { method: "DELETE" }
                );

                await refreshServers();

                if (
                    localStorage.getItem("brebrehost_selected_server") === id
                ) {
                    localStorage.removeItem("brebrehost_selected_server");
                }

                if (currentPage === "Servers") renderServers();

                if (currentPage === "Dashboard") {
                    await refreshDashboardStats();
                }

                if (currentPage === "Mods") {
                    await renderMods();
                }

                if (currentPage === "Console") {
                    renderConsole();
                }

                showError("Serveur supprimé avec succès !");

            } catch (error) {
                showError(error.message);
                button.disabled = false;
            }

            return;
        }

        // Démarrer / arrêter serveur
        if (action === "start" || action === "stop") {
            button.disabled = true;

            try {
                await apiRequest(
                    `/servers/${encodeURIComponent(id)}/${action}`,
                    { method: "POST" }
                );

                await refreshServers();

                if (currentPage === "Servers") renderServers();

                if (currentPage === "Dashboard") {
                    await refreshDashboardStats();
                }

                if (currentPage === "Console") {
                    renderConsole();
                }

                if (currentPage === "Mods") {
                    await renderMods();
                }

            } catch (error) {
                showError(error.message);
                button.disabled = false;
            }
        }
    });

    // =====================================================
    // CHANGEMENT DE VALEURS
    // =====================================================

    pageContent.addEventListener("change", async event => {
        const target = event.target;

        // Option Vanish
        if (target.id === "vanish-option") {
            const enabled = target.checked;

            localStorage.setItem(
                "brebrehost_vanish_enabled",
                String(enabled)
            );

            const controls = document.querySelector("#vanish-controls");

            if (controls) {
                controls.style.display = enabled ? "block" : "none";
            }

            if (enabled) {
                await refreshVanishStatus();
            }

            return;
        }

        // Serveur console
        if (target.id === "console-server") {
            localStorage.setItem(
                "brebrehost_selected_server",
                target.value
            );

            const server = servers.find(item => item.id === target.value);

            const name = document.querySelector("#console-server-name");
            const status = document.querySelector("#console-server-status");
            const software = document.querySelector("#console-server-software");

            if (server) {
                if (name) name.textContent = server.name;

                if (software) {
                    software.textContent = getServerSoftware(server);
                }

                if (status) {
                    status.textContent = server.online
                        ? "● Online"
                        : "● Offline";

                    status.className = server.online
                        ? "status-online"
                        : "status-offline";
                }
            }

            await Promise.all([
                refreshConsole(),
                refreshAdminPlayers(),
                refreshVanishStatus()
            ]);

            return;
        }

        // Serveur Modrinth
        if (target.id === "mods-server") {
            localStorage.setItem(
                "brebrehost_selected_server",
                target.value
            );

            const server = servers.find(item => item.id === target.value);
            const status = document.querySelector("#mods-server-status");

            if (status && server) {
                status.textContent = server.online
                    ? "Arrête le serveur avant d'installer ou supprimer des mods."
                    : "Serveur arrêté : installation et suppression disponibles.";
            }

            await refreshInstalledMods();
        }
    });

    // =====================================================
    // FORMULAIRES
    // =====================================================

    pageContent.addEventListener("submit", async event => {
        event.preventDefault();

        // Recherche Modrinth
        if (event.target.id === "mods-search-form") {
            const input = document.querySelector("#mods-search-input");
            const query = input?.value.trim();

            if (query) {
                await searchMods(query);
            }

            return;
        }

        // Commande console
        if (event.target.id === "console-form") {
            const input = document.querySelector("#console-command");
            const select = document.querySelector("#console-server");

            const command = input?.value.trim();

            if (!command || !select) return;

            const server = servers.find(item => item.id === select.value);

            if (!server?.online) {
                showError("Le serveur doit être démarré pour envoyer une commande.");
                return;
            }

            const submitButton = event.target.querySelector(
                'button[type="submit"]'
            );

            if (submitButton) submitButton.disabled = true;

            try {
                await apiRequest(
                    `/servers/${encodeURIComponent(select.value)}/command`,
                    {
                        method: "POST",
                        body: JSON.stringify({ command })
                    }
                );

                input.value = "";
                input.focus();

                await refreshConsole();

            } catch (error) {
                showError(error.message);
            } finally {
                if (submitButton) submitButton.disabled = false;
            }

            return;
        }

        // Création Java / Bedrock
        if (event.target.id === "server-form") {
            const form = event.target;

            const nameInput = form.querySelector("#server-name");
            const editionSelect = form.querySelector("#server-edition");
            const eulaCheckbox = form.querySelector("#eula-accept");
            const message = form.querySelector("#creation-message");
            const submitButton = form.querySelector('button[type="submit"]');

            const name = nameInput.value.trim();
            const edition = editionSelect.value;
            const isJava = edition === "java";

            if (!name) {
                setMessage(message, "Entre un nom pour ton serveur.", "#F87171");
                return;
            }

            if (isJava && !eulaCheckbox.checked) {
                setMessage(message, "Tu dois lire et accepter la EULA.", "#F87171");
                return;
            }

            submitButton.disabled = true;
            submitButton.textContent = isJava
                ? "Installation Forge..."
                : "Installation Bedrock...";

            setMessage(message, "Création en cours...", "#21D4FD");

            try {
                const created = await apiRequest("/servers", {
                    method: "POST",
                    body: JSON.stringify({
                        name,
                        edition
                    })
                });

                if (!created.id) {
                    throw new Error(
                        "Le backend n'a pas renvoyé l'identifiant du serveur."
                    );
                }

                if (isJava) {
                    await apiRequest(
                        `/servers/${encodeURIComponent(created.id)}/eula`,
                        {
                            method: "POST",
                            body: JSON.stringify({
                                accepted: true
                            })
                        }
                    );
                }

                await refreshServers();

                localStorage.setItem(
                    "brebrehost_selected_server",
                    created.id
                );

                const createdServer = servers.find(
                    server => server.id === created.id
                );

                const address = createdServer
                    ? getServerAddress(createdServer)
                    : isJava
                        ? "localhost:25565"
                        : "localhost:19132";

                renderServers();

                showError(
                    "Serveur créé avec succès !\n\n" +
                    "Nom : " + name +
                    "\nÉdition : " + (isJava ? "Java" : "Bedrock") +
                    "\nAdresse locale : " + address
                );

            } catch (error) {
                setMessage(
                    message,
                    "Erreur : " + error.message,
                    "#F87171"
                );

                submitButton.disabled = false;
                submitButton.textContent = "Réessayer";
            }
        }
    });

    // =====================================================
    // DÉMARRAGE
    // =====================================================

    const savedPage = localStorage.getItem(
        "brebrehost_current_page"
    );

    showPage(
        pages[savedPage]
            ? savedPage
            : "Dashboard"
    );
});
