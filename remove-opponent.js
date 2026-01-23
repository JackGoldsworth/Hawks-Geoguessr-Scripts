// ==UserScript==
// @name         Geoguessr remove Player
// @namespace    http://tampermonkey.net/
// @version      0.1.0
// @description  Removes your opponent from the Geoguessr UI
// @author       Hawk
// @match        https://www.geoguessr.com/*
// @icon         https://www.google.com/s2/favicons?sz=64&domain=geoguessr.com
// @license      MIT
// @require      https://greasyfork.org/scripts/460322-geoguessr-styles-scan/code/Geoguessr%20Styles%20Scan.js?version=1408713
// ==/UserScript==

const UNKNOWN_PLAYER = "Unknown Player";
function init() {
    const observer = new MutationObserver(() => {
        const playerNickNameAfterGuess = document.querySelector('div[class^="player-stats-card_actualNick__"]');
        // Avoid having the observer retrigger itself.
        if (playerNickNameAfterGuess && playerNickNameAfterGuess.textContent !== UNKNOWN_PLAYER) {
            playerNickNameAfterGuess.textContent = UNKNOWN_PLAYER;
        }

        const avatarCameraAfterGuess = document.querySelector('div[class^="post-guess-player-spectator_avatarCam"]');
        if (avatarCameraAfterGuess && avatarCameraAfterGuess.innerHTML !== "") {
            avatarCameraAfterGuess.innerHTML = "";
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
