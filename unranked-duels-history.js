// ==UserScript==
// @name         Geoguessr head-to-head unranked duel statistics
// @namespace    http://tampermonkey.net/
// @version      0.2.0
// @description  Index unranked duels and display head-to-head statistics on user pages
// @author       Hawk
// @downloadURL  https://raw.githubusercontent.com/JackGoldsworth/Hawks-Geoguessr-Scripts/refs/heads/main/unranked-duels-history.js
// @updateURL    https://raw.githubusercontent.com/JackGoldsworth/Hawks-Geoguessr-Scripts/refs/heads/main/unranked-duels-history.js
// @match        https://www.geoguessr.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=geoguessr.com
// @license      MIT
// @require      https://greasyfork.org/scripts/460322-geoguessr-styles-scan/code/Geoguessr%20Styles%20Scan.js?version=1408713
// @grant        GM_registerMenuCommand
// ==/UserScript==

// Modified Geoguessr head-to-head duel statistics as a base. Shout out to @irrational

const THE_INFINITE_PAST = new Date("2025-10-01");
const ECMASCRIPT_MIN_TIME = new Date(-8640000000000000); // https://262.ecma-international.org/15.0/#sec-time-values-and-time-range
const USERSCRIPT_DATA_BLOCK_CLASS = '__userscript_h2h_unranked_data_block';
const USERSCRIPT_DATA_ELEMENT_CLASS = '__userscript_h2h_unranked_data_element';
const USERSCRIPT_GAME_LIST_CLASS = '__userscript_h2h_unranked_game_list';
const USERSCRIPT_GAME_LIST_CLASS_INACTIVE = '__userscript_h2h_unranked_game_list_inactive';
const USERSCRIPT_UPDATE_NOTIFICATION_CLASS = '__userscript_h2h_unranked_update_notification';
const USERSCRIPT_CUSTOM_SPACER_CLASS = '__userscript_h2h_unranked_custom_spacer';
const RENEW_TIME_SECONDS = 3600;
const DUEL_DOWNLOAD_SPACING_SECONDS = 0.3;
const DATABASE_VERSION = 1;
const GAME_MODES = ['StandardDuels', 'NoMoveDuels', 'NmpzDuels'];

/** Returns a promise that resolves after `ms` milliseconds. Used to throttle API calls. */
const delay = async (ms) => new Promise(resolve => setTimeout(resolve, ms));


/**
 * Fetches a URL with credentials and returns the parsed JSON response.
 * Automatically retries after `retryDelay` ms if the server responds with a
 * 429 (Too Many Requests). Also retries on network errors, since Geoguessr's
 * 429 responses sometimes omit CORS headers and land in the rejection handler
 * rather than the response handler.
 */
const fetchJSON = async (url, retryDelay = 10000) => {
    return fetch(url, { credentials: 'include' })
        .then(async (response) => {
            if (response.status === 429) {
                await delay(retryDelay);
                return fetchJSON(url, retryDelay);
            }
            return response.ok ? response.json() : null;
        }, async () => {
            /* Geoguessr's 429s sometimes omit correct CORS headers, so we end up
               in the rejection handler. Retry after a delay and hope for the best. */
            await delay(retryDelay);
            return fetchJSON(url, retryDelay);
        });
};


/**
 * Fetches one page of the user's private activity feed, starting from `fromDate`.
 * The pagination token is a base64-encoded DynamoDB LastEvaluatedKey, which lets
 * us jump directly to any point in the feed by encoding the desired start date.
 * Returns the raw feed JSON including entries and a paginationToken for the next page.
 */
const fetchFeed = async (userId, fromDate) => {
    /* Pagination tokens are base64-encoded LastEvaluatedKey objects from Amazon
       DynamoDB, which conveniently lets us query the feed from an arbitrary date. */
    const token = btoa(JSON.stringify({
        HashKey: { S: `${userId}_activity` },
        Created: { S: fromDate.toISOString() },
    }));
    return fetchJSON(`https://www.geoguessr.com/api/v4/feed/private?paginationToken=${token}`);
};


/** Fetches full duel data for a given duel ID from the game server. Returns null if the duel is missing or unreachable. */
const fetchDuel = async (duelId) =>
    fetchJSON(`https://game-server.geoguessr.com/api/duels/${duelId}`);


/** Fetches the currently authenticated user's Geoguessr user ID from the profiles API. */
const fetchUserId = async () =>
    fetchJSON('https://www.geoguessr.com/api/v3/profiles').then(json => json.user.id);

/**
 * Extracts a compact result summary from a raw duel object.
 * Identifies which team the current user was on, who the opponent is, and who won.
 * Returns null for draws or if duel data is malformed (missing winner or opponent).
 * @returns {{ opponent: string, winner: string } | null}
 */
const extractDuelData = (duel, userId) => {
    if (duel.result.isDraw) return null;

    let winner = null, opponent = null;

    for (const team of duel.teams) {
        if (team.id === duel.result.winningTeamId) {
            winner = team.players[0];
        }
        const myPlayer = team.players.find(p => p.playerId === userId);
        if (!myPlayer) {
            // This team is the opponent's team
            opponent = team.players[0];
        }
    }

    // Guard against malformed duel data
    if (!winner || !opponent) return null;

    return { opponent: opponent.playerId, winner: winner.playerId };
};


/**
 * Fetches a duel by ID and combines the result with metadata from the feed payload.
 * Attaches gameId, timestamp, and game mode to the extracted duel data.
 * Returns null if the duel is unretrievable or was a draw.
 */
const processDuel = async (payload, time, userId) => {
    const duel = await fetchDuel(payload.gameId);
    if (!duel) {
        console.log('Skipped irretrievable duel:', payload.gameId);
        return null;
    }
    const duelData = extractDuelData(duel, userId);
    if (!duelData) return null;

    duelData.gameId = payload.gameId;
    duelData.time = new Date(time);
    duelData.gameMode = payload.competitiveGameMode;
    return duelData;
};


/**
 * Downloads and stores a single duel if it hasn't already been saved to IndexedDB.
 * Skips duels that aren't of type 'Duels' (e.g. battle royale modes).
 * Enforces a minimum delay between downloads to avoid hitting Geoguessr's rate limits.
 * Pushes successfully processed duels into the provided `duels` array.
 */
const downloadDuel = async (duels, payload, time, userId, db) => {
    const tx = db.transaction([`duels_${userId}`], 'readonly');
    const duelsStore = tx.objectStore(`duels_${userId}`);

    if (payload.gameMode === 'Duels' && !(await hasKey(duelsStore, payload.gameId))) {
        const startTime = Date.now();
        const duelData = await processDuel(payload, time, userId);
        if (duelData) duels.push(duelData);
        await delay(1000 * DUEL_DOWNLOAD_SPACING_SECONDS - (Date.now() - startTime));
    }
};


const EXCLUDED_GAME_MODES = new Set(['BattleRoyaleDistance', 'BattleRoyaleCountries', 'TeamDuels']);

/**
 * Iterates over all entries in a feed page and downloads any unranked duels found.
 * Handles both individual duel entries (type 11) and batched activity entries (type 7).
 * Excludes battle royale and team duel game modes.
 * Returns the collected duels and the `toDate` for the next pagination page
 * (set to THE_INFINITE_PAST when there are no more pages to fetch).
 */
const processFeed = async (feed, userId, db) => {
    const duels = [];

    for (const entry of feed.entries) {
        const payload = JSON.parse(entry.payload);

        if (entry.type === 11 && !EXCLUDED_GAME_MODES.has(payload.gameMode)) {
            await downloadDuel(duels, payload, entry.time, userId, db);
        }

        if (entry.type === 7) {
            // A batch of activity entries
            const batch = JSON.parse(entry.payload);
            for (const item of batch) {
                if (item.type === 11) {
                    await downloadDuel(duels, item.payload, item.time, userId, db);
                }
            }
        }
    }

    // On the last retrievable page of activity the paginationToken is null
    let toDate = THE_INFINITE_PAST;
    if (feed.paginationToken) {
        const token = JSON.parse(atob(feed.paginationToken));
        toDate = new Date(token.Created.S);
    }

    return { duels, toDate };
};


// ---------------------------------------------------------------------------
// IndexedDB helpers
// ---------------------------------------------------------------------------

/**
 * Opens (and if necessary creates) the IndexedDB database for this userscript.
 * On first run, creates two object stores per user:
 *   - `duels_{userId}`: stores processed duel records, indexed by opponent, game mode, and time.
 *   - `intervals_{userId}`: tracks which date ranges of feed history have already been downloaded,
 *     so future updates only fetch the gaps rather than re-downloading everything.
 */
const openDB = async (userId) => {
    const request = indexedDB.open('userscript_unranked_duels', DATABASE_VERSION);

    request.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (event.oldVersion < 1) {
            const duelsStore = db.createObjectStore(`duels_${userId}`, { keyPath: 'gameId' });
            db.createObjectStore(`intervals_${userId}`, { keyPath: 'from' });
            duelsStore.createIndex('opponentIndex', 'opponent', { unique: false });
            duelsStore.createIndex('gameModeOpponentIndex', ['opponent', 'gameMode'], { unique: false });
            duelsStore.createIndex('timeOpponentIndex', ['opponent', 'time'], { unique: false });
            duelsStore.createIndex('timeGameModeOpponentIndex', ['opponent', 'gameMode', 'time'], { unique: false });
            duelsStore.createIndex('timeIndex', 'time', { unique: false });
            duelsStore.createIndex('timeGameModeIndex', ['gameMode', 'time'], { unique: false });
        }
    };

    return new Promise((resolve, reject) => {
        request.onsuccess = (event) => resolve(event.target.result);
        request.onerror = (event) => reject(event);
    });
};


/** Wraps an IndexedDB request in a promise, resolving with the result or rejecting on error. */
const fetchResult = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = (event) => reject(event);
});


/** Returns true if the given IndexedDB store or index contains at least one record matching `key`. */
const hasKey = async (storeOrIndex, key) =>
    (await fetchResult(storeOrIndex.count(key))) > 0;


// ---------------------------------------------------------------------------
// Database fetch / gap management
// ---------------------------------------------------------------------------

/**
 * Paginates through the user's activity feed from `fromDate` backward in time,
 * downloading and storing all unranked duels until `toDate` is reached or the
 * feed is exhausted. Each page's duels are written to IndexedDB, and the covered
 * interval is recorded so it won't be re-downloaded in future updates.
 */
const fetchDuels = async (userId, fromDate, toDate) => {
    const db = await openDB(userId);
    let currentFromDate = new Date(fromDate);

    while (true) {
        console.log('Fetching duels from', currentFromDate);
        const feed = await fetchFeed(userId, currentFromDate);
        const feedData = await processFeed(feed, userId, db);

        const tx = db.transaction([`duels_${userId}`, `intervals_${userId}`], 'readwrite');
        const duelsStore = tx.objectStore(`duels_${userId}`);
        for (const duel of feedData.duels) duelsStore.put(duel);
        tx.objectStore(`intervals_${userId}`).put({ from: fromDate, to: feedData.toDate });

        currentFromDate = feedData.toDate;
        console.log('Paged to', currentFromDate);

        if (currentFromDate === THE_INFINITE_PAST || (toDate && currentFromDate <= toDate)) break;
    }
};


/**
 * Scans the stored download intervals in reverse chronological order and identifies
 * any date ranges that haven't been fetched yet (gaps between intervals).
 * Also returns the outermost boundaries of the known history:
 *   - `top`: the most recent date that has been downloaded
 *   - `bottom`: the oldest date that has been downloaded
 * These are used by `updateDatabase` to decide what still needs to be fetched.
 */
const findHistoryGaps = async (userId) => {
    const db = await openDB(userId);
    const tx = db.transaction([`intervals_${userId}`], 'readonly');
    const intervalsStore = tx.objectStore(`intervals_${userId}`);

    return new Promise(resolve => {
        let currentInterval = null;
        const gaps = [];
        let top = THE_INFINITE_PAST;
        let bottom = THE_INFINITE_PAST;

        const cursorRequest = intervalsStore.openCursor(null, 'prev');
        cursorRequest.onsuccess = (event) => {
            const cursor = event.target.result;
            if (cursor) {
                const interval = cursor.value;
                if (top === THE_INFINITE_PAST) top = interval.from;
                if (!currentInterval) {
                    currentInterval = interval;
                } else if (interval.from >= currentInterval.to) {
                    currentInterval.to =
                        (interval.to === THE_INFINITE_PAST || currentInterval.to === THE_INFINITE_PAST)
                            ? THE_INFINITE_PAST
                            : new Date(Math.min(currentInterval.to, interval.to));
                } else {
                    gaps.push({ from: currentInterval.to, to: interval.from });
                    currentInterval = interval;
                }
                bottom = interval.to;
                cursor.continue();
            } else {
                resolve([gaps, top, bottom]);
            }
        };
    });
};


/** Returns the total number of solo duel records currently stored in IndexedDB for the given user. */
const countDuels = async (userId) => {
    const db = await openDB(userId);
    const tx = db.transaction([`duels_${userId}`], 'readonly');
    return { duels: await fetchResult(tx.objectStore(`duels_${userId}`).count()) };
};


/** Returns true if a database download is currently running (i.e. the download lock is held). */
const updateInProgress = async () => {
    const locks = await navigator.locks.query();
    return locks.held.some(lock => lock.name === 'userscript_unranked_duels_history_download');
};

// Two channels with the same name: one for sending, one for receiving.
// Using two instances ensures messages sent on this tab are also received on this tab.
const updateMessages = new BroadcastChannel('userscript_unranked_duels_history_messages');
const updateMessageReceiver = new BroadcastChannel('userscript_unranked_duels_history_messages');

/**
 * Listens for broadcast messages from `updateDatabase` (both on this tab and others).
 * On a 'stop' message (download complete), refreshes the visible stats UI so it
 * reflects any newly downloaded duels without requiring a page reload.
 */
updateMessageReceiver.addEventListener('message', (event) => {
    handleUpdateNotification();
    if (event.data === 'stop') {
        if (location.pathname.match(/^\/(..\/)?user\//)) runOnUserPage(true);
    }
});


let updateTimeout = null;

/**
 * Main database sync routine. Acquires an exclusive lock to prevent concurrent runs,
 * then finds all un-downloaded date range gaps in the history and fills them in.
 * If `forceUpdate` is true (or the last check was over RENEW_TIME_SECONDS ago),
 * also fetches any new duels since the last update.
 * Broadcasts 'start' and 'stop' messages so the UI can show/hide the update indicator,
 * and schedules the next automatic check via setTimeout.
 */
const updateDatabase = async (userId, forceUpdate = false) => {
    await navigator.locks.request('userscript_unranked_duels_history_download', async () => {
        updateMessages.postMessage('start');
        console.log('Updating duels history database...');

        const [gaps, top, bottom] = await findHistoryGaps(userId);
        const now = new Date();

        if (forceUpdate || new Date(Date.now() - 1000 * RENEW_TIME_SECONDS) > top) {
            gaps.unshift({ from: now, to: top });
        }
        if (top !== THE_INFINITE_PAST && bottom !== THE_INFINITE_PAST) {
            gaps.push({ from: bottom, to: THE_INFINITE_PAST });
        }

        for (const gap of gaps) {
            console.log('Downloading duels history gap:', gap);
            await fetchDuels(userId, gap.from, gap.to);
        }

        const counts = await countDuels(userId);
        const topForTimeout = forceUpdate ? now : top;
        console.log(`Duels history update complete. ${counts.duels} solo duels in store.`);
        console.log('Next routine check at', new Date(topForTimeout.getTime() + 1000 * RENEW_TIME_SECONDS));

        const nextCheck = topForTimeout.getTime() + 1000 * RENEW_TIME_SECONDS - now.getTime();
        if (updateTimeout) clearTimeout(updateTimeout);
        updateTimeout = setTimeout(() => updateDatabase(userId), nextCheck);
    });

    updateMessages.postMessage('stop');
};


fetchUserId().then(userId => {
    updateDatabase(userId);
    GM_registerMenuCommand('Update duels history now', () => updateDatabase(userId, true));
});

/**
 * Queries IndexedDB for all duels against a specific opponent and computes win/loss
 * statistics broken down by overall and each individual game mode.
 * @returns {{ overall, StandardDuels, NoMoveDuels, NmpzDuels }} — each with `wins` and `count`.
 */
const fetchStats = async (userId, opponentId) => {
    const db = await openDB(userId);
    const tx = db.transaction([`duels_${userId}`], 'readonly');
    const duelsStore = tx.objectStore(`duels_${userId}`);
    const duels = await fetchResult(duelsStore.index('opponentIndex').getAll(opponentId));

    let count = 0, wins = 0;
    const modeCount = { StandardDuels: 0, NoMoveDuels: 0, NmpzDuels: 0 };
    const modeWins  = { StandardDuels: 0, NoMoveDuels: 0, NmpzDuels: 0 };

    for (const duel of duels) {
        const lost = duel.winner === opponentId;
        count += 1;
        wins += lost ? 0 : 1;
        if (duel.gameMode in modeCount) {
            modeCount[duel.gameMode] += 1;
            modeWins[duel.gameMode]  += lost ? 0 : 1;
        }
    }

    const stats = { overall: { wins, count } };
    for (const mode of GAME_MODES) {
        stats[mode] = { wins: modeWins[mode], count: modeCount[mode] };
    }
    return stats;
};


/**
 * Retrieves recent duels against a specific opponent from IndexedDB,
 * ordered by most recent first. Optionally filters to a specific game mode.
 * Uses a compound index on [opponent, time] (or [opponent, gameMode, time]) with a
 * key range scan so results come back pre-sorted without needing a post-fetch sort.
 */
const fetchDuelList = async (userId, opponentId, gameMode = 'overall') => {
    const db = await openDB(userId);
    const tx = db.transaction(`duels_${userId}`, 'readonly');
    const duelsStore = tx.objectStore(`duels_${userId}`);
    const index = gameMode === 'overall'
        ? duelsStore.index('timeOpponentIndex')
        : duelsStore.index('timeGameModeOpponentIndex');

    const constantBound = gameMode === 'overall' ? [opponentId] : [opponentId, gameMode];
    const lowerBound = [...constantBound, ECMASCRIPT_MIN_TIME];
    const upperBound = [...constantBound, new Date()];
    const keyRange = IDBKeyRange.bound(lowerBound, upperBound);

    return new Promise(resolve => {
        const games = [];
        const cursorRequest = index.openCursor(keyRange, 'prev');
        cursorRequest.onsuccess = (event) => {
            const cursor = event.target.result;
            if (cursor) {
                games.push(cursor.value);
                cursor.continue();
            } else {
                resolve(games);
            }
        };
    });
};


/**
 * Fetches recent duel lists for all game modes against the given opponent in parallel.
 * Returns an object keyed by 'overall', 'StandardDuels', 'NoMoveDuels', and 'NmpzDuels'.
 */
const fetchDuelsByAllModes = async (userId, opponentId) => {
    console.log('Grabbing games from opponent:', opponentId);
    const [allGames, movingGames, noMoveGames, nmpzGames] = await Promise.all([
        fetchDuelList(userId, opponentId, 'overall'),
        fetchDuelList(userId, opponentId, 'StandardDuels'),
        fetchDuelList(userId, opponentId, 'NoMoveDuels'),
        fetchDuelList(userId, opponentId, 'NmpzDuels'),
    ]);
    return {
        overall: allGames,
        StandardDuels: movingGames,
        NoMoveDuels: noMoveGames,
        NmpzDuels: nmpzGames,
    };
};

/**
 * Exports all stored duel records to a JSON file and triggers a browser download.
 * The exported file can be re-imported via `importDuels` to restore the database
 * (e.g. after reinstalling the userscript or switching browsers).
 */
const createDownload = async (userId) => {
    const db = await openDB(userId);
    const tx = db.transaction([`duels_${userId}`]);
    const data = {
        version: DATABASE_VERSION,
        stores: { duels: await fetchResult(tx.objectStore(`duels_${userId}`).getAll()) },
    };
    const blob = new Blob([JSON.stringify(data)], { type: 'application/octet-stream' });
    const anchor = document.createElement('a');
    anchor.href = URL.createObjectURL(blob);
    anchor.download = `geoguessr_duels_history_${Date.now()}.json`;
    anchor.click();
};


/**
 * Opens a file picker prompting the user to select a previously exported duels JSON file.
 * Parses each duel entry, converts its timestamp back to a Date object, and upserts it
 * into the local IndexedDB store. Updates the status div with success/failure feedback
 * and the current duel count once the import completes.
 */
const importDuels = async (userId, databaseStatus) => {
    const filePicker = document.createElement('input');
    filePicker.type = 'file';
    filePicker.addEventListener('change', (event) => {
        const reader = new FileReader();
        reader.addEventListener('load', async () => {
            try {
                const json = JSON.parse(reader.result);
                const db = await openDB(userId);
                const tx = db.transaction([`duels_${userId}`], 'readwrite');
                const store = tx.objectStore(`duels_${userId}`);
                for (const entry of json.stores.duels) {
                    entry.time = new Date(entry.time);
                    store.put(entry);
                }
                databaseStatus.innerHTML = '<b>Import complete.</b><br>';
            } catch (err) {
                databaseStatus.innerHTML = '<b>Import failed. Is this a valid duels history export file?</b><br>';
                console.error('Duels history import error:', err);
            }
            const counts = await countDuels(userId);
            databaseStatus.innerHTML += `Solo duels: ${counts.duels}`;
        });
        reader.readAsText(event.target.files[0]);
    });
    filePicker.click();
};

/** Converts an internal game mode key into a human-readable display label. */
const formatGameMode = (gameMode) => {
    switch (gameMode) {
        case 'StandardDuels': return 'Unranked Moving';
        case 'NoMoveDuels':   return 'Unranked No Move';
        case 'NmpzDuels':     return 'Unranked NMPZ';
        default:              return gameMode;
    }
};


/** Creates a blank vertical spacer element using Geoguessr's native spacer CSS classes. */
const makeSpacer = (height) => {
    const spacer = document.createElement('div');
    spacer.className = `${cn('spacer_space__')} ${cn('spacer_height__')} ${USERSCRIPT_CUSTOM_SPACER_CLASS}`;
    spacer.style.cssText = `--height: ${height}`;
    return spacer;
};


/** Creates a styled section header element using Geoguessr's native header CSS classes. */
const makeSectionHeader = (title) => {
    const wrapper = document.createElement('div');
    wrapper.innerHTML =
        `<div class="${cn('section_sectionHeader___')} ${cn('section_sizeSmall__')} ${cn('section_variantLight__')}">
           <div class="${cn('bars_root__')} ${cn('bars_variantLight__')}">
             <span class="${cn('bars_content__')}"><h4>${title}</h4></span>
             <div class="${cn('bars_after__')}"></div>
           </div>
         </div>`;
    return wrapper;
};


/** Creates a styled button element using Geoguessr's native secondary button CSS classes. */
const makeButton = (label) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = label;
    button.className = `${cn('button_button__')} ${cn('button_variantSecondary__')}`;
    button.style.margin = '1rem';
    return button;
};


/**
 * Creates a single stat column containing a label and two value elements (primary and secondary).
 * Uses Geoguessr's native flex and label CSS classes so it blends with the existing UI.
 * `greyLabel` controls whether the label uses a muted white or an orange accent colour.
 * Returns [containerDiv, primaryValueLabel, secondaryValueLabel] for later content injection.
 */
const makeDataDiv = (label, greyLabel = true) => {
    const div = document.createElement('div');
    div.style.cssText = '--direction: column; --gap: 4; --justify: center; --align: flex-start';
    div.className = [
        cn('flex_flex__'), cn('flex_direction__'), cn('flex_gap__'),
        cn('flex_justify__'), cn('flex_align__'), USERSCRIPT_DATA_ELEMENT_CLASS,
    ].join(' ');

    const labelEl = document.createElement('label');
    labelEl.className = [
        cn('label_label__'),
        greyLabel ? cn('shared_white60Variant__') : cn('shared_orange50Variant__'),
        cn('shared_boldWeight__'), cn('label_italic__'), cn('label_uppercase__'),
    ].join(' ');
    labelEl.style.cssText = '--fs: var(--font-size-9); --lh: var(--line-height-9)';
    labelEl.innerHTML = label;

    const [primaryVal, secondaryVal] = [document.createElement('label'), document.createElement('label')];
    for (const el of [primaryVal, secondaryVal]) {
        el.classList.add(cn('label_label__'), cn('shared_boldWeight__'), cn('label_italic__'), cn('label_uppercase__'));
    }
    primaryVal.style.cssText   = '--fs: var(--font-size-16); --lh: var(--line-height-16)';
    secondaryVal.style.cssText = '--fs: var(--font-size-12); --lh: var(--line-height-12)';

    div.append(labelEl, primaryVal, secondaryVal);
    return [div, primaryVal, secondaryVal];
};


/**
 * Creates the floating popup container that displays the recent games list on hover.
 * Uses `position: fixed` and the maximum possible z-index so it always renders above
 * all other page elements regardless of ancestor stacking contexts.
 * Starts hidden via the inactive class; visibility is toggled by CSS on parent hover.
 */
const makeGamesDiv = () => {
    const div = document.createElement('div');
    div.className = `${cn('multiplayer_ratingBox__')} ${USERSCRIPT_GAME_LIST_CLASS_INACTIVE}`;

    // Modern card-style popup
    Object.assign(div.style, {
        padding: '0',
        position: 'fixed',
        zIndex: 2147483647, // maximum possible z-index, ensures it's above all page elements
        minWidth: '340px',
        maxHeight: '420px',
        overflowY: 'auto',
        borderRadius: '10px',
        boxShadow: '0 8px 32px rgba(0,0,0,0.45)',
        background: 'linear-gradient(135deg, #1a1a2e 0%, #16213e 100%)',
        border: '1px solid rgba(255,255,255,0.08)',
        backdropFilter: 'blur(8px)',
    });

    return div;
};


/**
 * Builds the full stats data block inserted into the opponent's profile page.
 * Creates one stat column for overall results and one for each game mode,
 * each paired with its own games popup div.
 * Returns [dataBlockDiv, valueDivs, gamesDivs] so callers can fill in the data separately.
 */
const makeDataBlockDiv = () => {
    const dataBlockDiv = document.createElement('div');
    dataBlockDiv.className = `${cn('daily-challenge-streak_root__')} ${USERSCRIPT_DATA_BLOCK_CLASS}`;
    dataBlockDiv.style.transform = 'none'; // disable the inherited zoom animation on hover
    dataBlockDiv.style.isolation = 'isolate'; // create a new stacking context so children can escape it via fixed positioning

    const valueDivs = { score: {}, balance: {} };
    const gamesDivs = {};

    const addMode = (modeKey, isOverall) => {
        const label = isOverall ? 'Score' : formatGameMode(modeKey);
        const [modeDiv, scoreEl, balanceEl] = makeDataDiv(label, !isOverall);
        valueDivs.score[modeKey]   = scoreEl;
        valueDivs.balance[modeKey] = balanceEl;
        gamesDivs[modeKey] = makeGamesDiv();
        modeDiv.append(gamesDivs[modeKey]);
        dataBlockDiv.append(modeDiv);
    };

    addMode('overall', true);
    for (const mode of GAME_MODES) addMode(mode, false);

    return [dataBlockDiv, valueDivs, gamesDivs];
};


/**
 * Populates the win–loss score labels in the data block with live stats data.
 * Iterates over all game modes (including overall) and sets each label's text
 * to "wins–losses" format (e.g. "7–3").
 */
const fillDataBlock = (valueDivs, stats) => {
    for (const gameMode of ['overall', ...GAME_MODES]) {
        const { wins, count } = stats[gameMode];
        valueDivs.score[gameMode].innerHTML = `${wins}&ndash;${count - wins}`;
    }
};


/**
 * Renders the list of recent games into a popup div.
 * Each game is shown as a clickable row linking to its summary page, colour-coded
 * green for wins and red for losses. When viewing the 'overall' mode, each row also
 * shows which specific game mode it was played in.
 */
const fillGames = (div, gameMode, games, opponentId) => {
    const isSpecificMode = gameMode !== 'overall' && games.length > 0;
    const modeLabel = isSpecificMode ? formatGameMode(games[0].gameMode) : '';

    // Header
    div.innerHTML = `
      <div style="
        padding: 10px 14px 6px;
        font-size: 11px;
        font-weight: 700;
        letter-spacing: 0.08em;
        text-transform: uppercase;
        color: rgba(255,255,255,0.45);
        border-bottom: 1px solid rgba(255,255,255,0.07);
        margin-bottom: 4px;
      ">Most recent games${modeLabel ? ` · ${modeLabel}` : ''}</div>`;

    if (games.length === 0) {
        div.innerHTML += `<div style="padding: 12px 14px; color: rgba(255,255,255,0.35); font-size: 12px;">No games found</div>`;
        return;
    }

    for (const game of games) {
        const lost = game.winner === opponentId;
        const outcomeColor = lost ? '#e94560' : '#4ade80';
        const outcomeLabel = lost ? 'Lost' : 'Won';
        const rowBg = lost ? 'rgba(233,69,96,0.06)' : 'rgba(74,222,128,0.05)';
        const gameModeText = gameMode === 'overall' ? `<span style="color:rgba(255,255,255,0.4);font-size:11px;">${formatGameMode(game.gameMode)}</span>` : '';

        div.innerHTML += `
          <a href="https://www.geoguessr.com/duels/${game.gameId}/summary"
             style="
               display: flex;
               align-items: center;
               justify-content: space-between;
               padding: 7px 14px;
               text-decoration: none;
               gap: 10px;
               background: ${rowBg};
               border-bottom: 1px solid rgba(255,255,255,0.04);
               transition: background 0.15s;
             "
             onmouseover="this.style.background='rgba(255,255,255,0.06)'"
             onmouseout="this.style.background='${rowBg}'"
          >
            <span style="color:rgba(255,255,255,0.75);font-size:12px;flex:1;white-space:nowrap;">
              ${game.time.toLocaleString()}
            </span>
            ${gameModeText}
            <span style="
              font-weight: 700;
              font-size: 12px;
              color: ${outcomeColor};
              min-width: 32px;
              text-align: right;
            ">${outcomeLabel}</span>
          </a>`;
    }
};


/**
 * Activates or deactivates each game mode's popup div based on whether any games exist
 * for that mode. Active divs are populated with game rows via `fillGames`; inactive
 * divs are hidden by swapping the active/inactive CSS class.
 */
const fillGamesDivs = (gamesDivs, games, opponentId) => {
    for (const gameMode of ['overall', ...GAME_MODES]) {
        const div = gamesDivs[gameMode];
        if (games[gameMode].length > 0) {
            div.classList.remove(USERSCRIPT_GAME_LIST_CLASS_INACTIVE);
            div.classList.add(USERSCRIPT_GAME_LIST_CLASS);
            fillGames(div, gameMode, games[gameMode], opponentId);
        } else {
            div.classList.remove(USERSCRIPT_GAME_LIST_CLASS);
            div.classList.add(USERSCRIPT_GAME_LIST_CLASS_INACTIVE);
        }
    }
};


/**
 * Creates a small inline status div showing the current number of duels stored in
 * IndexedDB. Displayed on the user's own profile page alongside the import/export buttons.
 */
const makeDatabaseStatus = async (userId) => {
    const div = document.createElement('div');
    Object.assign(div.style, {
        display: 'inline-block',
        margin: '1rem',
        textAlign: 'left',
        verticalAlign: 'middle',
    });
    const { duels } = await countDuels(userId);
    div.innerHTML = `<b>Duels in database</b><br>Solo duels: ${duels}`;
    return div;
};

let lastOpponentId = null;

/**
 * Runs when visiting another user's profile page. Extracts the opponent's user ID from
 * the URL, fetches head-to-head stats and recent games from IndexedDB, then injects the
 * stats data block into the page above the friend status section.
 * Skips re-rendering if the same opponent is already displayed, unless `forceRun` is true.
 * Uses a Web Lock to prevent concurrent renders from racing if the MutationObserver fires rapidly.
 */
const runOnUserPage = async (forceRun = false) => {
    const opponentId = location.pathname.split('/').pop();
    const insertHookElement = document.querySelector('.' + cn('friend-status_section__'));
    if (!insertHookElement) return;

    navigator.locks.request('userscript_unranked_duels_history', async () => {
        const dataBlock = document.querySelector('.' + USERSCRIPT_DATA_BLOCK_CLASS);
        if (!forceRun && opponentId === lastOpponentId && dataBlock) return;
        lastOpponentId = opponentId;

        if (dataBlock) dataBlock.remove();
        document.querySelectorAll('.' + USERSCRIPT_CUSTOM_SPACER_CLASS).forEach(el => el.remove());

        const userId = await fetchUserId();

        insertHookElement.insertAdjacentHTML('beforebegin', `
          <style>
            .${USERSCRIPT_GAME_LIST_CLASS_INACTIVE}, .${USERSCRIPT_GAME_LIST_CLASS} { display: none }
            .${USERSCRIPT_DATA_ELEMENT_CLASS}:hover .${USERSCRIPT_GAME_LIST_CLASS} { display: block }
          </style>`);

        const [stats, games] = await Promise.all([
            fetchStats(userId, opponentId),
            fetchDuelsByAllModes(userId, opponentId),
        ]);

        insertHookElement.insertAdjacentElement('beforebegin', makeSpacer(16));
        const [dataBlockDiv, valueDivs, gamesDivs] = makeDataBlockDiv();
        insertHookElement.insertAdjacentElement('beforebegin', dataBlockDiv);
        fillDataBlock(valueDivs, stats);
        fillGamesDivs(gamesDivs, games, opponentId);
        insertHookElement.insertAdjacentElement('beforebegin', makeSpacer(16));
    });
};

let lastHeaderHook = null;

/**
 * Shows or hides the "Updating unranked duels history..." notification in the site header.
 * Called whenever a broadcast message arrives, so the indicator stays in sync across tabs.
 * Adds the notification element if an update is in progress, removes it when done.
 * Uses a Web Lock to avoid duplicate insertions if the function is called concurrently.
 */
const handleUpdateNotification = async () => {
    const headerSection = document.querySelector('.' + cn('header-desktop_desktopSectionRight__'));
    if (!headerSection) return;

    const updating = await updateInProgress();
    const updateNotification = document.querySelector('.' + USERSCRIPT_UPDATE_NOTIFICATION_CLASS);

    if (Boolean(updateNotification) === updating) return;
    if (updateNotification && !updating) {
        updateNotification.remove();
        return;
    }

    navigator.locks.request('userscript_unranked_duels_history_download_notification', async () => {
        if (updating && headerSection === lastHeaderHook) return;
        lastHeaderHook = headerSection;
        headerSection.insertAdjacentHTML(
            'afterbegin',
            `<div class="${USERSCRIPT_UPDATE_NOTIFICATION_CLASS}">Updating unranked duels history... \u23F3</div>`,
        );
    });
};

/**
 * Main entry point, called on every DOM mutation by the MutationObserver below.
 * Waits for Geoguessr's obfuscated CSS class names to be scanned, then delegates
 * to the appropriate page handler based on the current URL path.
 */
const run = async () => {
    scanStyles().then(() => {
        handleUpdateNotification();
        if (location.pathname.match(/^\/(..\/)?user\//)) runOnUserPage();
    });
};

new MutationObserver(run).observe(document.body, { subtree: true, childList: true });
run();