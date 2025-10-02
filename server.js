const express = require('express');
const http = require('http');
const socketIO = require('socket.io');
const app = express();
const server = http.createServer(app);
const io = socketIO(server);

// Serve static files
app.use(express.static('public'));

// Game state
const games = new Map();
const waitingPlayers = [];
let gameIdCounter = 0;

const MOWER_STATS = {
    starter: {
        offsets: [[0, 0]],
        maxSpeed: 18,
        scorePerTile: 1
    },
    twinblade: {
        offsets: [[0, 0], [0, -1]],
        maxSpeed: 19,
        scorePerTile: 1
    },
    widecut: {
        offsets: [[0, 0], [-1, 0], [1, 0]],
        maxSpeed: 17,
        scorePerTile: 1
    },
    quadra: {
        offsets: [[0, 0], [0, -1], [1, 0], [1, -1]],
        maxSpeed: 16.5,
        scorePerTile: 1
    },
    razor: {
        offsets: [[0, 0], [-1, -1], [0, -1], [1, -1]],
        maxSpeed: 19.5,
        scorePerTile: 1
    },
    cyclone: {
        offsets: [[0, 0], [0, -1], [0, -2], [-1, -1], [1, -1], [-1, -2], [1, -2]],
        maxSpeed: 18.5,
        scorePerTile: 1
    },
    edge: {
        offsets: [[0, 0], [1, 0], [2, 0], [1, -1]],
        maxSpeed: 20,
        scorePerTile: 1
    },
    embercore: {
        offsets: [[0, 0], [0, -1], [0, 1], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]],
        maxSpeed: 16,
        scorePerTile: 1
    },
    turbine: {
        offsets: [[0, 0], [0, -1], [0, -2], [-1, 0], [1, 0], [-1, -1], [1, -1], [-1, -2], [1, -2]],
        maxSpeed: 19.2,
        scorePerTile: 1
    },
    quantum: {
        offsets: [[0, 0], [0, -1], [0, -2], [0, 1], [-1, 0], [-2, 0], [1, 0], [2, 0], [-1, -1], [1, -1], [-1, 1], [1, 1]],
        maxSpeed: 17.5,
        scorePerTile: 2
    }
};

const BOT_UPDATE_INTERVAL_MS = 1000 / 60;
const BOT_UPDATE_DELTA = BOT_UPDATE_INTERVAL_MS / 1000;

function resolveMowerId(requestedId) {
    return MOWER_STATS[requestedId] ? requestedId : 'starter';
}

class Game {
    constructor(id) {
        this.id = id;
        this.players = new Map();
        this.state = 'waiting'; // waiting, countdown, playing, finished
        this.countdownTime = 4;
        this.countdownInterval = null;
        this.gridSize = 50;
        this.lawnGrid = this.initializeLawn();
        this.gameTime = 60; // 60 seconds game
        this.gameInterval = null;
        this.bots = [];
        this.botIntervals = [];
    }

    initializeLawn() {
        const grid = [];
        for (let x = 0; x < this.gridSize; x++) {
            grid[x] = [];
            for (let z = 0; z < this.gridSize; z++) {
                grid[x][z] = { mowed: false, mowedBy: null };
            }
        }
        return grid;
    }

    addPlayer(playerId, playerData) {
        // Random starting position
        const startX = Math.random() * (this.gridSize - 10) + 5;
        const startZ = Math.random() * (this.gridSize - 10) + 5;
        const mowerId = resolveMowerId(playerData.mowerId);
        const stats = MOWER_STATS[mowerId] || MOWER_STATS.starter;
        this.players.set(playerId, {
            id: playerId,
            clientId: playerData.clientId || playerId,
            name: playerData.name,
            x: startX,
            y: 0.5,
            z: startZ,
            rotation: 0,
            color: `hsl(${Math.random() * 360}, 70%, 50%)`,
            score: 0,
            mowerId,
            lastUpdateTime: Date.now(),
            maxSpeed: stats.maxSpeed || 18
        });
    }

    addBot(name, mowerPreference) {
        const botId = `bot_${this.id}_${this.bots.length + 1}`;
        const mowerId = resolveMowerId(mowerPreference);
        const stats = MOWER_STATS[mowerId] || MOWER_STATS.starter;
        const startX = Math.random() * (this.gridSize - 10) + 5;
        const startZ = Math.random() * (this.gridSize - 10) + 5;

        const botData = {
            id: botId,
            clientId: botId,
            name,
            x: startX,
            y: 0.5,
            z: startZ,
            rotation: 0,
            color: `hsl(${Math.random() * 360}, 65%, 45%)`,
            score: 0,
            isBot: true,
            mowerId,
            lastUpdateTime: Date.now(),
            maxSpeed: stats.maxSpeed || 18
        };

        this.players.set(botId, botData);
        this.bots.push({
            id: botId,
            speed: stats.maxSpeed || 18,
            target: this.getRandomTarget(),
            wobbleTimer: 0
        });

        return botData;
    }

    getReferenceMower() {
        for (const player of this.players.values()) {
            if (!player.isBot && player.mowerId) {
                return resolveMowerId(player.mowerId);
            }
        }
        return 'starter';
    }

    getRandomTarget() {
        return {
            x: Math.random() * (this.gridSize - 4) + 2,
            z: Math.random() * (this.gridSize - 4) + 2
        };
    }

    startBots() {
        if (!this.bots.length) return;
        this.stopBots();
        this.bots.forEach(bot => {
            const interval = setInterval(() => this.updateBot(bot, BOT_UPDATE_DELTA), BOT_UPDATE_INTERVAL_MS);
            this.botIntervals.push(interval);
        });
    }

    stopBots() {
        this.botIntervals.forEach(clearInterval);
        this.botIntervals = [];
    }

    updateBot(bot, deltaSeconds) {
        if (this.state !== 'playing') return;
        const player = this.players.get(bot.id);
        if (!player) return;

        if (!bot.target) {
            bot.target = this.getRandomTarget();
        }

        // Occasionally shift target a bit to avoid robotic movement
        bot.wobbleTimer = (bot.wobbleTimer || 0) + deltaSeconds;
        if (bot.wobbleTimer >= 3) {
            bot.wobbleTimer = 0;
            bot.target = this.getRandomTarget();
        }

        const dirX = bot.target.x - player.x;
        const dirZ = bot.target.z - player.z;
        const distance = Math.sqrt(dirX * dirX + dirZ * dirZ);

        if (distance < 0.5) {
            bot.target = this.getRandomTarget();
            return;
        }

        const step = Math.min(bot.speed * deltaSeconds, distance);
        const normX = dirX / (distance || 1);
        const normZ = dirZ / (distance || 1);

        let newX = player.x + normX * step;
        let newZ = player.z + normZ * step;

        newX = Math.max(0, Math.min(this.gridSize - 0.01, newX));
        newZ = Math.max(0, Math.min(this.gridSize - 0.01, newZ));
        const rotation = Math.atan2(normX, normZ);

        const updatedPlayer = this.updatePlayerPosition(bot.id, {
            x: newX,
            y: player.y,
            z: newZ,
            rotation
        });

        if (updatedPlayer) {
            io.to(this.id).emit('playerMoved', {
                playerId: bot.id,
                position: {
                    x: updatedPlayer.x,
                    y: updatedPlayer.y,
                    z: updatedPlayer.z,
                    rotation: updatedPlayer.rotation
                }
            });
        }
    }

    getMowerOffsets(player) {
        const stats = MOWER_STATS[player.mowerId] || MOWER_STATS.starter;
        const offsets = stats.offsets || [[0, 0]];
        const rotation = player.rotation || 0;

        const forwardX = Math.round(-Math.sin(rotation));
        const forwardZ = Math.round(-Math.cos(rotation));
        const rightX = Math.round(Math.cos(rotation));
        const rightZ = Math.round(-Math.sin(rotation));

        const results = [];
        const seen = new Set();

        offsets.forEach(([right, forward]) => {
            const dx = rightX * right + forwardX * forward;
            const dz = rightZ * right + forwardZ * forward;
            const key = `${dx}:${dz}`;
            if (!seen.has(key)) {
                seen.add(key);
                results.push({ dx, dz });
            }
        });

        return results;
    }

    mowTile(player, tileX, tileZ) {
        if (tileX < 0 || tileX >= this.gridSize || tileZ < 0 || tileZ >= this.gridSize) return;

        const cell = this.lawnGrid[tileX][tileZ];
        if (!cell || cell.mowed) return;

        cell.mowed = true;
        cell.mowedBy = player.id;
        const stats = MOWER_STATS[player.mowerId] || MOWER_STATS.starter;
        const scoreGain = Number.isFinite(stats.scorePerTile) ? stats.scorePerTile : 1;
        player.score += scoreGain;

        io.to(this.id).emit('lawnMowed', {
            x: tileX,
            z: tileZ,
            playerId: player.id,
            color: player.color
        });

        io.to(this.id).emit('scoreUpdate', {
            playerId: player.id,
            score: player.score
        });
    }

    removePlayer(playerId) {
        this.players.delete(playerId);
    }

    startCountdown() {
        this.state = 'countdown';
        io.to(this.id).emit('countdown', this.countdownTime);

        this.countdownInterval = setInterval(() => {
            this.countdownTime--;

            if (this.countdownTime > 0) {
                io.to(this.id).emit('countdown', this.countdownTime);
            } else {
                clearInterval(this.countdownInterval);
                this.startGame();
            }
        }, 1000);
    }

    startGame() {
        this.state = 'playing';

        if (this.players.size === 1 && this.bots.length === 0) {
            this.addBot(getRandomBotName(), this.getReferenceMower());
        }

        io.to(this.id).emit('gameStart', {
            players: Array.from(this.players.values()),
            gridSize: this.gridSize
        });

        this.startBots();

        // Game timer
        this.gameInterval = setInterval(() => {
            this.gameTime--;
            io.to(this.id).emit('gameTime', this.gameTime);
            
            if (this.gameTime <= 0) {
                this.endGame();
            }
        }, 1000);
    }

    updatePlayerPosition(playerId, position) {
        const player = this.players.get(playerId);
        if (player && this.state === 'playing') {
            const stats = MOWER_STATS[player.mowerId] || MOWER_STATS.starter;
            const now = Date.now();
            const lastUpdate = player.lastUpdateTime ?? (now - 16);
            const rawDelta = (now - lastUpdate) / 1000;
            const deltaSeconds = Math.min(Math.max(rawDelta, 1 / 60), 0.5);
            const maxSpeed = stats.maxSpeed || player.maxSpeed || 18;
            player.maxSpeed = maxSpeed;
            const maxDistance = maxSpeed * deltaSeconds * 1.1; // allow tiny buffer for latency

            const targetX = Math.max(0, Math.min(this.gridSize, position.x));
            const targetZ = Math.max(0, Math.min(this.gridSize, position.z));
            const dx = targetX - player.x;
            const dz = targetZ - player.z;
            const distance = Math.sqrt(dx * dx + dz * dz);

            let nextX = targetX;
            let nextZ = targetZ;

            if (distance > maxDistance) {
                const scale = maxDistance / (distance || 1);
                nextX = player.x + dx * scale;
                nextZ = player.z + dz * scale;
            }

            player.x = Math.max(0, Math.min(this.gridSize, nextX));
            player.z = Math.max(0, Math.min(this.gridSize, nextZ));
            player.rotation = position.rotation;
            player.lastUpdateTime = now;

            const baseX = Math.floor(player.x);
            const baseZ = Math.floor(player.z);
            const offsets = this.getMowerOffsets(player);
            offsets.forEach(({ dx, dz }) => {
                this.mowTile(player, baseX + dx, baseZ + dz);
            });

            return player;
        }
        return null;
    }

    endGame() {
        clearInterval(this.gameInterval);
        this.stopBots();
        this.state = 'finished';

        const finalScores = Array.from(this.players.values())
            .map(player => ({
                playerId: player.id,
                playerName: player.name,
                score: player.score
            }))
            .sort((a, b) => b.score - a.score);

        io.to(this.id).emit('gameEnd', { scores: finalScores });
    }

    cleanup() {
        if (this.countdownInterval) clearInterval(this.countdownInterval);
        if (this.gameInterval) clearInterval(this.gameInterval);
        this.stopBots();
        this.bots = [];
    }
}

function getRandomBotName() {
    const names = [
        'Casey M.',
        'Riley T.',
        'Jordan L.',
        'Alex P.',
        'Taylor S.',
        'Chris J.',
        'Morgan B.'
    ];
    return names[Math.floor(Math.random() * names.length)];
}

function startSoloGameWithBot(playerSocket) {
    const index = waitingPlayers.findIndex(p => p.id === playerSocket.id);
    if (index === -1) return;

    if (playerSocket.queueTimeout) {
        clearTimeout(playerSocket.queueTimeout);
        playerSocket.queueTimeout = null;
    }

    waitingPlayers.splice(index, 1);

    const gameId = `game_${gameIdCounter++}`;
    const game = new Game(gameId);
    games.set(gameId, game);

    playerSocket.join(gameId);
    playerSocket.gameId = gameId;
    game.addPlayer(playerSocket.id, playerSocket.playerData);
    playerSocket.emit('gameFound', {
        gameId,
        playerId: playerSocket.id
    });

                    game.addBot(getRandomBotName(), game.getReferenceMower());
    game.startCountdown();

    refreshSoloTimer();
    broadcastQueueStatus();
}

function refreshSoloTimer() {
    waitingPlayers.forEach(playerSocket => {
        if (playerSocket.queueTimeout) {
            clearTimeout(playerSocket.queueTimeout);
            playerSocket.queueTimeout = null;
        }
    });

    if (waitingPlayers.length === 1) {
        const first = waitingPlayers[0];
        first.queueTimeout = setTimeout(() => startSoloGameWithBot(first), 7000);
    }
}

function broadcastQueueStatus() {
    waitingPlayers.forEach(socket => {
        socket.emit('waitingForPlayers', {
            playersInQueue: waitingPlayers.length
        });
    });
}

io.on('connection', (socket) => {
    console.log('Player connected:', socket.id);
    socket.on('registerProfile', (data) => {
        const clientId = data && typeof data.clientId === 'string' ? data.clientId : null;
        if (clientId) {
            socket.clientId = clientId;
        }
    });
    
    socket.on('joinQueue', (playerData) => {
        const clientId = socket.clientId || socket.id;
        socket.playerData = {
            id: socket.id,
            name: playerData.name || `Player ${socket.id.slice(0, 5)}`,
            clientId,
            mowerId: resolveMowerId(playerData.mowerId)
        };

        waitingPlayers.push(socket);
        refreshSoloTimer();
        broadcastQueueStatus();

        // Check if we can start a game
        if (waitingPlayers.length >= 2) {
            const gameId = `game_${gameIdCounter++}`;
            const game = new Game(gameId);
            games.set(gameId, game);
            
            // Move first 2 players to game immediately
            const playersToStart = waitingPlayers.splice(0, 2);
            broadcastQueueStatus();
            playersToStart.forEach(playerSocket => {
                if (playerSocket.queueTimeout) {
                    clearTimeout(playerSocket.queueTimeout);
                    playerSocket.queueTimeout = null;
                }
                playerSocket.join(gameId);
                playerSocket.gameId = gameId;
                game.addPlayer(playerSocket.id, playerSocket.playerData);
                playerSocket.emit('gameFound', { 
                    gameId, 
                    playerId: playerSocket.id 
                });
            });
            
            // Start countdown
            game.startCountdown();
            
            // Allow other players to join during countdown
            setTimeout(() => {
                while (waitingPlayers.length > 0 && game.players.size < 8) {
                    const playerSocket = waitingPlayers.shift();
                    if (!playerSocket) break;
                    if (playerSocket.queueTimeout) {
                        clearTimeout(playerSocket.queueTimeout);
                        playerSocket.queueTimeout = null;
                    }
                    playerSocket.join(gameId);
                    playerSocket.gameId = gameId;
                    game.addPlayer(playerSocket.id, playerSocket.playerData);
                    playerSocket.emit('gameFound', { 
                        gameId, 
                        playerId: playerSocket.id 
                    });
                }
                refreshSoloTimer();
                broadcastQueueStatus();
            }, 100);
        }
    });
    
    socket.on('playerMove', (data) => {
        const gameId = socket.gameId;
        const game = games.get(gameId);
        
        if (game) {
            const updatedPlayer = game.updatePlayerPosition(socket.id, data);
            if (updatedPlayer) {
                socket.to(gameId).emit('playerMoved', {
                    playerId: socket.id,
                    position: {
                        x: updatedPlayer.x,
                        y: updatedPlayer.y,
                        z: updatedPlayer.z,
                        rotation: updatedPlayer.rotation
                    }
                });
            }
        }
    });
    
    socket.on('disconnect', () => {
        console.log('Player disconnected:', socket.id);
        // Remove from waiting queue
        const index = waitingPlayers.findIndex(p => p.id === socket.id);
        if (index !== -1) {
            const waitingSocket = waitingPlayers[index];
            if (waitingSocket.queueTimeout) {
                clearTimeout(waitingSocket.queueTimeout);
                waitingSocket.queueTimeout = null;
            }
            waitingPlayers.splice(index, 1);
            refreshSoloTimer();
            broadcastQueueStatus();
        }
        
        // Remove from active game
        const gameId = socket.gameId;
        const game = games.get(gameId);
        if (game) {
            game.removePlayer(socket.id);
            socket.to(gameId).emit('playerDisconnected', socket.id);
            
            // Clean up empty games
            if (game.players.size === 0) {
                game.cleanup();
                games.delete(gameId);
            }
        }
    });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
    console.log(`Open http://localhost:${PORT} to play!`);
});
