// ==UserScript==
// @name         Geoguessr remove ELO
// @namespace    http://tampermonkey.net/
// @version      0.1.0
// @description  Removes your elo from the Geoguessr UI
// @author       Hawk
// @match        https://www.geoguessr.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=geoguessr.com
// @license      MIT
// @require      https://greasyfork.org/scripts/460322-geoguessr-styles-scan/code/Geoguessr%20Styles%20Scan.js?version=1408713
// ==/UserScript==

const UNKNOWN_RATING = "Unknown Rating";
const UNKNOWN_RANK = "Unknown Rank";

function init() {
    const observer = new MutationObserver(() => {
        const ratingHeaderInDuelsMenu = document.querySelector('div[class^="division-header_rating__"]');
        // Avoid having the observer retrigger itself.
        if (ratingHeaderInDuelsMenu && ratingHeaderInDuelsMenu.textContent !== UNKNOWN_RATING) {
            ratingHeaderInDuelsMenu.textContent = UNKNOWN_RATING;
        }

        const rankHeaderInDuelsMenu = document.querySelector('div[class^="division-header_rank__"]');
        if (rankHeaderInDuelsMenu && rankHeaderInDuelsMenu.textContent !== UNKNOWN_RANK) {
            rankHeaderInDuelsMenu.textContent = UNKNOWN_RANK;
        }

        const ratingInStatsMenu = document.querySelectorAll('div[class^="ranked-stats-modal_ratingItem__"]');
        for (let i = 0; i < ratingInStatsMenu.length; i++) {
            const rating = ratingInStatsMenu[i];
            if (rating.textContent !== UNKNOWN_RATING) {
                rating.textContent = UNKNOWN_RATING;
            }
        }

        const leaderBoardRating = document.querySelectorAll('div[class^="row_points__"]');
        for (let i = 0; i < leaderBoardRating.length; i++) {
            const rating = leaderBoardRating[i];
            if (rating.textContent !== UNKNOWN_RATING) {
                rating.textContent = UNKNOWN_RATING;
            }
        }

        const gameHistoryPlayerColumnRating = document.querySelectorAll('div[class^="game-history-player-column_rating__"]');
        for (let i = 0; i < gameHistoryPlayerColumnRating.length; i++) {
            const rating = gameHistoryPlayerColumnRating[i];
            if (rating.textContent !== UNKNOWN_RATING) {
                rating.textContent = UNKNOWN_RATING;
            }
        }

        const rankedLeaderboard = document.querySelector('div[class^="ranked-leaderboard_leaderboardContainer__"]');
        if (rankedLeaderboard && rankedLeaderboard.innerHTML !== "") {
            rankedLeaderboard.innerHTML = "";
        }
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            observer.observe(document.querySelector('#__next'), { subtree: true, childList: true });
        });
    } else {
        observer.observe(document.querySelector('#__next'), { subtree: true, childList: true });
    }
}

init();
