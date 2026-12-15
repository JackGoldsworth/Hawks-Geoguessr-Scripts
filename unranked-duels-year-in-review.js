// ==UserScript==
// @name         Geoguessr unranked duels year in review
// @namespace    http://tampermonkey.net/
// @version      0.1.1
// @description  Display a year in review for your locally stored unranked duels
// @author       Hawk
// @downloadURL  https://raw.githubusercontent.com/JackGoldsworth/Hawks-Geoguessr-Scripts/refs/heads/main/unranked-duels-year-in-review.js
// @updateURL    https://raw.githubusercontent.com/JackGoldsworth/Hawks-Geoguessr-Scripts/refs/heads/main/unranked-duels-year-in-review.js
// @match        https://www.geoguessr.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=geoguessr.com
// @license      MIT
// @grant        GM_registerMenuCommand
// ==/UserScript==

// Companion to "Geoguessr head-to-head unranked duel statistics". This script
// only reads that script's IndexedDB data; it does not download any duels.

const REVIEW_YEAR = 2026;
const DATABASE_NAME = 'userscript_unranked_duels';
const RECAP_ROOT_ID = '__userscript_unranked_year_in_review';
const GAME_MODES = ['StandardDuels', 'NoMoveDuels', 'NmpzDuels'];
const MONTH_NAMES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const numberFormat = new Intl.NumberFormat();


const fetchJSON = async (url) => {
    try {
        const response = await fetch(url, { credentials: 'include' });
        return response.ok ? response.json() : null;
    } catch {
        return null;
    }
};

const fetchProfile = async () => fetchJSON('https://www.geoguessr.com/api/v3/profiles');

const fetchResult = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
});

const openExistingDatabase = async () => {
    // Avoid creating an empty database while the history script is starting up.
    if (indexedDB.databases) {
        const databases = await indexedDB.databases();
        if (!databases.some(db => db.name === DATABASE_NAME)) return null;
    }

    return new Promise((resolve, reject) => {
        const request = indexedDB.open(DATABASE_NAME);
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
};

const fetchYearDuels = async (userId, year) => {
    const db = await openExistingDatabase();
    const storeName = `duels_${userId}`;
    if (!db) return [];
    if (!db.objectStoreNames.contains(storeName)) {
        db.close();
        return [];
    }

    try {
        const tx = db.transaction(storeName, 'readonly');
        const timeIndex = tx.objectStore(storeName).index('timeIndex');
        const start = new Date(year, 0, 1);
        const end = new Date(year + 1, 0, 1);
        const range = IDBKeyRange.bound(start, end, false, true);
        return await fetchResult(timeIndex.getAll(range));
    } finally {
        db.close();
    }
};

/** Computes all recap statistics from this year's finished, non-draw duels. */
const calculateReview = (duels, year) => {
    const orderedDuels = duels
        .map(duel => ({ ...duel, time: new Date(duel.time) }))
        .filter(duel => !Number.isNaN(duel.time.getTime()) && duel.time.getFullYear() === year)
        .sort((a, b) => a.time - b.time);

    const modes = Object.fromEntries(GAME_MODES.map(mode => [mode, { count: 0, wins: 0 }]));
    const opponents = new Map();
    const months = Array.from({ length: 12 }, () => ({ count: 0, wins: 0 }));
    const activeDays = new Set();
    let wins = 0;
    let longestWinStreak = 0;
    let longestLossStreak = 0;
    let currentResult = null;
    let currentStreak = 0;

    for (const duel of orderedDuels) {
        const won = duel.winner !== duel.opponent;
        const month = duel.time.getMonth();
        const day = `${duel.time.getFullYear()}-${month}-${duel.time.getDate()}`;

        wins += won ? 1 : 0;
        activeDays.add(day);
        months[month].count += 1;
        months[month].wins += won ? 1 : 0;

        if (duel.gameMode in modes) {
            modes[duel.gameMode].count += 1;
            modes[duel.gameMode].wins += won ? 1 : 0;
        }

        if (!opponents.has(duel.opponent)) {
            opponents.set(duel.opponent, { id: duel.opponent, nick: null, count: 0, wins: 0 });
        }
        const opponent = opponents.get(duel.opponent);
        opponent.count += 1;
        opponent.wins += won ? 1 : 0;

        if (currentResult === won) {
            currentStreak += 1;
        } else {
            currentResult = won;
            currentStreak = 1;
        }
        if (won) longestWinStreak = Math.max(longestWinStreak, currentStreak);
        else longestLossStreak = Math.max(longestLossStreak, currentStreak);
    }

    const topOpponents = [...opponents.values()]
        .sort((a, b) => b.count - a.count || b.wins - a.wins || a.id.localeCompare(b.id))
        .slice(0, 3);
    const busiestMonth = months.reduce((best, current, index) =>
        current.count > months[best].count ? index : best, 0);

    return {
        year,
        count: orderedDuels.length,
        wins,
        losses: orderedDuels.length - wins,
        activeDays: activeDays.size,
        uniqueOpponents: opponents.size,
        modes,
        months,
        busiestMonth,
        longestWinStreak,
        longestLossStreak,
        topOpponents,
    };
};

const formatGameMode = (mode) => ({
    StandardDuels: 'Moving',
    NoMoveDuels: 'No Move',
    NmpzDuels: 'NMPZ',
}[mode] || mode);

const winRate = (wins, count) => count ? Math.round(100 * wins / count) : 0;

const escapeHTML = (value) => {
    const div = document.createElement('div');
    div.textContent = String(value);
    return div.innerHTML;
};

const STYLE = `
    #${RECAP_ROOT_ID} {
        --ink: #17162b;
        --paper: #fff9e9;
        --purple: #7950e5;
        --lime: #dcff70;
        --mint: #64efcd;
        --coral: #ff735a;
        position: fixed;
        inset: 0;
        z-index: 2147483646;
        overflow-y: auto;
        background: var(--ink);
        color: var(--paper);
        font-family: 'GeoGuessr', 'Arial Black', Arial, sans-serif;
        font-style: italic;
        line-height: 1.35;
    }
    #${RECAP_ROOT_ID} * { box-sizing: border-box; }
    #${RECAP_ROOT_ID} a { color: inherit; }
    #${RECAP_ROOT_ID} .ur-page { min-height: 100%; overflow: hidden; }
    #${RECAP_ROOT_ID} .ur-wrap { width: min(1100px, calc(100% - 40px)); margin: 0 auto; }
    #${RECAP_ROOT_ID} .ur-topbar {
        display: flex;
        justify-content: space-between;
        align-items: center;
        padding: 24px 0;
        font-size: 12px;
        letter-spacing: .08em;
        text-transform: uppercase;
    }
    #${RECAP_ROOT_ID} .ur-home { text-decoration: none; opacity: .75; }
    #${RECAP_ROOT_ID} .ur-home:hover { opacity: 1; }
    #${RECAP_ROOT_ID} .ur-tag {
        padding: 6px 12px;
        border: 1px solid #ffffff40;
        border-radius: 999px;
    }
    #${RECAP_ROOT_ID} .ur-hero {
        position: relative;
        padding: 70px 0 90px;
        text-align: center;
        background:
            radial-gradient(circle at 15% 25%, #7950e599 0, transparent 32%),
            radial-gradient(circle at 85% 70%, #ff735a55 0, transparent 30%);
    }
    #${RECAP_ROOT_ID} .ur-year {
        margin: 0;
        color: var(--lime);
        font-size: clamp(80px, 18vw, 190px);
        line-height: .8;
        letter-spacing: -.07em;
        text-shadow: 8px 8px 0 #7950e5;
    }
    #${RECAP_ROOT_ID} .ur-title {
        margin: 26px 0 0;
        font-size: clamp(32px, 6vw, 66px);
        line-height: .95;
        letter-spacing: -.04em;
        text-transform: uppercase;
    }
    #${RECAP_ROOT_ID} .ur-subtitle { margin: 22px 0 0; opacity: .7; font-size: 15px; }
    #${RECAP_ROOT_ID} .ur-hero-stats {
        display: grid;
        grid-template-columns: repeat(3, 1fr);
        gap: 14px;
        margin-top: 48px;
        text-align: left;
    }
    #${RECAP_ROOT_ID} .ur-hero-stat {
        padding: 24px;
        border: 1px solid #ffffff20;
        border-radius: 16px;
        background: #ffffff0a;
        backdrop-filter: blur(8px);
    }
    #${RECAP_ROOT_ID} .ur-value { display: block; font-size: clamp(30px, 5vw, 50px); line-height: 1; }
    #${RECAP_ROOT_ID} .ur-label {
        display: block;
        margin-top: 10px;
        font-size: 11px;
        letter-spacing: .09em;
        text-transform: uppercase;
        opacity: .65;
    }
    #${RECAP_ROOT_ID} .ur-section { padding: 76px 0; color: var(--ink); }
    #${RECAP_ROOT_ID} .ur-section:nth-of-type(odd) { background: var(--paper); }
    #${RECAP_ROOT_ID} .ur-section:nth-of-type(even) { background: var(--lime); }
    #${RECAP_ROOT_ID} .ur-section.ur-purple { background: var(--purple); color: var(--paper); }
    #${RECAP_ROOT_ID} .ur-section.ur-coral { background: var(--coral); }
    #${RECAP_ROOT_ID} .ur-kicker {
        margin: 0 0 8px;
        font-size: 11px;
        letter-spacing: .12em;
        text-transform: uppercase;
        opacity: .65;
    }
    #${RECAP_ROOT_ID} .ur-heading {
        margin: 0 0 36px;
        font-size: clamp(32px, 5vw, 54px);
        line-height: 1;
        letter-spacing: -.035em;
        text-transform: uppercase;
    }
    #${RECAP_ROOT_ID} .ur-record-layout { display: grid; grid-template-columns: 240px 1fr; gap: 56px; align-items: center; }
    #${RECAP_ROOT_ID} .ur-donut {
        display: grid;
        place-items: center;
        width: 220px;
        aspect-ratio: 1;
        margin: auto;
        border-radius: 50%;
        background: conic-gradient(var(--purple) var(--win-angle), var(--coral) 0);
        box-shadow: 10px 10px 0 #17162b18;
    }
    #${RECAP_ROOT_ID} .ur-donut::before {
        content: '';
        grid-area: 1 / 1;
        width: 72%;
        aspect-ratio: 1;
        border-radius: 50%;
        background: var(--paper);
    }
    #${RECAP_ROOT_ID} .ur-donut-text { z-index: 1; grid-area: 1 / 1; text-align: center; }
    #${RECAP_ROOT_ID} .ur-donut-text strong { display: block; font-size: 45px; line-height: 1; }
    #${RECAP_ROOT_ID} .ur-donut-text span { font-size: 11px; text-transform: uppercase; }
    #${RECAP_ROOT_ID} .ur-record-number { font-size: clamp(58px, 10vw, 110px); line-height: 1; letter-spacing: -.06em; }
    #${RECAP_ROOT_ID} .ur-record-caption { margin: 12px 0 0; font-size: 18px; opacity: .65; }
    #${RECAP_ROOT_ID} .ur-mini-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 28px; }
    #${RECAP_ROOT_ID} .ur-mini-card { padding: 20px; border: 2px solid var(--ink); border-radius: 12px; }
    #${RECAP_ROOT_ID} .ur-mini-card strong { display: block; font-size: 34px; }
    #${RECAP_ROOT_ID} .ur-mini-card span { font-size: 11px; text-transform: uppercase; }
    #${RECAP_ROOT_ID} .ur-modes { display: grid; grid-template-columns: repeat(3, 1fr); gap: 18px; }
    #${RECAP_ROOT_ID} .ur-mode { padding: 28px; border-radius: 16px; background: var(--ink); color: var(--paper); }
    #${RECAP_ROOT_ID} .ur-mode:nth-child(2) { background: #472c94; }
    #${RECAP_ROOT_ID} .ur-mode:nth-child(3) { background: #b74338; }
    #${RECAP_ROOT_ID} .ur-mode-name { font-size: 13px; letter-spacing: .08em; text-transform: uppercase; opacity: .75; }
    #${RECAP_ROOT_ID} .ur-mode-games { display: block; margin: 18px 0 8px; font-size: 62px; line-height: 1; }
    #${RECAP_ROOT_ID} .ur-mode-record { font-size: 16px; }
    #${RECAP_ROOT_ID} .ur-track { height: 7px; margin: 24px 0 10px; overflow: hidden; border-radius: 99px; background: #ffffff24; }
    #${RECAP_ROOT_ID} .ur-fill { height: 100%; border-radius: inherit; background: var(--mint); }
    #${RECAP_ROOT_ID} .ur-win-label { font-size: 11px; text-transform: uppercase; opacity: .7; }
    #${RECAP_ROOT_ID} .ur-rivals { display: grid; gap: 12px; }
    #${RECAP_ROOT_ID} .ur-rival {
        display: grid;
        grid-template-columns: 54px 1fr auto auto;
        align-items: center;
        gap: 20px;
        padding: 20px 24px;
        border: 2px solid var(--ink);
        border-radius: 14px;
        text-decoration: none;
        background: #fff9e930;
        transition: transform .15s, background .15s;
    }
    #${RECAP_ROOT_ID} .ur-rival:hover { transform: translateX(5px); background: #fff9e970; }
    #${RECAP_ROOT_ID} .ur-rank { font-size: 28px; opacity: .35; }
    #${RECAP_ROOT_ID} .ur-nick { overflow: hidden; font-size: 21px; text-overflow: ellipsis; white-space: nowrap; }
    #${RECAP_ROOT_ID} .ur-rival-stat { min-width: 90px; text-align: right; }
    #${RECAP_ROOT_ID} .ur-rival-stat strong { display: block; font-size: 20px; }
    #${RECAP_ROOT_ID} .ur-rival-stat span { font-size: 10px; letter-spacing: .06em; text-transform: uppercase; opacity: .6; }
    #${RECAP_ROOT_ID} .ur-chart { display: grid; grid-template-columns: repeat(12, 1fr); gap: 10px; height: 240px; align-items: end; }
    #${RECAP_ROOT_ID} .ur-month { display: grid; grid-template-rows: 1fr 24px; gap: 10px; height: 100%; text-align: center; }
    #${RECAP_ROOT_ID} .ur-bar-space { display: flex; align-items: flex-end; justify-content: center; }
    #${RECAP_ROOT_ID} .ur-bar { position: relative; width: 100%; max-width: 52px; min-height: 4px; border-radius: 7px 7px 2px 2px; background: var(--purple); }
    #${RECAP_ROOT_ID} .ur-bar[data-busiest='true'] { background: var(--coral); }
    #${RECAP_ROOT_ID} .ur-bar-count { position: absolute; top: -24px; left: 50%; transform: translateX(-50%); font-size: 12px; }
    #${RECAP_ROOT_ID} .ur-month-name { font-size: 11px; text-transform: uppercase; opacity: .65; }
    #${RECAP_ROOT_ID} .ur-calendar-summary { margin: 32px 0 0; font-size: 18px; text-align: center; }
    #${RECAP_ROOT_ID} .ur-footer { padding: 32px 0 44px; text-align: center; font-size: 11px; opacity: .55; }
    #${RECAP_ROOT_ID} .ur-loading, #${RECAP_ROOT_ID} .ur-empty {
        display: grid;
        place-content: center;
        min-height: 100vh;
        padding: 30px;
        text-align: center;
        background: radial-gradient(circle at center, #472c94, var(--ink) 65%);
    }
    #${RECAP_ROOT_ID} .ur-loading strong, #${RECAP_ROOT_ID} .ur-empty strong { font-size: clamp(30px, 6vw, 60px); text-transform: uppercase; }
    #${RECAP_ROOT_ID} .ur-loading span, #${RECAP_ROOT_ID} .ur-empty p { margin-top: 16px; opacity: .65; }
    #${RECAP_ROOT_ID} .ur-empty a { display: inline-block; margin-top: 14px; }
    @media (max-width: 700px) {
        #${RECAP_ROOT_ID} .ur-wrap { width: min(100% - 26px, 1100px); }
        #${RECAP_ROOT_ID} .ur-hero { padding: 45px 0 60px; }
        #${RECAP_ROOT_ID} .ur-hero-stats, #${RECAP_ROOT_ID} .ur-modes { grid-template-columns: 1fr; }
        #${RECAP_ROOT_ID} .ur-record-layout { grid-template-columns: 1fr; gap: 38px; text-align: center; }
        #${RECAP_ROOT_ID} .ur-section { padding: 54px 0; }
        #${RECAP_ROOT_ID} .ur-rival { grid-template-columns: 34px 1fr auto; gap: 12px; padding: 16px; }
        #${RECAP_ROOT_ID} .ur-rival-stat:last-child { display: none; }
        #${RECAP_ROOT_ID} .ur-chart { gap: 4px; height: 190px; }
        #${RECAP_ROOT_ID} .ur-bar-count { display: none; }
        #${RECAP_ROOT_ID} .ur-month-name { font-size: 9px; }
    }
    @media (prefers-reduced-motion: reduce) {
        #${RECAP_ROOT_ID} .ur-rival { transition: none; }
    }
`;

const makeRoot = () => {
    const existing = document.getElementById(RECAP_ROOT_ID);
    if (existing) return existing;
    const root = document.createElement('div');
    root.id = RECAP_ROOT_ID;
    document.body.append(root);
    return root;
};

const renderMessage = (title, message, isError = false) => {
    const root = makeRoot();
    root.innerHTML = `
        <style>${STYLE}</style>
        <main class="${isError ? 'ur-empty' : 'ur-loading'}">
            <strong>${escapeHTML(title)}</strong>
            ${isError ? `<p>${escapeHTML(message)}</p><a href="/">Back to GeoGuessr</a>` : `<span>${escapeHTML(message)}</span>`}
        </main>`;
};

const renderReview = (review, profile) => {
    const rate = winRate(review.wins, review.count);
    const maxMonthCount = Math.max(...review.months.map(month => month.count), 1);
    const nick = profile?.user?.nick || 'Your';
    const busiestMonth = new Date(review.year, review.busiestMonth, 1)
        .toLocaleString('en', { month: 'long' });

    const modeCards = GAME_MODES.map(mode => {
        const stats = review.modes[mode];
        const modeRate = winRate(stats.wins, stats.count);
        return `
            <article class="ur-mode">
                <span class="ur-mode-name">Unranked ${formatGameMode(mode)}</span>
                <strong class="ur-mode-games">${numberFormat.format(stats.count)}</strong>
                <span class="ur-mode-record">${numberFormat.format(stats.wins)} won · ${numberFormat.format(stats.count - stats.wins)} lost</span>
                <div class="ur-track"><div class="ur-fill" style="width:${modeRate}%"></div></div>
                <span class="ur-win-label">${modeRate}% win rate</span>
            </article>`;
    }).join('');

    const rivalRows = review.topOpponents.map((opponent, index) => `
        <a class="ur-rival" href="/user/${encodeURIComponent(opponent.id)}">
            <span class="ur-rank">0${index + 1}</span>
            <span class="ur-nick">${escapeHTML(opponent.nick || `Player ${opponent.id.slice(0, 8)}`)}</span>
            <span class="ur-rival-stat"><strong>${numberFormat.format(opponent.count)}</strong><span>Duels</span></span>
            <span class="ur-rival-stat"><strong>${opponent.wins}–${opponent.count - opponent.wins}</strong><span>Your record</span></span>
        </a>`).join('');

    const monthBars = review.months.map((month, index) => `
        <div class="ur-month" title="${MONTH_NAMES[index]}: ${month.count} duels, ${month.wins} wins">
            <div class="ur-bar-space">
                <div class="ur-bar" data-busiest="${index === review.busiestMonth && month.count > 0}"
                     style="height:${Math.max(2, month.count / maxMonthCount * 100)}%">
                    ${month.count ? `<span class="ur-bar-count">${month.count}</span>` : ''}
                </div>
            </div>
            <span class="ur-month-name">${MONTH_NAMES[index]}</span>
        </div>`).join('');

    const root = makeRoot();
    root.innerHTML = `
        <style>${STYLE}</style>
        <div class="ur-page">
            <header class="ur-hero">
                <div class="ur-wrap">
                    <div class="ur-topbar"><a class="ur-home" href="/">← GeoGuessr</a><span class="ur-tag">Unofficial · Unranked only</span></div>
                    <p class="ur-year">${review.year}</p>
                    <h1 class="ur-title">Unranked Duels<br>Year in Review</h1>
                    <p class="ur-subtitle">${escapeHTML(nick)} · ${numberFormat.format(review.count)} duels · ${numberFormat.format(review.uniqueOpponents)} opponents</p>
                    <div class="ur-hero-stats">
                        <div class="ur-hero-stat"><strong class="ur-value">${numberFormat.format(review.count)}</strong><span class="ur-label">Unranked duels played</span></div>
                        <div class="ur-hero-stat"><strong class="ur-value">${rate}%</strong><span class="ur-label">Overall win rate</span></div>
                        <div class="ur-hero-stat"><strong class="ur-value">${numberFormat.format(review.activeDays)}</strong><span class="ur-label">Days in the battleground</span></div>
                    </div>
                </div>
            </header>
            <main>
                <section class="ur-section">
                    <div class="ur-wrap">
                        <p class="ur-kicker">The final score</p><h2 class="ur-heading">Your year in wins</h2>
                        <div class="ur-record-layout">
                            <div class="ur-donut" style="--win-angle:${rate * 3.6}deg"><div class="ur-donut-text"><strong>${rate}%</strong><span>Win rate</span></div></div>
                            <div>
                                <div class="ur-record-number">${review.wins}–${review.losses}</div>
                                <p class="ur-record-caption">${review.wins} wins · ${review.losses} losses</p>
                                <div class="ur-mini-grid">
                                    <div class="ur-mini-card"><strong>${review.longestWinStreak}</strong><span>Longest win streak</span></div>
                                    <div class="ur-mini-card"><strong>${review.longestLossStreak}</strong><span>Longest loss streak</span></div>
                                </div>
                            </div>
                        </div>
                    </div>
                </section>
                <section class="ur-section ur-purple">
                    <div class="ur-wrap"><p class="ur-kicker">Pick your poison</p><h2 class="ur-heading">Your duel battleground</h2><div class="ur-modes">${modeCards}</div></div>
                </section>
                <section class="ur-section ur-coral">
                    <div class="ur-wrap"><p class="ur-kicker">The familiar faces</p><h2 class="ur-heading">Your biggest rivalries</h2><div class="ur-rivals">${rivalRows}</div></div>
                </section>
                <section class="ur-section">
                    <div class="ur-wrap">
                        <p class="ur-kicker">Your ${review.year} calendar</p><h2 class="ur-heading">A year in the arena</h2>
                        <div class="ur-chart">${monthBars}</div>
                        <p class="ur-calendar-summary">Your busiest month was <strong>${busiestMonth}</strong>, with ${review.months[review.busiestMonth].count} unranked duels.</p>
                    </div>
                </section>
            </main>
            <footer class="ur-footer">Generated from your locally stored unranked duel history. Ranked and team duels are not included.</footer>
        </div>`;
};

const isReviewPath = () => /^\/(?:..\/)?unranked-duels-explored\/?$/.test(location.pathname);
let isRendering = false;

const run = async () => {
    if (!isReviewPath()) {
        document.getElementById(RECAP_ROOT_ID)?.remove();
        return;
    }
    if (isRendering || document.getElementById(RECAP_ROOT_ID)) return;
    if (!document.body) return;

    isRendering = true;
    renderMessage('Loading your unranked year…', 'Reading your local duel history');
    try {
        const profile = await fetchProfile();
        const userId = profile?.user?.id;
        if (!userId) throw new Error('No signed-in GeoGuessr profile was returned.');

        const duels = await fetchYearDuels(userId, REVIEW_YEAR);
        const review = calculateReview(duels, REVIEW_YEAR);
        if (review.count === 0) {
            renderMessage(
                `No unranked duels found for ${REVIEW_YEAR}`,
                'Let the unranked duel history script finish syncing, then reload this page. Ranked and team duels are not included.',
                true,
            );
            return;
        }

        await Promise.all(review.topOpponents.map(async opponent => {
            const user = await fetchJSON(`https://www.geoguessr.com/api/v3/users/${encodeURIComponent(opponent.id)}`);
            opponent.nick = user?.nick || null;
        }));
        renderReview(review, profile);
    } catch (error) {
        console.error('Unranked duels year in review:', error);
        renderMessage('Could not load your recap', 'Make sure you are signed in and the unranked duel history script is installed, then reload.', true);
    } finally {
        isRendering = false;
    }
};

GM_registerMenuCommand('Open unranked duels year in review', () => { location.href = '/unranked-duels-explored'; });

// Refresh once the companion history script completes a background sync.
const updateMessages = new BroadcastChannel('userscript_unranked_duels_history_messages');
updateMessages.addEventListener('message', event => {
    if (event.data === 'stop' && isReviewPath()) {
        document.getElementById(RECAP_ROOT_ID)?.remove();
        run();
    }
});

new MutationObserver(run).observe(document.documentElement, { childList: true, subtree: true });
run();
