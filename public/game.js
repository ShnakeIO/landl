// Socket.io connection
const socket = io();

// Game state
let scene, camera, renderer;
let players = new Map();
let localPlayer = null;
let localPlayerId = null;
let gameState = 'menu';
let lawnGrid = [];
let gridSize = 50;
let queueScanInterval = null;
let queueScanStartTime = null;
let queueLatestCount = 1;

// XP and Level System
let playerData = {
    level: 1,
    xp: 0,
    totalXp: 0,
    coins: 0,
    ownedMowers: ['starter'],
    equippedMower: 'starter'
};

// Load player data from localStorage
function loadPlayerData() {
    const saved = localStorage.getItem('playerData');
    if (saved) {
        playerData = JSON.parse(saved);
    }
    if (typeof playerData.coins !== 'number' || Number.isNaN(playerData.coins)) {
        playerData.coins = 0;
    }
    if (!Array.isArray(playerData.ownedMowers) || !playerData.ownedMowers.length) {
        playerData.ownedMowers = ['starter'];
    }
    if (typeof playerData.equippedMower !== 'string' || !playerData.ownedMowers.includes(playerData.equippedMower)) {
        playerData.equippedMower = playerData.ownedMowers[0];
    }
    updateLevelDisplay();
    refreshArenaSelection();
    applyLocalMowerStats(playerData.equippedMower);
}

// Save player data to localStorage
function savePlayerData() {
    localStorage.setItem('playerData', JSON.stringify(playerData));
}

// Calculate XP required for next level
function getXpRequired(level) {
    // Progressive difficulty: XP required = 100 * level * (1 + level/10)
    return Math.floor(100 * level * (1 + level/10));
}

// Calculate total XP from level and current XP
function calculateTotalXp() {
    let total = 0;
    for (let i = 1; i < playerData.level; i++) {
        total += getXpRequired(i);
    }
    return total + playerData.xp;
}

// Update level display in menu
function updateLevelDisplay() {
    const xpRequired = getXpRequired(playerData.level);
    const xpPercent = (playerData.xp / xpRequired) * 100;
    
    document.getElementById('playerLevel').textContent = playerData.level;
    document.getElementById('xpBar').style.width = xpPercent + '%';
    document.getElementById('xpText').textContent = `${playerData.xp} / ${xpRequired} XP`;
    updateLevelPanel();
    updateCoinDisplay();
}

// Calculate XP gain/loss based on performance
function calculateXpChange(position, totalPlayers) {
    const baseXp = 50;
    let xpChange = 0;
    
    if (position === 1) {
        // Winner gets most XP
        xpChange = baseXp * 2;
    } else if (position <= Math.ceil(totalPlayers / 2)) {
        // Top half gets some XP
        xpChange = baseXp * (1 - (position - 1) * 0.2);
    } else {
        // Bottom half loses XP
        xpChange = -baseXp * 0.5 * ((position - Math.ceil(totalPlayers / 2)) / Math.floor(totalPlayers / 2));
    }
    
    // Apply level multiplier (higher levels get less XP to make it harder)
    if (xpChange > 0) {
        xpChange = Math.floor(xpChange * (1 / (1 + playerData.level * 0.05)));
    }
    
    return Math.floor(xpChange);
}

// Process XP change and level up
function processXpChange(xpChange) {
    const oldLevel = playerData.level;
    playerData.xp += xpChange;
    
    // Check for level up
    while (playerData.xp >= getXpRequired(playerData.level)) {
        playerData.xp -= getXpRequired(playerData.level);
        playerData.level++;
    }
    
    // Check for level down (can't go below level 1)
    while (playerData.xp < 0 && playerData.level > 1) {
        playerData.level--;
        playerData.xp = getXpRequired(playerData.level) + playerData.xp;
    }
    
    // Can't have negative XP at level 1
    if (playerData.level === 1 && playerData.xp < 0) {
        playerData.xp = 0;
    }
    
    playerData.totalXp = calculateTotalXp();
    savePlayerData();

    const levelChanged = oldLevel !== playerData.level;
    refreshArenaSelection();
    updateLevelDisplay();
    return levelChanged;
}

// Three.js materials
let grassMaterial, mowedMaterial;
// Input handling
const keys = {};
const BASE_PLAYER_SPEED = 0.3;
let playerSpeed = BASE_PLAYER_SPEED;
let currentMowerStats = null;

const ARENAS = [
    {
        id: 'classic',
        name: 'Evergreen Commons',
        description: 'Sunrise suburb greens maintained to perfection.',
        unlockLevel: 1,
        visuals: {
            background: 0x0b1b12,
            fogColor: 0x0b1b12,
            fogNear: 45,
            fogFar: 140,
            ambient: { color: 0x1c3a2b, intensity: 0.9 },
            moon: { color: 0xb4ffd1, intensity: 0.55, position: [60, 120, 30] },
            hemi: { sky: 0x1f4d2d, ground: 0x091209, intensity: 0.65 },
            fill: { color: 0x6fd080, intensity: 0.35, position: [-40, 70, -35] },
            grass: { color: 0x1f7c34, shininess: 20, emissive: 0x041603, specular: 0x1c3b20 },
            mowed: { color: 0x2e4f2f, shininess: 8, emissive: 0x031005 }
        },
        builder: createClassicLawn
    },
    {
        id: 'grove',
        name: 'Twilight Grove',
        description: 'Moonlit glade with softly glowing flora.',
        unlockLevel: 10,
        visuals: {
            background: 0x0a1421,
            fogColor: 0x0a1421,
            fogNear: 38,
            fogFar: 120,
            ambient: { color: 0x1a2f40, intensity: 0.95 },
            moon: { color: 0x98f7ff, intensity: 0.6, position: [40, 130, -20] },
            hemi: { sky: 0x173850, ground: 0x040a12, intensity: 0.7 },
            fill: { color: 0x52d0a8, intensity: 0.4, position: [-55, 65, 45] },
            grass: { color: 0x1d6e4c, shininess: 35, emissive: 0x07251f, specular: 0x1d4438 },
            mowed: { color: 0x1f3f4b, shininess: 10, emissive: 0x031822 }
        },
        builder: createGroveLawn
    },
    {
        id: 'dunes',
        name: 'Amber Dunes',
        description: 'Shifting desert fairways under relentless sun.',
        unlockLevel: 30,
        visuals: {
            background: 0x362612,
            fogColor: 0x362612,
            fogNear: 35,
            fogFar: 110,
            ambient: { color: 0x47311c, intensity: 0.9 },
            moon: { color: 0xfff1c1, intensity: 0.5, position: [50, 150, 20] },
            hemi: { sky: 0x997548, ground: 0x2a1b0d, intensity: 0.55 },
            fill: { color: 0xf3c880, intensity: 0.4, position: [-60, 65, 35] },
            grass: { color: 0xc99a52, shininess: 12, emissive: 0x3c250f, specular: 0x7e5a27 },
            mowed: { color: 0xa06026, shininess: 6, emissive: 0x2a1406 }
        },
        builder: createDuneLawn
    },
    {
        id: 'oasis',
        name: 'Crystal Oasis',
        description: 'Hidden lagoon with palm-lined greens.',
        unlockLevel: 50,
        visuals: {
            background: 0x022b32,
            fogColor: 0x022b32,
            fogNear: 40,
            fogFar: 120,
            ambient: { color: 0x0d3e43, intensity: 0.92 },
            moon: { color: 0x7fffd6, intensity: 0.55, position: [30, 130, -40] },
            hemi: { sky: 0x168b7c, ground: 0x011112, intensity: 0.7 },
            fill: { color: 0x4ad5b0, intensity: 0.45, position: [55, 70, 40] },
            grass: { color: 0x1f8f6d, shininess: 28, emissive: 0x072e29, specular: 0x23594b },
            mowed: { color: 0x175049, shininess: 12, emissive: 0x041a17 }
        },
        builder: createOasisLawn
    },
    {
        id: 'highland',
        name: 'Skyline Highlands',
        description: 'Windy clifftop roughs with rolling hills.',
        unlockLevel: 75,
        visuals: {
            background: 0x152226,
            fogColor: 0x152226,
            fogNear: 55,
            fogFar: 150,
            ambient: { color: 0x1d3035, intensity: 0.95 },
            moon: { color: 0xd8ffe3, intensity: 0.5, position: [-45, 160, 60] },
            hemi: { sky: 0x5aa4aa, ground: 0x0a1819, intensity: 0.6 },
            fill: { color: 0x71d19a, intensity: 0.5, position: [35, 80, -55] },
            grass: { color: 0x2f8e52, shininess: 18, emissive: 0x082513, specular: 0x275a3a },
            mowed: { color: 0x28513a, shininess: 8, emissive: 0x081c11 }
        },
        builder: createHighlandLawn
    },
    {
        id: 'metro',
        name: 'Neon Metroplex',
        description: 'Rooftop greens over a sleepless city.',
        unlockLevel: 100,
        visuals: {
            background: 0x06090f,
            fogColor: 0x06090f,
            fogNear: 45,
            fogFar: 120,
            ambient: { color: 0x0b1523, intensity: 0.95 },
            moon: { color: 0x8cb2ff, intensity: 0.65, position: [70, 140, -30] },
            hemi: { sky: 0x1f4c7a, ground: 0x020406, intensity: 0.7 },
            fill: { color: 0x38c0ff, intensity: 0.55, position: [-70, 75, 55] },
            grass: { color: 0x2bc97d, shininess: 45, emissive: 0x071d13, specular: 0x53d69a },
            mowed: { color: 0x1a6c44, shininess: 16, emissive: 0x032013 }
        },
        builder: createMetroLawn
    },
    {
        id: 'frost',
        name: 'Glacial Frontier',
        description: 'Frozen fairways with crystalline hazards.',
        unlockLevel: 125,
        visuals: {
            background: 0x0e1a28,
            fogColor: 0x0e1a28,
            fogNear: 60,
            fogFar: 170,
            ambient: { color: 0x13283d, intensity: 0.92 },
            moon: { color: 0xcff2ff, intensity: 0.7, position: [20, 180, 20] },
            hemi: { sky: 0x6fb0ff, ground: 0x061018, intensity: 0.65 },
            fill: { color: 0x8de3ff, intensity: 0.55, position: [-50, 90, 45] },
            grass: { color: 0xb1d8f6, shininess: 60, emissive: 0x1d3145, specular: 0xffffff },
            mowed: { color: 0x6aa5d9, shininess: 25, emissive: 0x10273d }
        },
        builder: createFrostLawn
    },
    {
        id: 'ember',
        name: 'Ember Expanse',
        description: 'Volcanic badlands and molten hazards.',
        unlockLevel: 150,
        visuals: {
            background: 0x160604,
            fogColor: 0x160604,
            fogNear: 40,
            fogFar: 110,
            ambient: { color: 0x1d0806, intensity: 0.9 },
            moon: { color: 0xffd4a3, intensity: 0.6, position: [-60, 140, 20] },
            hemi: { sky: 0x80311a, ground: 0x060201, intensity: 0.55 },
            fill: { color: 0xff5c24, intensity: 0.6, position: [60, 80, -45] },
            grass: { color: 0x552d24, shininess: 18, emissive: 0x180704, specular: 0x7a402d },
            mowed: { color: 0x2e130f, shininess: 12, emissive: 0x0c0302 }
        },
        builder: createEmberLawn
    },
    {
        id: 'cosmic',
        name: 'Quantum Canopy',
        description: 'Zero-g neon grids beyond the stars.',
        unlockLevel: 175,
        visuals: {
            background: 0x030214,
            fogColor: 0x030214,
            fogNear: 35,
            fogFar: 100,
            ambient: { color: 0x0c0b2d, intensity: 1.0 },
            moon: { color: 0x9a6bff, intensity: 0.8, position: [0, 200, 0] },
            hemi: { sky: 0x3c2fff, ground: 0x010104, intensity: 0.75 },
            fill: { color: 0x4ae2ff, intensity: 0.7, position: [-80, 90, 60] },
            grass: { color: 0x1270ff, shininess: 80, emissive: 0x021940, specular: 0x66b2ff },
            mowed: { color: 0x0a2f7a, shininess: 35, emissive: 0x010a1e }
        },
        builder: createCosmicLawn
    }
];

const ARENA_DETAILS = {};
const ARENA_VISUALS = {};
const ARENA_BUILDERS = {};
const ARENA_SEQUENCE = [];

ARENAS.forEach(arena => {
    ARENA_DETAILS[arena.id] = {
        name: arena.name,
        description: arena.description,
        unlockLevel: arena.unlockLevel
    };
    ARENA_VISUALS[arena.id] = arena.visuals;
    ARENA_BUILDERS[arena.id] = arena.builder;
    ARENA_SEQUENCE.push({ id: arena.id, unlockLevel: arena.unlockLevel });
});

let currentArena = ARENA_SEQUENCE[0].id;

const MOWER_CATALOG = [
    {
        id: 'starter',
        name: 'Civic Clipper',
        cost: 0,
        summary: 'Balanced municipal-grade mower.',
        ability: 'Balanced pace with a single-tile cut underfoot.',
        skin: {
            bodyColor: 0x3aaf4c,
            accentColor: 0x193f28,
            trimColor: 0xfafafa,
            glowColor: 0x2aff92
        }
    },
    {
        id: 'twinblade',
        name: 'Twinblade 200',
        cost: 150,
        summary: 'Dual rotary deck with a lighter frame.',
        ability: 'Speed boost and slices the tile directly ahead.',
        skin: {
            bodyColor: 0xff5733,
            accentColor: 0x2b0d09,
            trimColor: 0xfed4c7,
            glowColor: 0xff734f
        }
    },
    {
        id: 'widecut',
        name: 'WideCut XL',
        cost: 250,
        summary: 'Extra-wide stance that trades speed for coverage.',
        ability: 'Slower but trims a three-wide lane.',
        skin: {
            bodyColor: 0x1c7cff,
            accentColor: 0x08254a,
            trimColor: 0xb9d9ff,
            glowColor: 0x4aa9ff
        }
    },
    {
        id: 'quadra',
        name: 'QuadraSlice',
        cost: 400,
        summary: 'Square deck for meticulous crews.',
        ability: 'Heavy chassis mows a 2×2 block out front.',
        skin: {
            bodyColor: 0xffb400,
            accentColor: 0x402600,
            trimColor: 0xffe4a3,
            glowColor: 0xffc74d
        }
    },
    {
        id: 'razor',
        name: 'RazorEdge',
        cost: 550,
        summary: 'Carbon edging blades for tight strips.',
        ability: 'High-speed V pattern through forward diagonals.',
        skin: {
            bodyColor: 0x9b27ff,
            accentColor: 0x2d0c4f,
            trimColor: 0xe0c2ff,
            glowColor: 0xb156ff
        }
    },
    {
        id: 'cyclone',
        name: 'Cyclone VX',
        cost: 700,
        summary: 'Vortex lift keeps clippings airborne.',
        ability: 'Sweeps a two-row fan straight ahead.',
        skin: {
            bodyColor: 0x16d2a6,
            accentColor: 0x064036,
            trimColor: 0xb8fff2,
            glowColor: 0x3ae7bd
        }
    },
    {
        id: 'edge',
        name: 'EdgeMaster',
        cost: 900,
        summary: 'Side-mounted blades for walkway trims.',
        ability: 'Blazing speed that carves a long strip to the right.',
        skin: {
            bodyColor: 0xf74f83,
            accentColor: 0x4d162d,
            trimColor: 0xffd4e4,
            glowColor: 0xff6fa1
        }
    },
    {
        id: 'embercore',
        name: 'EmberCore',
        cost: 1100,
        summary: 'Molten deck vaporizes stubborn weeds.',
        ability: 'Heavy but torches a 3×3 ring around you.',
        skin: {
            bodyColor: 0xff6b1b,
            accentColor: 0x3b1100,
            trimColor: 0xffb189,
            glowColor: 0xff7f33
        }
    },
    {
        id: 'turbine',
        name: 'Turbine Glider',
        cost: 1400,
        summary: 'Hover fan reduces friction for glide cuts.',
        ability: 'Glides fast and reaches two rows ahead in a wide fan.',
        skin: {
            bodyColor: 0x4bf7ff,
            accentColor: 0x0b3b40,
            trimColor: 0xc4fcff,
            glowColor: 0x74fbff
        }
    },
    {
        id: 'quantum',
        name: 'Quantum Flux',
        cost: 1800,
        summary: 'Phases blades through parallel lawns.',
        ability: 'Phases a two-length cross and doubles tile score.',
        skin: {
            bodyColor: 0x6b5bff,
            accentColor: 0x1c1642,
            trimColor: 0xd1cdff,
            glowColor: 0x9f94ff
        }
    }
];

const CLIENT_MOWER_STATS = {
    starter: {
        speedMultiplier: 1,
        coverage: 'Single tile beneath you',
        scorePerTile: 1
    },
    twinblade: {
        speedMultiplier: 1.06,
        coverage: 'Two-tile line (you + one forward)',
        scorePerTile: 1
    },
    widecut: {
        speedMultiplier: 0.94,
        coverage: 'Three-wide lane',
        scorePerTile: 1
    },
    quadra: {
        speedMultiplier: 0.92,
        coverage: '2×2 block ahead',
        scorePerTile: 1
    },
    razor: {
        speedMultiplier: 1.08,
        coverage: 'Forward V slice',
        scorePerTile: 1
    },
    cyclone: {
        speedMultiplier: 1.03,
        coverage: 'Two-row forward fan',
        scorePerTile: 1
    },
    edge: {
        speedMultiplier: 1.11,
        coverage: 'Long strip to the right',
        scorePerTile: 1
    },
    embercore: {
        speedMultiplier: 0.89,
        coverage: '3×3 ring around you',
        scorePerTile: 1
    },
    turbine: {
        speedMultiplier: 1.07,
        coverage: 'Extended forward fan',
        scorePerTile: 1
    },
    quantum: {
        speedMultiplier: 0.97,
        coverage: 'Two-length cross with diagonals',
        scorePerTile: 2
    }
};

function getMowerStats(mowerId) {
    return CLIENT_MOWER_STATS[mowerId] || CLIENT_MOWER_STATS.starter;
}

function formatSpeedLabel(multiplier = 1) {
    if (multiplier >= 1.1) return 'Very Fast';
    if (multiplier >= 1.03) return 'Fast';
    if (multiplier <= 0.9) return 'Very Slow';
    if (multiplier <= 0.97) return 'Slow';
    return 'Balanced';
}

function applyLocalMowerStats(mowerId) {
    currentMowerStats = getMowerStats(mowerId);
    const multiplier = currentMowerStats.speedMultiplier || 1;
    playerSpeed = BASE_PLAYER_SPEED * multiplier;
}

const MOWER_DATA = {};
const MOWER_SKINS = {};
MOWER_CATALOG.forEach(entry => {
    MOWER_DATA[entry.id] = entry;
    MOWER_SKINS[entry.id] = entry.skin || {};
});

function determineArenaFromLevel() {
    let selected = ARENA_SEQUENCE[0].id;
    for (const arena of ARENA_SEQUENCE) {
        if (playerData.level >= arena.unlockLevel) {
            selected = arena.id;
        } else {
            break;
        }
    }
    return selected;
}

function refreshArenaSelection() {
    const newArena = determineArenaFromLevel();
    if (currentArena !== newArena) {
        currentArena = newArena;
    }
    updateLevelPanel();
}

function updateLevelPanel() {
    const levelValue = document.getElementById('panelLevelValue');
    if (!levelValue) return;

    const arenaInfo = ARENA_DETAILS[currentArena];
    const xpRequired = getXpRequired(playerData.level);
    const xpPercent = Math.max(0, Math.min(100, (playerData.xp / xpRequired) * 100));

    levelValue.textContent = playerData.level;

    const xpBar = document.getElementById('panelXpBar');
    if (xpBar) {
        xpBar.style.width = `${xpPercent}%`;
    }

    const xpText = document.getElementById('panelXpText');
    if (xpText) {
        xpText.textContent = `${playerData.xp} / ${xpRequired} XP`;
    }

    const worldName = document.getElementById('panelWorldName');
    if (worldName && arenaInfo) {
        worldName.textContent = arenaInfo.name;
    }

    const worldDesc = document.getElementById('panelWorldDesc');
    if (worldDesc && arenaInfo) {
        worldDesc.textContent = arenaInfo.description;
    }

    const nextUnlock = document.getElementById('panelNextUnlock');
    if (nextUnlock) {
        const nextArena = ARENAS.find(arena => playerData.level < arena.unlockLevel);
        if (nextArena) {
            nextUnlock.textContent = `Unlock ${nextArena.name} at Level ${nextArena.unlockLevel}`;
            nextUnlock.classList.remove('unlocked');
        } else {
            nextUnlock.textContent = 'All arenas unlocked';
            nextUnlock.classList.add('unlocked');
        }
    }
}

function updateCoinDisplay() {
    const coinElements = document.querySelectorAll('[data-coin-balance]');
    coinElements.forEach(el => {
        el.textContent = `${playerData.coins}`;
    });
    if (shopInitialized) {
        renderShop();
    }
}

let shopInitialized = false;

function initializeShop() {
    if (shopInitialized) return;
    const shopGrid = document.getElementById('shopGrid');
    if (!shopGrid) return;
    shopInitialized = true;

    shopGrid.addEventListener('click', (event) => {
        const button = event.target.closest('button[data-action]');
        if (!button) return;
        const mowerId = button.dataset.mowerId;
        const action = button.dataset.action;
        if (!mowerId || !MOWER_DATA[mowerId]) return;

        if (action === 'purchase') {
            attemptPurchaseMower(mowerId);
        } else if (action === 'equip') {
            equipMower(mowerId);
        }
    });

    renderShop();
}

function attemptPurchaseMower(mowerId) {
    if (playerData.ownedMowers.includes(mowerId)) return;
    const mower = MOWER_DATA[mowerId];
    if (!mower) return;
    if (playerData.coins < mower.cost) return;

    playerData.coins -= mower.cost;
    playerData.ownedMowers.push(mowerId);
    savePlayerData();
    updateCoinDisplay();
}

function equipMower(mowerId) {
    if (!playerData.ownedMowers.includes(mowerId)) return;
    if (playerData.equippedMower === mowerId) return;
    playerData.equippedMower = mowerId;
    applyLocalMowerStats(mowerId);
    savePlayerData();
    updateCoinDisplay();
    renderShop();
}

function renderShop() {
    if (!shopInitialized) return;
    const shopGrid = document.getElementById('shopGrid');
    if (!shopGrid) return;

    shopGrid.innerHTML = '';

    MOWER_CATALOG.forEach(mower => {
        const owned = playerData.ownedMowers.includes(mower.id);
        const equipped = playerData.equippedMower === mower.id;
        const canAfford = playerData.coins >= mower.cost;
        const stats = getMowerStats(mower.id);
        const speedLabel = formatSpeedLabel(stats.speedMultiplier);
        const scoreLabel = stats.scorePerTile > 1 ? `Score ×${stats.scorePerTile}` : 'Standard score';
        const coverageLabel = stats.coverage;

        const card = document.createElement('div');
        card.className = 'shop-card';
        card.innerHTML = `
            <h4>${mower.name}</h4>
            <div class="shop-ability">${mower.ability}</div>
            <div class="shop-summary">${mower.summary}</div>
            <div class="shop-stats">
                <span>Speed: ${speedLabel}</span>
                <span>Coverage: ${coverageLabel}</span>
                <span>${scoreLabel}</span>
            </div>
            <div class="shop-cost">
                <span class="coin-icon">🪙</span>
                <span>${mower.cost}</span>
            </div>
            <div class="shop-actions"></div>
        `;

        const actions = card.querySelector('.shop-actions');

        if (owned) {
            if (equipped) {
                const equippedTag = document.createElement('div');
                equippedTag.className = 'equipped-tag';
                equippedTag.textContent = 'Equipped';
                actions.appendChild(equippedTag);
            } else {
                const equipBtn = document.createElement('button');
                equipBtn.dataset.action = 'equip';
                equipBtn.dataset.mowerId = mower.id;
                equipBtn.textContent = 'Equip';
                actions.appendChild(equipBtn);
            }
        } else {
            const purchaseBtn = document.createElement('button');
            purchaseBtn.dataset.action = 'purchase';
            purchaseBtn.dataset.mowerId = mower.id;
            purchaseBtn.textContent = canAfford ? 'Purchase' : 'Need Coins';
            purchaseBtn.disabled = !canAfford;
            actions.appendChild(purchaseBtn);
        }

        shopGrid.appendChild(card);
    });
}


function applyMowerExtras(group, mowerId = 'starter', primaryColor, accentColor, emissiveTone) {
    switch (mowerId) {
        case 'twinblade': {
            const bladeMount = new THREE.Mesh(
                new THREE.CylinderGeometry(0.2, 0.2, 1.2, 12),
                new THREE.MeshPhongMaterial({ color: accentColor.getHex(), shininess: 120 })
            );
            bladeMount.rotation.x = Math.PI / 2;
            bladeMount.position.set(0, 0.7, -1.4);
            group.add(bladeMount);
            break;
        }
        case 'widecut': {
            const wingMaterial = new THREE.MeshPhongMaterial({ color: accentColor.getHex(), shininess: 80 });
            const leftWing = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.6, 2.6), wingMaterial);
            leftWing.position.set(-1.5, 0.8, 0);
            group.add(leftWing);
            const rightWing = leftWing.clone();
            rightWing.position.x = 1.5;
            group.add(rightWing);
            break;
        }
        case 'quadra': {
            const guardMaterial = new THREE.MeshPhongMaterial({ color: shadowToneColor(primaryColor, 0.8), shininess: 60 });
            const guard = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.4, 2.4), guardMaterial);
            guard.position.set(0, 0.65, -0.6);
            group.add(guard);
            break;
        }
        case 'razor': {
            const sawMaterial = new THREE.MeshPhongMaterial({ color: 0xffffff, emissive: emissiveTone.getHex(), emissiveIntensity: 0.4, shininess: 200 });
            for (let i = -1; i <= 1; i += 2) {
                const saw = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.4, 0.14, 24), sawMaterial);
                saw.rotation.x = Math.PI / 2;
                saw.position.set(i * 0.9, 0.35, -1.3);
                group.add(saw);
            }
            break;
        }
        case 'cyclone': {
            const shroud = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.12, 12, 32), new THREE.MeshPhongMaterial({ color: accentColor.getHex(), emissive: emissiveTone.getHex(), emissiveIntensity: 0.3 }));
            shroud.rotation.x = Math.PI / 2;
            shroud.position.y = 0.4;
            group.add(shroud);
            break;
        }
        case 'edge': {
            const sideBladeMaterial = new THREE.MeshPhongMaterial({ color: 0xd0f759, emissive: 0x6aff62, emissiveIntensity: 0.5 });
            const sideBlade = new THREE.Mesh(new THREE.BoxGeometry(0.2, 0.6, 2.4), sideBladeMaterial);
            sideBlade.position.set(1.8, 0.4, 0);
            group.add(sideBlade);
            break;
        }
        case 'embercore': {
            const ventsMaterial = new THREE.MeshPhongMaterial({ color: 0xff7733, emissive: 0xff4400, emissiveIntensity: 0.6 });
            for (let i = 0; i < 4; i++) {
                const vent = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.6, 1.0), ventsMaterial);
                vent.position.set(Math.cos((Math.PI / 2) * i) * 1.2, 0.6, Math.sin((Math.PI / 2) * i) * 1.2);
                group.add(vent);
            }
            break;
        }
        case 'turbine': {
            const fanMaterial = new THREE.MeshPhongMaterial({ color: 0xbaffff, emissive: 0x4bf7ff, emissiveIntensity: 0.5 });
            const fan = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.3, 24), fanMaterial);
            fan.rotation.x = Math.PI / 2;
            fan.position.set(0, 1.5, -0.4);
            group.add(fan);
            break;
        }
        case 'quantum': {
            const haloMaterial = new THREE.MeshPhongMaterial({ color: 0x9f94ff, emissive: 0x9f94ff, emissiveIntensity: 0.6, transparent: true, opacity: 0.6 });
            const halo = new THREE.Mesh(new THREE.TorusGeometry(1.6, 0.08, 16, 48), haloMaterial);
            halo.rotation.x = Math.PI / 2;
            halo.position.y = 0.8;
            group.add(halo);
            break;
        }
        default:
            break;
    }
}

function shadowToneColor(baseColor, factor) {
    const color = new THREE.Color(baseColor);
    color.multiplyScalar(factor);
    return color.getHex();
}

// Initialize Three.js
function initThreeJS() {
    const visuals = ARENA_VISUALS[currentArena] || ARENA_VISUALS.classic;

    scene = new THREE.Scene();
    scene.background = new THREE.Color(visuals.background);
    scene.fog = new THREE.Fog(visuals.fogColor, visuals.fogNear, visuals.fogFar);
    
    camera = new THREE.PerspectiveCamera(
        75,
        window.innerWidth / window.innerHeight,
        0.1,
        1000
    );
    
    renderer = new THREE.WebGLRenderer({ 
        canvas: document.getElementById('gameCanvas'),
        antialias: true 
    });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    
    // Lighting tuned per-arena
    const ambientLight = new THREE.AmbientLight(visuals.ambient.color, visuals.ambient.intensity);
    scene.add(ambientLight);

    const moonLight = new THREE.DirectionalLight(visuals.moon.color, visuals.moon.intensity);
    moonLight.position.set(...visuals.moon.position);
    moonLight.castShadow = true;
    moonLight.shadow.camera.left = -60;
    moonLight.shadow.camera.right = 60;
    moonLight.shadow.camera.top = 60;
    moonLight.shadow.camera.bottom = -60;
    scene.add(moonLight);

    const groundGlow = new THREE.HemisphereLight(visuals.hemi.sky, visuals.hemi.ground, visuals.hemi.intensity);
    scene.add(groundGlow);

    const directionalLight = new THREE.DirectionalLight(visuals.fill.color, visuals.fill.intensity);
    directionalLight.position.set(...visuals.fill.position);
    directionalLight.castShadow = true;
    directionalLight.shadow.camera.left = -60;
    directionalLight.shadow.camera.right = 60;
    directionalLight.shadow.camera.top = 60;
    directionalLight.shadow.camera.bottom = -60;
    scene.add(directionalLight);
    
    // Materials with better textures
    grassMaterial = new THREE.MeshPhongMaterial({ 
        color: visuals.grass.color,
        shininess: visuals.grass.shininess,
        emissive: visuals.grass.emissive,
        specular: visuals.grass.specular || 0x1c3b20
    });
    mowedMaterial = new THREE.MeshPhongMaterial({ 
        color: visuals.mowed.color,
        shininess: visuals.mowed.shininess,
        emissive: visuals.mowed.emissive
    });
    
    // Camera position
    camera.position.set(0, 30, 30);
    camera.lookAt(25, 0, 25);
}

// Create lawn grid
function createLawn() {
    const builder = ARENA_BUILDERS[currentArena] || createClassicLawn;
    builder();
}

function createClassicLawn() {
    lawnGrid = [];
    
    // Create ground base with dirt texture
    const groundGeometry = new THREE.BoxGeometry(gridSize + 20, 0.1, gridSize + 20);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x1a1209 });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize/2, -0.1, gridSize/2);
    ground.receiveShadow = true;
    scene.add(ground);
    
    // Create better grass tiles with variation
    const tileGeometry = new THREE.BoxGeometry(0.98, 0.4, 0.98);
    
    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            // Slight color variation for more realistic grass
            const grassColor = new THREE.Color().setHSL(
                0.33 + (Math.random() - 0.5) * 0.04,
                0.68 + Math.random() * 0.12,
                0.22 + Math.random() * 0.08
            );
            const tileMaterial = grassMaterial.clone();
            tileMaterial.color.copy(grassColor);
            
            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.2, z + 0.5);
            tile.receiveShadow = true;
            tile.castShadow = true;
            
            // Slight random rotation for natural look
            tile.rotation.y = (Math.random() - 0.5) * 0.05;
            
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }
    
    // Add houses around the lawn
    createHouse(10, 3, -8, 0);
    createHouse(30, 3, -8, 0);
    createHouse(-8, 3, 15, Math.PI / 2);
    createHouse(-8, 3, 35, Math.PI / 2);
    createHouse(gridSize + 8, 3, 10, -Math.PI / 2);
    createHouse(gridSize + 8, 3, 30, -Math.PI / 2);
    createHouse(20, 3, gridSize + 8, Math.PI);
    createHouse(40, 3, gridSize + 8, Math.PI);
    
    // Add white picket fence
    createFence();
    
    // Add some decorative trees
    createTree(-5, 0, -5);
    createTree(gridSize + 5, 0, -5);
    createTree(-5, 0, gridSize + 5);
    createTree(gridSize + 5, 0, gridSize + 5);
    createTree(-5, 0, 25);
    createTree(gridSize + 5, 0, 25);
}

function createGroveLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 26, 0.18, gridSize + 26);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x0f1a2a });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.09, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(0.98, 0.32, 0.98);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const hue = 0.46 + (Math.random() - 0.5) * 0.04;
            const saturation = 0.55 + Math.random() * 0.12;
            const lightness = 0.28 + Math.random() * 0.06;
            const grassColor = new THREE.Color().setHSL(hue, saturation, lightness);
            const tileMaterial = grassMaterial.clone();
            tileMaterial.color.copy(grassColor);
            tileMaterial.emissiveIntensity = 0.35;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.16 + Math.random() * 0.05, z + 0.5);
            tile.receiveShadow = true;
            tile.castShadow = true;
            tile.rotation.y = (Math.random() - 0.5) * 0.08;
            tile.scale.y = 0.85 + Math.random() * 0.2;

            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    createStoneBorder();

    const groveTreePalette = {
        trunk: 0x1d2f33,
        trunkShine: 35,
        leaves: 0x66ffb8,
        leafEmissive: 0x1b5446,
        leafShine: 80
    };

    createTree(-6, 0, gridSize / 2, groveTreePalette);
    createTree(gridSize + 6, 0, gridSize / 2, groveTreePalette);
    createTree(gridSize / 2, 0, -6, groveTreePalette);
    createTree(gridSize / 2, 0, gridSize + 6, groveTreePalette);
    createTree(gridSize / 2 - 8, 0, gridSize / 2 - 8, groveTreePalette);
    createTree(gridSize / 2 + 9, 0, gridSize / 2 + 5, groveTreePalette);

    const bloomColors = [0x7dffd8, 0x9dfffb, 0x74ffba];
    const bloomPositions = [
        [gridSize / 2, gridSize / 2 - 10],
        [gridSize / 2 - 12, gridSize / 2],
        [gridSize / 2 + 12, gridSize / 2],
        [gridSize / 2, gridSize / 2 + 10]
    ];
    bloomPositions.forEach((pos, index) => {
        createGlowBloom(pos[0], pos[1], bloomColors[index % bloomColors.length]);
    });

    const lanternRadius = gridSize / 2 + 0.5;
    createLanternCircle(gridSize / 2, gridSize / 2, lanternRadius, 8);
}

function createDuneLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 32, 0.3, gridSize + 32);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0xcaa76d });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.15, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(1.04, 0.22, 1.04);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const hue = 0.1 + (Math.random() - 0.5) * 0.02;
            const saturation = 0.5 + Math.random() * 0.1;
            const lightness = 0.5 + Math.random() * 0.12;
            const tileMaterial = grassMaterial.clone();
            tileMaterial.color = new THREE.Color().setHSL(hue, saturation, lightness);
            tileMaterial.emissiveIntensity = 0.2;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.18 + Math.random() * 0.12, z + 0.5);
            tile.receiveShadow = true;
            tile.castShadow = true;
            tile.rotation.y = (Math.random() - 0.5) * 0.1;
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    const cactusPositions = [
        [4, 4],
        [gridSize - 5, 6],
        [6, gridSize - 6],
        [gridSize - 8, gridSize - 8]
    ];
    cactusPositions.forEach(([cx, cz]) => createCactus(cx, cz));

    for (let i = 0; i < 6; i++) {
        const dx = 5 + Math.random() * (gridSize - 10);
        const dz = 5 + Math.random() * (gridSize - 10);
        createSandDune(dx, dz, 1.8 + Math.random() * 1.2);
    }
}

function createOasisLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 26, 0.22, gridSize + 26);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x12403a });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.11, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(1.02, 0.28, 1.02);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const hue = 0.47 + (Math.random() - 0.5) * 0.05;
            const saturation = 0.6 + Math.random() * 0.12;
            const lightness = 0.35 + Math.random() * 0.07;
            const tileMaterial = grassMaterial.clone();
            tileMaterial.color = new THREE.Color().setHSL(hue, saturation, lightness);
            tileMaterial.emissiveIntensity = 0.25;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.2 + Math.random() * 0.08, z + 0.5);
            tile.castShadow = true;
            tile.receiveShadow = true;
            tile.rotation.y = (Math.random() - 0.5) * 0.07;
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    createOasisPool(gridSize / 2, gridSize / 2, Math.min(gridSize / 3, 12));

    const palmPalette = {
        trunk: 0x523116,
        leaves: 0x3affc3,
        leafEmissive: 0x1f6b4f,
        trunkShine: 40,
        leafShine: 70
    };

    const palmPositions = [
        [gridSize / 2 - 8, gridSize / 2 - 10],
        [gridSize / 2 + 9, gridSize / 2 - 6],
        [gridSize / 2 - 6, gridSize / 2 + 9],
        [gridSize / 2 + 8, gridSize / 2 + 8]
    ];
    palmPositions.forEach(([px, pz]) => createPalmTree(px, pz, palmPalette));

    for (let i = 0; i < 6; i++) {
        const fx = 3 + Math.random() * (gridSize - 6);
        const fz = 3 + Math.random() * (gridSize - 6);
        createGlowBloom(fx, fz, Math.random() > 0.5 ? 0x6bffda : 0x44ffd3);
    }
}

function createHighlandLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 24, 0.28, gridSize + 24);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x243626 });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.14, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(1.0, 0.32, 1.0);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const hue = 0.33 + (Math.random() - 0.5) * 0.03;
            const saturation = 0.68 + Math.random() * 0.08;
            const lightness = 0.3 + Math.random() * 0.12;
            const tileMaterial = grassMaterial.clone();
            tileMaterial.color = new THREE.Color().setHSL(hue, saturation, lightness);
            tileMaterial.emissiveIntensity = 0.18;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.25 + Math.random() * 0.1, z + 0.5);
            tile.castShadow = true;
            tile.receiveShadow = true;
            tile.rotation.y = (Math.random() - 0.5) * 0.05;
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    for (let i = 0; i < 5; i++) {
        const hx = 6 + Math.random() * (gridSize - 12);
        const hz = 6 + Math.random() * (gridSize - 12);
        createStoneRidge(hx, hz, 1.8 + Math.random() * 1.5);
    }

    const turbinePositions = [
        [gridSize / 2 - 12, gridSize / 2],
        [gridSize / 2 + 12, gridSize / 2 - 6]
    ];
    turbinePositions.forEach(([tx, tz]) => createWindTurbine(tx, tz));

    createTree(3, 0, gridSize - 6, { trunk: 0x4d3924, leaves: 0x44ff95, leafEmissive: 0x0f3a24 });
    createTree(gridSize - 4, 0, 4, { trunk: 0x4d3924, leaves: 0x44ff95, leafEmissive: 0x0f3a24 });
}

function createMetroLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 20, 0.2, gridSize + 20);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x12151c });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.1, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(1.0, 0.26, 1.0);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const tileMaterial = grassMaterial.clone();
            const hue = 0.36 + (Math.random() - 0.5) * 0.015;
            const saturation = 0.9;
            const lightness = 0.48 + Math.random() * 0.08;
            tileMaterial.color = new THREE.Color().setHSL(hue, saturation, lightness);
            tileMaterial.emissiveIntensity = 0.4;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.22, z + 0.5);
            tile.castShadow = true;
            tile.receiveShadow = true;
            if ((x + z) % 6 === 0) {
                tile.rotation.y = Math.PI / 4;
            }
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    for (let i = 0; i < 5; i++) {
        const px = 6 + Math.random() * (gridSize - 12);
        const pz = 6 + Math.random() * (gridSize - 12);
        createCityTower(px, pz, 2.5 + Math.random() * 2.5);
    }

    const lampPositions = [
        [4, gridSize / 2],
        [gridSize - 4, gridSize / 2],
        [gridSize / 2, 4],
        [gridSize / 2, gridSize - 4]
    ];
    lampPositions.forEach(([lx, lz]) => createMetroLamp(lx, lz));
}

function createFrostLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 24, 0.24, gridSize + 24);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0xd3e8ff });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.12, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(1.02, 0.3, 1.02);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const tileMaterial = grassMaterial.clone();
            const hue = 0.55 + (Math.random() - 0.5) * 0.03;
            const saturation = 0.35 + Math.random() * 0.08;
            const lightness = 0.7 + Math.random() * 0.1;
            tileMaterial.color = new THREE.Color().setHSL(hue, saturation, lightness);
            tileMaterial.emissiveIntensity = 0.45;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.24 + Math.random() * 0.08, z + 0.5);
            tile.castShadow = true;
            tile.receiveShadow = true;
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    for (let i = 0; i < 8; i++) {
        const ix = 4 + Math.random() * (gridSize - 8);
        const iz = 4 + Math.random() * (gridSize - 8);
        createIceSpike(ix, iz, 1.6 + Math.random() * 1.4);
    }

    const frostPalette = {
        trunk: 0xa0c7ff,
        leaves: 0xe3f5ff,
        trunkShine: 70,
        leafShine: 90,
        leafEmissive: 0x355e7a
    };
    createTree(3, 0, 3, frostPalette);
    createTree(gridSize - 3, 0, gridSize - 4, frostPalette);
}

function createEmberLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 24, 0.26, gridSize + 24);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x1c0a07 });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.13, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(1.0, 0.28, 1.0);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const tileMaterial = grassMaterial.clone();
            const hue = 0.05 + (Math.random() - 0.5) * 0.02;
            const saturation = 0.75 + Math.random() * 0.1;
            const lightness = 0.32 + Math.random() * 0.04;
            tileMaterial.color = new THREE.Color().setHSL(hue, saturation, lightness);
            tileMaterial.emissiveIntensity = 0.5;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.22 + Math.random() * 0.06, z + 0.5);
            tile.castShadow = true;
            tile.receiveShadow = true;
            if ((x + z) % 5 === 0) {
                tile.rotation.y = Math.PI / 6;
            }
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    for (let i = 0; i < 5; i++) {
        const lx = 6 + Math.random() * (gridSize - 12);
        const lz = 6 + Math.random() * (gridSize - 12);
        createLavaPool(lx, lz, 1.8 + Math.random() * 1.0);
    }

    for (let i = 0; i < 6; i++) {
        const bx = 3 + Math.random() * (gridSize - 6);
        const bz = 3 + Math.random() * (gridSize - 6);
        createBasaltColumn(bx, bz, 1.4 + Math.random() * 1.6);
    }
}

function createCosmicLawn() {
    lawnGrid = [];

    const groundGeometry = new THREE.BoxGeometry(gridSize + 28, 0.24, gridSize + 28);
    const groundMaterial = new THREE.MeshLambertMaterial({ color: 0x05071a });
    const ground = new THREE.Mesh(groundGeometry, groundMaterial);
    ground.position.set(gridSize / 2, -0.12, gridSize / 2);
    ground.receiveShadow = true;
    scene.add(ground);

    const tileGeometry = new THREE.BoxGeometry(1.0, 0.24, 1.0);

    for (let x = 0; x < gridSize; x++) {
        lawnGrid[x] = [];
        for (let z = 0; z < gridSize; z++) {
            const tileMaterial = grassMaterial.clone();
            tileMaterial.color = new THREE.Color().setHSL(0.6 + (Math.random() - 0.5) * 0.05, 0.85, 0.45 + Math.random() * 0.08);
            tileMaterial.emissiveIntensity = 0.65;

            const tile = new THREE.Mesh(tileGeometry, tileMaterial);
            tile.position.set(x + 0.5, 0.2, z + 0.5);
            tile.castShadow = true;
            tile.receiveShadow = true;
            if ((x + z) % 4 === 0) {
                tile.rotation.y = Math.PI / 4;
            }
            scene.add(tile);
            lawnGrid[x][z] = { mesh: tile, mowed: false };
        }
    }

    for (let i = 0; i < 10; i++) {
        const nx = 4 + Math.random() * (gridSize - 8);
        const nz = 4 + Math.random() * (gridSize - 8);
        const color = Math.random() > 0.5 ? 0x59ffe7 : 0x8c6cff;
        createNeonTotem(nx, nz, color);
    }

    const orbitRadius = gridSize / 2 + 1.5;
    for (let i = 0; i < 6; i++) {
        const angle = (i / 6) * Math.PI * 2;
        const sx = gridSize / 2 + Math.cos(angle) * orbitRadius;
        const sz = gridSize / 2 + Math.sin(angle) * orbitRadius;
        createNeonRing(sx, sz, 0.7 + (i % 2) * 0.3);
    }
}

// Create a house
function createHouse(x, y, z, rotation) {
    const houseGroup = new THREE.Group();
    
    // House body
    const bodyGeometry = new THREE.BoxGeometry(6, 4, 6);
    const bodyMaterial = new THREE.MeshPhongMaterial({ 
        color: new THREE.Color(0x51624a),
        shininess: 25,
        emissive: 0x0c150a
    });
    const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
    body.position.y = 2;
    body.castShadow = true;
    body.receiveShadow = true;
    houseGroup.add(body);
    
    // Roof
    const roofGeometry = new THREE.ConeGeometry(5, 3, 4);
    const roofMaterial = new THREE.MeshPhongMaterial({ 
        color: 0x2f1d13,
        shininess: 40
    });
    const roof = new THREE.Mesh(roofGeometry, roofMaterial);
    roof.position.y = 5.5;
    roof.rotation.y = Math.PI / 4;
    roof.castShadow = true;
    houseGroup.add(roof);
    
    // Door
    const doorGeometry = new THREE.BoxGeometry(1.5, 2.5, 0.2);
    const doorMaterial = new THREE.MeshPhongMaterial({ color: 0x1f1208 });
    const door = new THREE.Mesh(doorGeometry, doorMaterial);
    door.position.set(0, 1.3, 3.1);
    houseGroup.add(door);
    
    // Windows
    const windowGeometry = new THREE.BoxGeometry(1.2, 1.2, 0.2);
    const windowMaterial = new THREE.MeshPhongMaterial({ 
        color: 0x223a31,
        shininess: 80,
        opacity: 0.75,
        transparent: true
    });
    
    const window1 = new THREE.Mesh(windowGeometry, windowMaterial);
    window1.position.set(-1.8, 2.5, 3.1);
    houseGroup.add(window1);
    
    const window2 = new THREE.Mesh(windowGeometry, windowMaterial);
    window2.position.set(1.8, 2.5, 3.1);
    houseGroup.add(window2);
    
    // Chimney
    const chimneyGeometry = new THREE.BoxGeometry(0.8, 2, 0.8);
    const chimneyMaterial = new THREE.MeshPhongMaterial({ color: 0x341712 });
    const chimney = new THREE.Mesh(chimneyGeometry, chimneyMaterial);
    chimney.position.set(2, 5.5, 0);
    chimney.castShadow = true;
    houseGroup.add(chimney);
    
    houseGroup.position.set(x, y, z);
    houseGroup.rotation.y = rotation;
    scene.add(houseGroup);
}

// Create a tree
function createTree(x, y, z, palette = {}) {
    const treeGroup = new THREE.Group();
    
    // Trunk
    const trunkGeometry = new THREE.CylinderGeometry(0.5, 0.7, 3, 8);
    const trunkMaterial = new THREE.MeshPhongMaterial({
        color: palette.trunk ?? 0x8B4513,
        shininess: palette.trunkShine ?? 20
    });
    const trunk = new THREE.Mesh(trunkGeometry, trunkMaterial);
    trunk.position.y = 1.5;
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    treeGroup.add(trunk);
    
    // Leaves (3 layers)
    const leavesMaterial = new THREE.MeshPhongMaterial({ 
        color: palette.leaves ?? 0x228B22,
        shininess: palette.leafShine ?? 30,
        emissive: palette.leafEmissive ?? 0x000000
    });
    
    const leaves1 = new THREE.Mesh(
        new THREE.ConeGeometry(3, 3, 8),
        leavesMaterial
    );
    leaves1.position.y = 4;
    leaves1.castShadow = true;
    treeGroup.add(leaves1);
    
    const leaves2 = new THREE.Mesh(
        new THREE.ConeGeometry(2.5, 2.5, 8),
        leavesMaterial
    );
    leaves2.position.y = 5.5;
    leaves2.castShadow = true;
    treeGroup.add(leaves2);
    
    const leaves3 = new THREE.Mesh(
        new THREE.ConeGeometry(2, 2, 8),
        leavesMaterial
    );
    leaves3.position.y = 6.8;
    leaves3.castShadow = true;
    treeGroup.add(leaves3);
    
    treeGroup.position.set(x, y, z);
    scene.add(treeGroup);
}

// Create white picket fence
function createFence() {
    const fencePostGeometry = new THREE.BoxGeometry(0.2, 2, 0.2);
    const fenceBoardGeometry = new THREE.BoxGeometry(0.1, 1.5, 1);
    const fenceMaterial = new THREE.MeshPhongMaterial({ 
        color: 0xFFFFFF,
        shininess: 50
    });
    
    // Create fence sections
    for (let i = 0; i < gridSize; i += 2) {
        // Top fence
        const postTop1 = new THREE.Mesh(fencePostGeometry, fenceMaterial);
        postTop1.position.set(i, 1, -1);
        postTop1.castShadow = true;
        scene.add(postTop1);
        
        if (i > 0) {
            const board = new THREE.Mesh(fenceBoardGeometry, fenceMaterial);
            board.position.set(i - 1, 1, -1);
            scene.add(board);
        }
        
        // Bottom fence
        const postBottom = new THREE.Mesh(fencePostGeometry, fenceMaterial);
        postBottom.position.set(i, 1, gridSize + 1);
        postBottom.castShadow = true;
        scene.add(postBottom);
        
        if (i > 0) {
            const board = new THREE.Mesh(fenceBoardGeometry, fenceMaterial);
            board.position.set(i - 1, 1, gridSize + 1);
            scene.add(board);
        }
        
        // Left fence
        const postLeft = new THREE.Mesh(fencePostGeometry, fenceMaterial);
        postLeft.position.set(-1, 1, i);
        postLeft.castShadow = true;
        scene.add(postLeft);
        
        if (i > 0) {
            const board = new THREE.Mesh(fenceBoardGeometry, fenceMaterial);
            board.position.set(-1, 1, i - 1);
            board.rotation.y = Math.PI / 2;
            scene.add(board);
        }
        
        // Right fence
        const postRight = new THREE.Mesh(fencePostGeometry, fenceMaterial);
        postRight.position.set(gridSize + 1, 1, i);
        postRight.castShadow = true;
        scene.add(postRight);
        
        if (i > 0) {
            const board = new THREE.Mesh(fenceBoardGeometry, fenceMaterial);
            board.position.set(gridSize + 1, 1, i - 1);
            board.rotation.y = Math.PI / 2;
            scene.add(board);
        }
    }
}

function createStoneBorder() {
    const stoneMaterial = new THREE.MeshPhongMaterial({
        color: 0x1a2733,
        shininess: 25,
        emissive: 0x0a141c
    });
    const height = 0.6;
    const thickness = 0.6;
    const length = gridSize + 1.5;

    const north = new THREE.Mesh(new THREE.BoxGeometry(length, height, thickness), stoneMaterial);
    north.position.set(gridSize / 2, height / 2, -0.4);
    north.receiveShadow = true;
    north.castShadow = true;
    scene.add(north);

    const south = north.clone();
    south.position.z = gridSize + 0.4;
    scene.add(south);

    const east = new THREE.Mesh(new THREE.BoxGeometry(thickness, height, length), stoneMaterial);
    east.position.set(gridSize + 0.4, height / 2, gridSize / 2);
    east.receiveShadow = true;
    east.castShadow = true;
    scene.add(east);

    const west = east.clone();
    west.position.x = -0.4;
    scene.add(west);
}

function createGlowBloom(x, z, colorValue = 0x7dffd8) {
    const glowColor = new THREE.Color(colorValue);
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const stem = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.1, 1.1, 12),
        new THREE.MeshPhongMaterial({ color: 0x1a2c2f, shininess: 40 })
    );
    stem.position.set(0, 0.55, 0);
    stem.castShadow = true;
    group.add(stem);

    const bloom = new THREE.Mesh(
        new THREE.SphereGeometry(0.38, 16, 16),
        new THREE.MeshPhongMaterial({
            color: glowColor,
            emissive: glowColor,
            emissiveIntensity: 0.75,
            transparent: true,
            opacity: 0.9,
            shininess: 120
        })
    );
    bloom.position.set(0, 1.3, 0);
    group.add(bloom);

    scene.add(group);
}

function createLantern(x, z, colorValue = 0x74ffd6) {
    const structure = new THREE.Group();
    structure.position.set(x, 0, z);

    const base = new THREE.Mesh(
        new THREE.CylinderGeometry(0.2, 0.25, 0.4, 8),
        new THREE.MeshPhongMaterial({ color: 0x1e2f3a, shininess: 35 })
    );
    base.position.set(0, 0.2, 0);
    base.receiveShadow = true;
    structure.add(base);

    const pole = new THREE.Mesh(
        new THREE.CylinderGeometry(0.08, 0.08, 1.6, 12),
        new THREE.MeshPhongMaterial({ color: 0x253b45, shininess: 20 })
    );
    pole.position.set(0, 1, 0);
    pole.castShadow = true;
    structure.add(pole);

    const glowColor = new THREE.Color(colorValue);
    const lightOrb = new THREE.Mesh(
        new THREE.SphereGeometry(0.3, 16, 16),
        new THREE.MeshPhongMaterial({
            color: glowColor,
            emissive: glowColor,
            emissiveIntensity: 0.8,
            transparent: true,
            opacity: 0.85,
            shininess: 200
        })
    );
    lightOrb.position.set(0, 1.9, 0);
    structure.add(lightOrb);

    scene.add(structure);
}

function createLanternCircle(centerX, centerZ, radius, count) {
    for (let i = 0; i < count; i++) {
        const angle = (i / count) * Math.PI * 2;
        const x = centerX + Math.cos(angle) * radius;
        const z = centerZ + Math.sin(angle) * radius;
        createLantern(x, z, i % 2 === 0 ? 0x7dffd8 : 0x9dfffb);
    }
}

function createCactus(x, z) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const stemMaterial = new THREE.MeshPhongMaterial({ color: 0x2f5b34, shininess: 12, emissive: 0x071d0b });
    const mainStem = new THREE.Mesh(new THREE.CylinderGeometry(0.4, 0.5, 3.2, 12), stemMaterial);
    mainStem.position.y = 1.6;
    mainStem.castShadow = true;
    group.add(mainStem);

    const arm = new THREE.Mesh(new THREE.CylinderGeometry(0.22, 0.25, 1.4, 8), stemMaterial);
    arm.position.set(0.5, 2, 0);
    arm.rotation.z = Math.PI / 3;
    group.add(arm);

    const arm2 = arm.clone();
    arm2.position.set(-0.5, 1.8, 0);
    arm2.rotation.z = -Math.PI / 2.8;
    group.add(arm2);

    scene.add(group);
}

function createSandDune(x, z, radius) {
    const dune = new THREE.Mesh(
        new THREE.SphereGeometry(radius, 16, 16),
        new THREE.MeshPhongMaterial({ color: 0xdab87b, shininess: 8 })
    );
    dune.scale.set(1.6, 0.5, 1.4);
    dune.position.set(x, radius * 0.25, z);
    dune.castShadow = true;
    dune.receiveShadow = true;
    scene.add(dune);
}

function createOasisPool(x, z, radius) {
    const poolGeo = new THREE.CylinderGeometry(radius, radius, 0.12, 48);
    const poolMat = new THREE.MeshPhongMaterial({
        color: 0x1bbad0,
        transparent: true,
        opacity: 0.9,
        shininess: 100,
        emissive: 0x0a5c6d
    });
    const pool = new THREE.Mesh(poolGeo, poolMat);
    pool.position.set(x, 0.08, z);
    pool.receiveShadow = true;
    scene.add(pool);

    const ringGeo = new THREE.TorusGeometry(radius + 1, 0.3, 12, 48);
    const ringMat = new THREE.MeshPhongMaterial({ color: 0x1f5f4c, shininess: 20 });
    const ring = new THREE.Mesh(ringGeo, ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.set(x, 0.12, z);
    scene.add(ring);
}

function createPalmTree(x, z, palette) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const trunkMaterial = new THREE.MeshPhongMaterial({ color: palette.trunk ?? 0x523116, shininess: palette.trunkShine ?? 35 });
    const trunk = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.45, 4.5, 10), trunkMaterial);
    trunk.position.y = 2.25;
    trunk.castShadow = true;
    group.add(trunk);

    const leafMaterial = new THREE.MeshPhongMaterial({
        color: palette.leaves ?? 0x2cff9d,
        shininess: palette.leafShine ?? 60,
        emissive: palette.leafEmissive ?? 0x0f522f
    });
    for (let i = 0; i < 6; i++) {
        const leaf = new THREE.Mesh(new THREE.ConeGeometry(0.2, 2.4, 8), leafMaterial);
        leaf.position.y = 4.7;
        leaf.rotation.z = Math.PI / 2.2;
        leaf.rotation.y = (Math.PI * 2 * i) / 6;
        group.add(leaf);
    }

    scene.add(group);
}

function createStoneRidge(x, z, scale = 1.5) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    for (let i = 0; i < 3; i++) {
        const rock = new THREE.Mesh(
            new THREE.SphereGeometry(scale * (0.6 + Math.random() * 0.4), 12, 12),
            new THREE.MeshPhongMaterial({ color: 0x4a5d55, shininess: 10, emissive: 0x111b17 })
        );
        rock.scale.y = 0.6 + Math.random() * 0.4;
        rock.position.set((Math.random() - 0.5) * scale, scale * 0.4, (Math.random() - 0.5) * scale);
        rock.castShadow = true;
        rock.receiveShadow = true;
        group.add(rock);
    }

    scene.add(group);
}

function createWindTurbine(x, z) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.28, 6, 12), new THREE.MeshPhongMaterial({ color: 0xe0f2ff, shininess: 80 }));
    mast.position.y = 3;
    mast.castShadow = true;
    group.add(mast);

    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.35, 12, 12), new THREE.MeshPhongMaterial({ color: 0xffffff, shininess: 120 }));
    hub.position.y = 6.0;
    group.add(hub);

    const bladeGeometry = new THREE.BoxGeometry(0.15, 3.4, 0.3);
    for (let i = 0; i < 3; i++) {
        const blade = new THREE.Mesh(bladeGeometry, new THREE.MeshPhongMaterial({ color: 0xeefaff, shininess: 90 }));
        blade.position.y = 7.3;
        blade.rotation.z = (Math.PI * 2 * i) / 3;
        blade.position.x = Math.sin(blade.rotation.z) * 1.7;
        blade.position.z = Math.cos(blade.rotation.z) * 1.7;
        group.add(blade);
    }

    scene.add(group);
}

function createCityTower(x, z, height) {
    const towerGeometry = new THREE.BoxGeometry(1.6, height, 1.6);
    const towerMaterial = new THREE.MeshPhongMaterial({
        color: 0x1d2330,
        shininess: 80,
        emissive: 0x0b1220
    });
    const tower = new THREE.Mesh(towerGeometry, towerMaterial);
    tower.position.set(x, height / 2, z);
    tower.castShadow = true;
    tower.receiveShadow = true;
    scene.add(tower);

    const accent = new THREE.Mesh(new THREE.BoxGeometry(1.3, 0.2, 1.3), new THREE.MeshPhongMaterial({ color: 0x38c0ff, emissive: 0x38c0ff }));
    accent.position.set(x, height + 0.1, z);
    scene.add(accent);
}

function createMetroLamp(x, z) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.15, 4, 12), new THREE.MeshPhongMaterial({ color: 0x272c38, shininess: 20 }));
    pole.position.y = 2;
    group.add(pole);

    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.4, 16, 16), new THREE.MeshPhongMaterial({ color: 0x8be8ff, emissive: 0x4bd9ff, emissiveIntensity: 0.8 }));
    lamp.position.y = 4.2;
    group.add(lamp);

    scene.add(group);
}

function createIceSpike(x, z, height) {
    const spikeGeometry = new THREE.ConeGeometry(0.45, height, 12);
    const spikeMaterial = new THREE.MeshPhongMaterial({ color: 0xcaf1ff, shininess: 100, emissive: 0x3a7bc0 });
    const spike = new THREE.Mesh(spikeGeometry, spikeMaterial);
    spike.position.set(x, height / 2, z);
    spike.castShadow = true;
    spike.receiveShadow = true;
    scene.add(spike);
}

function createLavaPool(x, z, radius) {
    const pool = new THREE.Mesh(
        new THREE.CylinderGeometry(radius, radius, 0.18, 24),
        new THREE.MeshPhongMaterial({ color: 0xff5f2e, emissive: 0xff3d00, emissiveIntensity: 0.75, shininess: 80 })
    );
    pool.position.set(x, 0.09, z);
    pool.receiveShadow = true;
    scene.add(pool);
}

function createBasaltColumn(x, z, height) {
    const column = new THREE.Mesh(
        new THREE.CylinderGeometry(0.35, 0.4, height, 6),
        new THREE.MeshPhongMaterial({ color: 0x2c201e, shininess: 18, emissive: 0x150804 })
    );
    column.position.set(x, height / 2, z);
    column.castShadow = true;
    column.receiveShadow = true;
    scene.add(column);
}

function createNeonTotem(x, z, color) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const base = new THREE.Mesh(new THREE.CylinderGeometry(0.25, 0.3, 0.6, 12), new THREE.MeshPhongMaterial({ color: 0x121222, shininess: 40 }));
    base.position.y = 0.3;
    group.add(base);

    const pillar = new THREE.Mesh(
        new THREE.CylinderGeometry(0.18, 0.18, 2.8, 16),
        new THREE.MeshPhongMaterial({ color, emissive: color, emissiveIntensity: 0.8, transparent: true, opacity: 0.85 })
    );
    pillar.position.y = 2;
    group.add(pillar);

    const top = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.06, 12, 32), new THREE.MeshPhongMaterial({ color, emissive: color }));
    top.rotation.x = Math.PI / 2;
    top.position.y = 3.6;
    group.add(top);

    scene.add(group);
}

function createNeonRing(x, z, radius) {
    const ring = new THREE.Mesh(
        new THREE.TorusGeometry(radius, 0.04, 12, 48),
        new THREE.MeshPhongMaterial({ color: 0x5cf7ff, emissive: 0x5cf7ff, emissiveIntensity: 0.7 })
    );
    ring.position.set(x, 0.4, z);
    ring.rotation.x = Math.PI / 2;
    scene.add(ring);
}

// Create player (lawn mower)
function createPlayer(playerData) {
    const group = new THREE.Group();

    const skin = MOWER_SKINS[playerData.mowerId] || MOWER_SKINS.starter || {};

    const primaryColor = new THREE.Color(
        skin.bodyColor !== undefined ? skin.bodyColor : (playerData.color || 0x3aaf4c)
    );

    const accentColor = primaryColor.clone();
    if (skin.accentColor !== undefined) {
        accentColor.setHex(skin.accentColor);
    } else {
        accentColor.offsetHSL(0, -0.15, 0.12);
    }

    const shadowTone = primaryColor.clone();
    if (skin.trimColor !== undefined) {
        shadowTone.setHex(skin.trimColor);
    } else {
        shadowTone.offsetHSL(0, 0, -0.25);
    }

    const emissiveTone = new THREE.Color(primaryColor);
    if (skin.glowColor !== undefined) {
        emissiveTone.setHex(skin.glowColor).multiplyScalar(0.25);
    } else {
        emissiveTone.multiplyScalar(0.15);
    }

    // Lower cutting deck
    const deckGeometry = new THREE.CylinderGeometry(1.65, 1.75, 0.35, 32, 1, false);
    const deckMaterial = new THREE.MeshPhongMaterial({
        color: 0x1b1b1f,
        shininess: 120,
        specular: 0x575757,
        emissive: 0x050505
    });
    const deck = new THREE.Mesh(deckGeometry, deckMaterial);
    deck.rotation.x = Math.PI / 2;
    deck.position.y = 0.18;
    deck.castShadow = true;
    deck.receiveShadow = true;
    group.add(deck);

    const deckLip = new THREE.Mesh(
        new THREE.TorusGeometry(1.45, 0.08, 12, 48),
        new THREE.MeshPhongMaterial({
            color: 0x292929,
            shininess: 90,
            specular: 0x222222
        })
    );
    deckLip.rotation.x = Math.PI / 2;
    deckLip.position.y = 0.33;
    deckLip.castShadow = true;
    group.add(deckLip);

    // Main body shell
    const bodyGeometry = new THREE.BoxGeometry(1.6, 1, 1.5);
    const bodyMaterial = new THREE.MeshPhongMaterial({
        color: primaryColor,
        shininess: 160,
        specular: 0x3a3a3a,
        emissive: emissiveTone
    });
    const body = new THREE.Mesh(bodyGeometry, bodyMaterial);
    body.position.set(0, 0.9, -0.2);
    body.castShadow = true;
    body.receiveShadow = true;
    group.add(body);

    // Sculpted nose and hood lines
    const noseGeometry = new THREE.CylinderGeometry(0.8, 0.95, 0.7, 24, 1, false);
    const noseMaterial = new THREE.MeshPhongMaterial({
        color: shadowTone,
        shininess: 200,
        specular: 0x4a4a4a
    });
    const nose = new THREE.Mesh(noseGeometry, noseMaterial);
    nose.rotation.x = Math.PI / 2;
    nose.position.set(0, 0.95, -1.05);
    nose.castShadow = true;
    group.add(nose);

    const hoodStripe = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.08, 1.6),
        new THREE.MeshPhongMaterial({
            color: accentColor,
            shininess: 180,
            specular: 0x555555
        })
    );
    hoodStripe.position.set(0, 1.05, -0.35);
    group.add(hoodStripe);

    // Engine stack and details
    const engineBlock = new THREE.Mesh(
        new THREE.BoxGeometry(0.9, 0.45, 0.9),
        new THREE.MeshPhongMaterial({ color: 0x2d2d2d, shininess: 120, specular: 0x666666 })
    );
    engineBlock.position.set(0, 1.25, -0.35);
    engineBlock.castShadow = true;
    group.add(engineBlock);

    const airFilter = new THREE.Mesh(
        new THREE.CylinderGeometry(0.25, 0.3, 0.3, 16),
        new THREE.MeshPhongMaterial({ color: 0x424242, shininess: 100, specular: 0x777777 })
    );
    airFilter.rotation.z = Math.PI / 2;
    airFilter.position.set(0.55, 1.35, -0.35);
    group.add(airFilter);

    const pullCord = new THREE.Mesh(
        new THREE.CylinderGeometry(0.02, 0.02, 0.6, 8),
        new THREE.MeshPhongMaterial({ color: 0x111111, shininess: 80 })
    );
    pullCord.position.set(-0.5, 1.4, -0.35);
    pullCord.rotation.z = Math.PI / 5;
    group.add(pullCord);

    const pullHandle = new THREE.Mesh(
        new THREE.TorusGeometry(0.08, 0.015, 8, 24),
        new THREE.MeshPhongMaterial({ color: 0xff6644, shininess: 90, specular: 0xaa3311 })
    );
    pullHandle.position.set(-0.68, 1.28, -0.35);
    pullHandle.rotation.x = Math.PI / 2;
    group.add(pullHandle);

    // Headlights with emissive glow
    const headlightMaterial = new THREE.MeshPhongMaterial({
        color: 0xffffff,
        emissive: 0xfff3a2,
        shininess: 200
    });
    const headlightLeft = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.12, 0.08, 16), headlightMaterial);
    headlightLeft.rotation.x = Math.PI / 2;
    headlightLeft.position.set(-0.35, 0.95, -1.15);
    group.add(headlightLeft);
    const headlightRight = headlightLeft.clone();
    headlightRight.position.x = 0.35;
    group.add(headlightRight);

    // Grass catcher bag with angular cut
    const bagGeometry = new THREE.BoxGeometry(1.4, 0.9, 1.1);
    const bagMaterial = new THREE.MeshPhongMaterial({ color: 0x2f2f33, shininess: 40, specular: 0x111111 });
    const bag = new THREE.Mesh(bagGeometry, bagMaterial);
    bag.position.set(0, 0.75, 1.3);
    bag.rotation.x = -Math.PI / 18;
    bag.castShadow = true;
    group.add(bag);

    const bagTrim = new THREE.Mesh(
        new THREE.BoxGeometry(1.5, 0.12, 1.15),
        new THREE.MeshPhongMaterial({ color: 0x161616, shininess: 80 })
    );
    bagTrim.position.set(0, 1.25, 1.22);
    group.add(bagTrim);

    // Handle assembly with curved grip
    const handleGroup = new THREE.Group();
    const handleMaterial = new THREE.MeshPhongMaterial({ color: 0x2d2d2d, shininess: 110, specular: 0x666666 });

    const handleLeft = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.9, 10), handleMaterial);
    handleLeft.position.set(-0.45, 1.15, 1.0);
    handleLeft.rotation.x = Math.PI / 3.3;
    handleGroup.add(handleLeft);

    const handleRight = handleLeft.clone();
    handleRight.position.x = 0.45;
    handleGroup.add(handleRight);

    const handleCrossBar = new THREE.Mesh(new THREE.CylinderGeometry(0.06, 0.06, 0.9, 12), handleMaterial);
    handleCrossBar.position.set(0, 2.05, 2.15);
    handleCrossBar.rotation.z = Math.PI / 2;
    handleGroup.add(handleCrossBar);

    const grip = new THREE.Mesh(
        new THREE.TorusGeometry(0.5, 0.08, 12, 32),
        new THREE.MeshPhongMaterial({ color: 0x131313, shininess: 140 })
    );
    grip.position.set(0, 2.05, 2.15);
    grip.rotation.x = Math.PI / 2;
    handleGroup.add(grip);

    const controlPanel = new THREE.Mesh(
        new THREE.BoxGeometry(0.7, 0.25, 0.1),
        new THREE.MeshPhongMaterial({ color: 0x3b3b3b, shininess: 80, specular: 0x555555 })
    );
    controlPanel.position.set(0, 1.75, 1.65);
    handleGroup.add(controlPanel);

    const throttle = new THREE.Mesh(
        new THREE.BoxGeometry(0.3, 0.08, 0.04),
        new THREE.MeshPhongMaterial({ color: 0xff5533, shininess: 90 })
    );
    throttle.position.set(0.25, 1.8, 1.68);
    handleGroup.add(throttle);

    group.add(handleGroup);

    // Enhanced wheels with hub detail
    const rimMaterial = new THREE.MeshPhongMaterial({ color: 0xd6d6d6, shininess: 200, specular: 0xffffff });
    const hubMaterial = new THREE.MeshPhongMaterial({ color: 0x666666, shininess: 120 });
    const tireMaterial = new THREE.MeshPhongMaterial({ color: 0x0f0f0f, shininess: 60, specular: 0x222222 });

    const addWheel = (x, z, radius) => {
        const wheelGroup = new THREE.Group();
        wheelGroup.position.set(x, 0.35, z);

        const tire = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.12, 16, 32), tireMaterial);
        tire.rotation.x = Math.PI / 2;
        tire.castShadow = true;
        wheelGroup.add(tire);

        const rim = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.5, radius * 0.5, 0.18, 24), rimMaterial);
        rim.rotation.x = Math.PI / 2;
        wheelGroup.add(rim);

        const bolts = new THREE.Mesh(new THREE.CylinderGeometry(radius * 0.18, radius * 0.18, 0.2, 12), hubMaterial);
        bolts.rotation.x = Math.PI / 2;
        wheelGroup.add(bolts);

        group.add(wheelGroup);
    };

    addWheel(-0.95, -0.6, 0.45);
    addWheel(0.95, -0.6, 0.45);
    addWheel(-0.9, 1.1, 0.55);
    addWheel(0.9, 1.1, 0.55);

    // Wheel fenders
    const fenderMaterial = new THREE.MeshPhongMaterial({ color: shadowTone, shininess: 90, specular: 0x333333 });
    const rearFender = new THREE.Mesh(new THREE.BoxGeometry(2.2, 0.3, 0.6), fenderMaterial);
    rearFender.position.set(0, 0.95, 1.05);
    group.add(rearFender);

    const frontFender = new THREE.Mesh(new THREE.BoxGeometry(2, 0.25, 0.5), fenderMaterial);
    frontFender.position.set(0, 0.8, -0.7);
    group.add(frontFender);

    // Blade assembly with central disc
    const bladeGroup = new THREE.Group();
    bladeGroup.position.y = 0.05;
    bladeGroup.name = 'blade';

    const bladePlate = new THREE.Mesh(
        new THREE.CylinderGeometry(0.5, 0.5, 0.05, 24),
        new THREE.MeshPhongMaterial({ color: 0x3a3a3a, shininess: 200, specular: 0x888888 })
    );
    bladePlate.rotation.x = Math.PI / 2;
    bladeGroup.add(bladePlate);

    const bladeMaterial = new THREE.MeshPhongMaterial({
        color: 0xdedede,
        shininess: 220,
        specular: 0xffffff
    });
    const mainBlade = new THREE.Mesh(new THREE.BoxGeometry(1.9, 0.06, 0.18), bladeMaterial);
    bladeGroup.add(mainBlade);

    const crossBlade = new THREE.Mesh(new THREE.BoxGeometry(1.2, 0.06, 0.16), bladeMaterial);
    crossBlade.rotation.y = Math.PI / 2;
    bladeGroup.add(crossBlade);

    group.add(bladeGroup);

    // Dual exhaust pipes
    const exhaustMaterial = new THREE.MeshPhongMaterial({ color: 0x2a2a2a, shininess: 120, specular: 0x777777 });
    const exhaustLeft = new THREE.Mesh(new THREE.CylinderGeometry(0.07, 0.06, 0.6, 12), exhaustMaterial);
    exhaustLeft.position.set(0.65, 1.05, -0.1);
    exhaustLeft.rotation.z = Math.PI / 4;
    group.add(exhaustLeft);

    const exhaustRight = exhaustLeft.clone();
    exhaustRight.position.x = -0.65;
    exhaustRight.rotation.z = -Math.PI / 4;
    group.add(exhaustRight);

    // Player name label with better styling
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    canvas.width = 256;
    canvas.height = 64;
    context.fillStyle = 'rgba(0, 0, 0, 0.7)';
    context.fillRect(0, 0, 256, 64);
    context.font = 'Bold 36px Arial';
    context.fillStyle = 'white';
    context.textAlign = 'center';
    context.strokeStyle = 'black';
    context.lineWidth = 3;
    context.strokeText(playerData.name, 128, 42);
    context.fillText(playerData.name, 128, 42);

    const texture = new THREE.CanvasTexture(canvas);
    const spriteMaterial = new THREE.SpriteMaterial({ map: texture });
    const sprite = new THREE.Sprite(spriteMaterial);
    sprite.position.y = 3.1;
    sprite.scale.set(2.7, 0.65, 1);
    group.add(sprite);

    applyMowerExtras(group, playerData.mowerId, primaryColor, accentColor, emissiveTone);
    group.userData.mowerId = playerData.mowerId;
    group.position.set(playerData.x, playerData.y, playerData.z);

    return group;
}

// Update player position
function updatePlayerPosition() {
    if (!localPlayer || gameState !== 'playing') return;
    
    let moved = false;
    const moveVector = new THREE.Vector3();

    if (keys['w'] || keys['ArrowUp']) {
        moveVector.z -= playerSpeed;
        moved = true;
    }
    if (keys['s'] || keys['ArrowDown']) {
        moveVector.z += playerSpeed;
        moved = true;
    }
    if (keys['a'] || keys['ArrowLeft']) {
        moveVector.x -= playerSpeed;
        moved = true;
    }
    if (keys['d'] || keys['ArrowRight']) {
        moveVector.x += playerSpeed;
        moved = true;
    }
    
    if (moved) {
        // Update position
        localPlayer.position.x = Math.max(0, Math.min(gridSize, localPlayer.position.x + moveVector.x));
        localPlayer.position.z = Math.max(0, Math.min(gridSize, localPlayer.position.z + moveVector.z));
        
        // Update rotation based on movement direction
        if (moveVector.length() > 0) {
            localPlayer.rotation.y = Math.atan2(moveVector.x, moveVector.z) - Math.PI;
        }
        
        // Animate blade
        const blade = localPlayer.getObjectByName('blade');
        if (blade) {
            blade.rotation.y += 0.5;
        }
        
        // Update camera to follow player
        camera.position.x = localPlayer.position.x;
        camera.position.z = localPlayer.position.z + 15;
        camera.lookAt(localPlayer.position.x, 0, localPlayer.position.z);
        
        // Send position to server
        socket.emit('playerMove', {
            x: localPlayer.position.x,
            y: localPlayer.position.y,
            z: localPlayer.position.z,
            rotation: localPlayer.rotation.y
        });
    }
}

// Animation loop
function animate() {
    requestAnimationFrame(animate);
    
    if (gameState === 'playing') {
        updatePlayerPosition();
        
        // Animate other players' blades
        players.forEach(player => {
            if (player !== localPlayer) {
                const blade = player.getObjectByName('blade');
                if (blade) {
                    blade.rotation.y += 0.3;
                }
            }
        });
    }
    
    if (renderer && scene && camera) {
        renderer.render(scene, camera);
    }
}

// Socket event handlers
socket.on('waitingForPlayers', (data) => {
    if (typeof data.playersInQueue === 'number') {
        queueLatestCount = data.playersInQueue;
    }
    if (!queueScanStartTime) {
        queueScanStartTime = Date.now();
    }
    if (!queueScanInterval) {
        queueScanInterval = setInterval(updateQueueStatusDisplay, 500);
    }
    updateQueueStatusDisplay();
});

socket.on('gameFound', (data) => {
    localPlayerId = data.playerId;
    document.getElementById('queue').style.display = 'none';
    document.getElementById('countdown').style.display = 'flex';
    stopQueueStatusTimer();
});

socket.on('countdown', (time) => {
    document.getElementById('countdownNumber').textContent = time;
    if (time <= 3) {
        document.getElementById('countdownNumber').style.color = '#f44336';
    }
});

socket.on('gameStart', (data) => {
    gameState = 'playing';
    gridSize = data.gridSize;
    
    document.getElementById('countdown').style.display = 'none';
    document.getElementById('game').style.display = 'block';
    
    refreshArenaSelection();
    initThreeJS();
    createLawn();
    
    // Create all players
    data.players.forEach(remotePlayerData => {
        const player = createPlayer(remotePlayerData);
        const stats = getMowerStats(remotePlayerData.mowerId);
        player.userData = { name: remotePlayerData.name, mowerId: remotePlayerData.mowerId, stats };
        scene.add(player);
        players.set(remotePlayerData.id, player);
        
        if (remotePlayerData.id === localPlayerId) {
            localPlayer = player;
            applyLocalMowerStats(remotePlayerData.mowerId);
        }
        
        // Update scoreboard
        updateScoreboard(remotePlayerData.id, remotePlayerData.name, 0);
    });
    
    animate();
});

socket.on('playerMoved', (data) => {
    const player = players.get(data.playerId);
    if (player && player !== localPlayer) {
        player.position.x = data.position.x;
        player.position.y = data.position.y;
        player.position.z = data.position.z;
        player.rotation.y = data.position.rotation;
    }
});

socket.on('lawnMowed', (data) => {
    const tile = lawnGrid[data.x] && lawnGrid[data.x][data.z];
    if (tile && !tile.mowed) {
        tile.mowed = true;
        // Change grass to mowed appearance with stripes
        const baseMowedColor = (ARENA_VISUALS[currentArena] && ARENA_VISUALS[currentArena].mowed)
            ? ARENA_VISUALS[currentArena].mowed.color
            : 0x244b1f;
        const mowedColor = new THREE.Color(baseMowedColor);
        const playerColor = new THREE.Color(data.color);
        mowedColor.lerp(playerColor, 0.1); // Slight tint from player color
        
        tile.mesh.material = new THREE.MeshPhongMaterial({
            color: mowedColor,
            shininess: 3
        });
        
        // Lower the grass height to show it's been cut
        tile.mesh.position.y = 0.1;
        tile.mesh.scale.y = 0.5;
    }
});

socket.on('scoreUpdate', (data) => {
    if (data.playerId === localPlayerId) {
        const scoreElement = document.getElementById('playerScore');
        const oldScore = parseInt(scoreElement.textContent);
        scoreElement.textContent = data.score;
        
        // Add score animation
        if (data.score > oldScore) {
            scoreElement.style.animation = 'scoreIncrease 0.5s ease';
            setTimeout(() => {
                scoreElement.style.animation = '';
            }, 500);
        }
    }
    
    // Get player name from the players map or use a fallback
    const player = players.get(data.playerId);
    const playerName = player ? player.userData?.name || 'Player' : 'Player';
    updateScoreboard(data.playerId, playerName, data.score);
});

// Add score increase animation
if (!document.getElementById('scoreAnimStyle')) {
    const scoreStyle = document.createElement('style');
    scoreStyle.id = 'scoreAnimStyle';
    scoreStyle.textContent = `
        @keyframes scoreIncrease {
            0% { transform: scale(1); }
            50% { transform: scale(1.3); color: #ffff00; }
            100% { transform: scale(1); }
        }
    `;
    document.head.appendChild(scoreStyle);
}

socket.on('gameTime', (time) => {
    document.getElementById('gameTimer').textContent = time;
    const timerElement = document.getElementById('gameTimer');
    
    // Change color when time is running out
    if (time <= 10) {
        timerElement.style.color = '#ff0000';
        timerElement.style.animation = 'pulse 0.5s ease infinite';
        if (time <= 5) {
            // Add dramatic effect for last 5 seconds
            document.querySelector('.timer-container').style.animation = 'shake 0.2s ease infinite';
        }
    }
});

// Add shake animation
if (!document.getElementById('shakeStyle')) {
    const style = document.createElement('style');
    style.id = 'shakeStyle';
    style.textContent = `
        @keyframes shake {
            0%, 100% { transform: translateX(0); }
            25% { transform: translateX(-5px); }
            75% { transform: translateX(5px); }
        }
    `;
    document.head.appendChild(style);
}

socket.on('playerDisconnected', (playerId) => {
    const player = players.get(playerId);
    if (player) {
        scene.remove(player);
        players.delete(playerId);
    }
});

socket.on('gameEnd', (data) => {
    gameState = 'finished';
    document.getElementById('game').style.display = 'none';
    document.getElementById('gameOver').style.display = 'flex';
    
    const scoresDiv = document.getElementById('finalScores');
    scoresDiv.innerHTML = '';
    
    // Find local player's position
    let localPosition = -1;
    data.scores.forEach((score, index) => {
        if (score.playerId === localPlayerId) {
            localPosition = index + 1;
        }
        
        const scoreItem = document.createElement('div');
        scoreItem.className = 'final-score-item';
        if (index === 0) scoreItem.classList.add('winner');
        
        const position = index === 0 ? '🏆' : index === 1 ? '🥈' : index === 2 ? '🥉' : `#${index + 1}`;
        
        scoreItem.innerHTML = `
            <div>
                <span class="position">${position}</span>
                <span class="player-name">${score.playerName}</span>
            </div>
            <span class="player-score">${score.score} tiles</span>
        `;
        scoresDiv.appendChild(scoreItem);
    });
    
    // Calculate and display XP change
    const xpChange = calculateXpChange(localPosition, data.scores.length);
    let coinChange = 0;
    if (localPosition > 0) {
        coinChange = localPosition === 1 ? 10 : -10;
        const newTotal = Math.max(0, playerData.coins + coinChange);
        coinChange = newTotal - playerData.coins;
        playerData.coins = newTotal;
        updateCoinDisplay();
        savePlayerData();
    }

    const xpChangeElement = document.getElementById('xpChange');
    const resultTextElement = document.getElementById('resultText');
    const coinChangeElement = document.getElementById('coinChange');
    
    if (xpChange > 0) {
        xpChangeElement.textContent = `+${xpChange} XP`;
        xpChangeElement.classList.remove('negative');
        resultTextElement.textContent = localPosition === 1 ? 'Victory!' : 'Good Job!';
        resultTextElement.classList.remove('defeat');
    } else if (xpChange < 0) {
        xpChangeElement.textContent = `${xpChange} XP`;
        xpChangeElement.classList.add('negative');
        resultTextElement.textContent = 'Defeat';
        resultTextElement.classList.add('defeat');
    } else {
        xpChangeElement.textContent = '0 XP';
        xpChangeElement.classList.remove('negative');
        resultTextElement.textContent = 'Draw';
        resultTextElement.classList.remove('defeat');
    }

    if (coinChangeElement) {
        if (coinChange > 0) {
            coinChangeElement.textContent = `+${coinChange} coins`;
            coinChangeElement.classList.remove('negative');
        } else if (coinChange < 0) {
            coinChangeElement.textContent = `${coinChange} coins`;
            coinChangeElement.classList.add('negative');
        } else {
            coinChangeElement.textContent = `0 coins`;
            coinChangeElement.classList.remove('negative');
        }
    }
    
    // Display current level and XP
    const oldXp = playerData.xp;
    const oldLevel = playerData.level;
    document.getElementById('currentLevel').textContent = oldLevel;
    document.getElementById('nextLevel').textContent = oldLevel + 1;
    
    const xpRequired = getXpRequired(oldLevel);
    const startPercent = (oldXp / xpRequired) * 100;
    const xpBarEnd = document.getElementById('xpBarEnd');
    xpBarEnd.style.width = startPercent + '%';
    document.getElementById('xpTextEnd').textContent = `${oldXp} / ${xpRequired} XP`;
    
    // Process XP change with animation
    setTimeout(() => {
        const leveledUp = processXpChange(xpChange);
        
        const newXpRequired = getXpRequired(playerData.level);
        const endPercent = (playerData.xp / newXpRequired) * 100;
        
        if (leveledUp && playerData.level > oldLevel) {
            // Level up animation
            xpBarEnd.style.width = '100%';
            document.getElementById('xpTextEnd').textContent = `${xpRequired} / ${xpRequired} XP`;
            
            setTimeout(() => {
                document.getElementById('levelUpNotification').style.display = 'block';
                document.getElementById('newLevelText').textContent = playerData.level;
                document.getElementById('currentLevel').textContent = playerData.level;
                document.getElementById('nextLevel').textContent = playerData.level + 1;
                
                setTimeout(() => {
                    xpBarEnd.style.width = endPercent + '%';
                    document.getElementById('xpTextEnd').textContent = `${playerData.xp} / ${newXpRequired} XP`;
                }, 500);
            }, 1500);
        } else if (leveledUp && playerData.level < oldLevel) {
            // Level down animation
            xpBarEnd.style.width = '0%';
            document.getElementById('xpTextEnd').textContent = `0 / ${xpRequired} XP`;
            
            setTimeout(() => {
                document.getElementById('currentLevel').textContent = playerData.level;
                document.getElementById('nextLevel').textContent = playerData.level + 1;
                xpBarEnd.style.width = endPercent + '%';
                document.getElementById('xpTextEnd').textContent = `${playerData.xp} / ${newXpRequired} XP`;
            }, 1500);
        } else {
            // Just XP change, no level change
            xpBarEnd.style.width = endPercent + '%';
            document.getElementById('xpTextEnd').textContent = `${playerData.xp} / ${newXpRequired} XP`;
        }
        
        updateLevelDisplay();
    }, 500);
    
    // Clean up Three.js
    if (renderer) {
        renderer.dispose();
        scene.traverse(object => {
            if (object.geometry) object.geometry.dispose();
            if (object.material) {
                if (object.material.map) object.material.map.dispose();
                object.material.dispose();
            }
        });
    }
    players.clear();
    localPlayer = null;
});

// Update scoreboard
function updateScoreboard(playerId, playerName, score) {
    let scoreItem = document.getElementById(`score-${playerId}`);
    if (!scoreItem) {
        scoreItem = document.createElement('div');
        scoreItem.id = `score-${playerId}`;
        scoreItem.className = 'score-item';
        document.getElementById('scoreList').appendChild(scoreItem);
    }
    
    const isLocalPlayer = playerId === localPlayerId;
    scoreItem.className = `score-item ${isLocalPlayer ? 'local-player' : ''}`;
    
    scoreItem.innerHTML = `
        <span class="score-rank">${isLocalPlayer ? '⭐' : '▫️'}</span>
        <span class="player-name">${playerName}</span>
        <span class="player-score">${score}</span>
    `;
    
    // Sort scores
    const scoreList = document.getElementById('scoreList');
    const items = Array.from(scoreList.children);
    items.sort((a, b) => {
        const scoreA = parseInt(a.querySelector('.player-score').textContent);
        const scoreB = parseInt(b.querySelector('.player-score').textContent);
        return scoreB - scoreA;
    });
    
    scoreList.innerHTML = '';
    let localPlayerPosition = -1;
    items.forEach((item, index) => {
        const rank = index === 0 ? '👑' : index === 1 ? '🥈' : index === 2 ? '🥉' : (index + 1).toString();
        item.querySelector('.score-rank').textContent = item.classList.contains('local-player') ? '⭐' : rank;
        scoreList.appendChild(item);
        
        // Track local player position
        if (item.classList.contains('local-player')) {
            localPlayerPosition = index + 1;
        }
    });
    
    // Update position display in top bar
    updatePositionDisplay(localPlayerPosition, items.length);
}

// Update position display
function updatePositionDisplay(position, totalPlayers) {
    const positionElement = document.getElementById('currentPosition');
    const bannerElement = document.getElementById('placementBanner');
    
    if (position > 0) {
        const suffix = position === 1 ? 'st' : position === 2 ? 'nd' : position === 3 ? 'rd' : 'th';
        positionElement.textContent = `Position: ${position}${suffix}`;
        bannerElement.textContent = `${position}${suffix} PLACE`;
        
        // Update banner color based on position
        bannerElement.className = 'placement-banner';
        if (position === 1) {
            bannerElement.classList.add('first');
        } else if (position === 2) {
            bannerElement.classList.add('second');
        } else if (position === 3) {
            bannerElement.classList.add('third');
        }
    }
}

// Input event listeners
window.addEventListener('keydown', (e) => {
    if (gameState === 'menu' && handleMenuNavigationKey(e)) {
        e.preventDefault();
        return;
    }
    keys[e.key.toLowerCase()] = true;
});

window.addEventListener('keyup', (e) => {
    keys[e.key.toLowerCase()] = false;
});

// UI event listeners
document.getElementById('playBtn').addEventListener('click', () => {
    const nameInput = document.getElementById('playerName');
    const rawName = nameInput.value.trim();
    const normalizedName = rawName.toLowerCase();
    const coinCheatActivated = normalizedName === 'needmoneyhud';
    const levelCheatActivated = normalizedName === 'needlevelhud';

    if (coinCheatActivated) {
        playerData.coins += 150;
        savePlayerData();
        updateCoinDisplay();
        setActiveMenuTab('shop');
        return;
    }

    if (levelCheatActivated) {
        const desiredLevelInput = prompt('Enter the level you want (1-200):', `${playerData.level}`);
        if (desiredLevelInput !== null) {
            const parsedLevel = parseInt(desiredLevelInput, 10);
            if (!Number.isNaN(parsedLevel)) {
                const clampedLevel = Math.max(1, Math.min(200, parsedLevel));
                playerData.level = clampedLevel;
                playerData.xp = 0;
                playerData.totalXp = calculateTotalXp();
                savePlayerData();
                refreshArenaSelection();
                updateLevelDisplay();
            }
        }
        return;
    }

    const playerName = rawName || 'Player';
    document.getElementById('menu').style.display = 'none';
    document.getElementById('queue').style.display = 'flex';
    startQueueStatusTimer();
    socket.emit('joinQueue', { name: playerName, mowerId: playerData.equippedMower });
});

document.getElementById('cancelBtn').addEventListener('click', () => {
    location.reload();
});

document.getElementById('playAgainBtn').addEventListener('click', () => {
    location.reload();
});

// Window resize handler
window.addEventListener('resize', () => {
    if (camera && renderer) {
        camera.aspect = window.innerWidth / window.innerHeight;
        camera.updateProjectionMatrix();
        renderer.setSize(window.innerWidth, window.innerHeight);
    }
});

// Initialize on page load
window.addEventListener('DOMContentLoaded', () => {
    loadPlayerData();
    initMenuTabs();
    refreshArenaSelection();
    initializeShop();
});

function startQueueStatusTimer() {
    if (!queueScanStartTime) {
        queueScanStartTime = Date.now();
    }
    if (!queueScanInterval) {
        queueScanInterval = setInterval(updateQueueStatusDisplay, 500);
    }
    updateQueueStatusDisplay();
}

function stopQueueStatusTimer() {
    if (queueScanInterval) {
        clearInterval(queueScanInterval);
        queueScanInterval = null;
    }
    queueScanStartTime = null;
}

function updateQueueStatusDisplay() {
    const statusElement = document.getElementById('queueStatus');
    if (!statusElement) return;
    const elapsed = queueScanStartTime ? Math.floor((Date.now() - queueScanStartTime) / 1000) : 0;
    const dotCount = ((Math.floor(Date.now() / 500)) % 3) + 1;
    const dots = '.'.repeat(dotCount);
    statusElement.textContent = `Scanning for opponents${dots} (${elapsed}s) | Players in queue: ${queueLatestCount}`;
}

function setActiveMenuTab(tabName) {
    const buttons = document.querySelectorAll('.menu-tab-button');
    const panels = document.querySelectorAll('.menu-panel');

    buttons.forEach(button => {
        const isActive = button.dataset.menuTab === tabName;
        button.classList.toggle('active', isActive);
    });

    panels.forEach(panel => {
        const isActive = panel.dataset.menuPanel === tabName;
        panel.classList.toggle('active', isActive);
    });

    if (tabName === 'level') {
        updateLevelPanel();
    }
    if (tabName === 'shop') {
        initializeShop();
        renderShop();
    }
}

function initMenuTabs() {
    const buttons = document.querySelectorAll('.menu-tab-button');
    if (buttons.length) {
        buttons.forEach(button => {
            button.addEventListener('click', () => {
                setActiveMenuTab(button.dataset.menuTab);
            });
        });
    }

    const backButtons = document.querySelectorAll('[data-go-home]');
    backButtons.forEach(btn => {
        btn.addEventListener('click', () => setActiveMenuTab('home'));
    });

    setActiveMenuTab('home');
}

function handleMenuNavigationKey(event) {
    const menuElement = document.getElementById('menu');
    if (!menuElement || menuElement.style.display === 'none') return false;

    const buttons = Array.from(document.querySelectorAll('.menu-tab-button'));
    if (!buttons.length) return false;

    const activeIndex = buttons.findIndex(btn => btn.classList.contains('active'));
    if (event.key === 'ArrowUp') {
        const nextIndex = activeIndex <= 0 ? buttons.length - 1 : activeIndex - 1;
        const tab = buttons[nextIndex].dataset.menuTab;
        setActiveMenuTab(tab);
        buttons[nextIndex].focus();
        return true;
    }
    if (event.key === 'ArrowDown') {
        const nextIndex = activeIndex >= buttons.length - 1 ? 0 : activeIndex + 1;
        const tab = buttons[nextIndex].dataset.menuTab;
        setActiveMenuTab(tab);
        buttons[nextIndex].focus();
        return true;
    }
    if (event.key === 'ArrowLeft') {
        if (activeIndex > 0) {
            const nextIndex = activeIndex - 1;
            setActiveMenuTab(buttons[nextIndex].dataset.menuTab);
            buttons[nextIndex].focus();
            return true;
        }
    }
    if (event.key === 'ArrowRight') {
        if (activeIndex < buttons.length - 1) {
            const nextIndex = activeIndex + 1;
            setActiveMenuTab(buttons[nextIndex].dataset.menuTab);
            buttons[nextIndex].focus();
            return true;
        }
    }
    if (event.key === 'Enter' || event.key === ' ') {
        const button = buttons[Math.max(activeIndex, 0)];
        if (button) {
            setActiveMenuTab(button.dataset.menuTab);
            return true;
        }
    }
    return false;
}
