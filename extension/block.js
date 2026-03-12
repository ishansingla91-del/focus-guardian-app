"use strict";
document.addEventListener('DOMContentLoaded', () => {
    const phrase = "I am in control of my goals.";
    const btn = document.getElementById('action-btn');
    const input = document.getElementById('commit-input');
    const timerDisplay = document.getElementById('timer-box');

    let timeLeft = 10;
    const countdown = setInterval(() => {
        timeLeft--;
        timerDisplay.innerText = timeLeft;
        if (timeLeft <= 0) {
            clearInterval(countdown);
            timerDisplay.style.display = 'none';
            document.getElementById('challenge-box').style.display = 'block';
        }
    }, 1000);

    input.addEventListener('input', (e) => {
        if (e.target.value.trim() === phrase) {
            btn.disabled = false;
            btn.innerText = "Challenge Complete - Return";
        }
    });

    btn.addEventListener('click', () => {
        window.location.href = "https://www.youtube.com/results?search_query=educational+lectures";
    });
});