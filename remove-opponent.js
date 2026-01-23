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
const SECOND_PLAYER = 1; // Second index of the array.

const init = () => {
    const observer = new MutationObserver(() => {
        removeOpponentFromPostGuessObservation();
        removeOpponentFromHealthBar();
        removeOpponentFromChatBar();
    });

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', () => {
            observer.observe(document.querySelector('#__next'), { subtree: true, childList: true });
        });
    } else {
        observer.observe(document.querySelector('#__next'), { subtree: true, childList: true });
    }
}

const removeOpponentFromPostGuessObservation = () => {
    const playerNickNameAfterGuess = document.querySelector('div[class^="player-stats-card_actualNick__"]');
    // Avoid having the observer retrigger itself.
    if (playerNickNameAfterGuess && playerNickNameAfterGuess.textContent !== UNKNOWN_PLAYER) {
        playerNickNameAfterGuess.textContent = UNKNOWN_PLAYER;
    }

    const avatarCameraAfterGuess = document.querySelector('div[class^="post-guess-player-spectator_avatarCam"]');
    if (avatarCameraAfterGuess && avatarCameraAfterGuess.innerHTML !== "") {
        avatarCameraAfterGuess.innerHTML = "";
    }
}

const removeOpponentFromHealthBar = () => {
    const healthBarNickName = document.querySelectorAll('div[class^="health-bar-2_nick__"]');
    if (healthBarNickName && healthBarNickName.length === 2 && healthBarNickName[SECOND_PLAYER].textContent !== UNKNOWN_PLAYER) {
        healthBarNickName[SECOND_PLAYER].textContent = UNKNOWN_PLAYER;
    }

    const healthBarAvatar = document.querySelectorAll('div[class^="health-bar-2_avatarContainer__"]');
    if (healthBarAvatar && healthBarAvatar.length === 2 && healthBarAvatar[SECOND_PLAYER].innerHTML !== "") {
        healthBarAvatar[SECOND_PLAYER].innerHTML = "";
    }

    const healthBarClubTag = document.querySelectorAll('div[class^="health-bar-2_clubTag__"]');
    if (healthBarClubTag && healthBarClubTag.length === 2 && healthBarClubTag[SECOND_PLAYER].innerHTML !== "") {
        healthBarClubTag[SECOND_PLAYER].innerHTML = "";
    }

    const healthBarFlag = document.querySelectorAll('div[class^="health-bar-2_flag__"]');
    if (healthBarFlag && healthBarClubTag.length === 2 && healthBarFlag[SECOND_PLAYER].innerHTML !== "") {
        healthBarFlag[SECOND_PLAYER].innerHTML = "";
    }
}

const removeOpponentFromChatBar = () => {
    const nameInChat = document.querySelectorAll('div[class^="chat-message_nick__"]');
    for (let i = 0; i < nameInChat.length; i++) {
        const name = nameInChat[i];
        if (name.textContent !== "You" && name.textContent !== UNKNOWN_PLAYER) {
            name.textContent = UNKNOWN_PLAYER;
        }
    }

    const avatarInChat = document.querySelectorAll('div[class^="chat-message_fullBodyAvatar__"]');
    for (let i = 0; i < avatarInChat.length; i++) {
        const avatar = avatarInChat[i];
        if (avatar.innerHTML !== "") {
            avatar.innerHTML = "";
        }
    }
}

init();