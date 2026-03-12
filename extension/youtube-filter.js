"use strict";
(() => {
    if (window.__fgYTLoaded) return;
    window.__fgYTLoaded = true;

    const EDU_WORDS = ["lecture", "tutorial", "class", "concept", "jee", "neet", "ncert", "physics", "chemistry", "biology", "math", "revision", "pyq"];
    const TRAPS = ["prank", "vlog", "roast", "reaction", "meme", "edit", "funny", "challenge", "shorts", "mrbeast", "speed"];

    const style = document.createElement('style');
    style.textContent = `
        ytd-reel-shelf-renderer, #masthead-ad, ytd-ad-slot-renderer { display: none !important; }
        .fg-distraction { opacity: 0.1 !important; pointer-events: none !important; filter: grayscale(1) blur(2px); }
    `;
    document.head.appendChild(style);

    const checkVideo = (title, channel) => {
        const t = (title || "").toLowerCase();
        const c = (channel || "").toLowerCase();
        if (TRAPS.some(w => t.includes(w) || c.includes(w))) return -1;
        if (EDU_WORDS.some(w => t.includes(w))) return 1;
        return 0;
    };

    const scan = () => {
        document.querySelectorAll("ytd-rich-item-renderer, ytd-video-renderer, ytd-compact-video-renderer").forEach(el => {
            if (el.hasAttribute('fg-checked')) return;
            const title = el.querySelector("#video-title")?.textContent;
            const channel = el.querySelector("#channel-name")?.textContent;
            if (title && checkVideo(title, channel) === -1) el.classList.add('fg-distraction');
            el.setAttribute('fg-checked', 'true');
        });

        if (location.pathname.includes('/watch')) {
            const watchTitle = document.querySelector('h1.ytd-watch-metadata')?.textContent;
            if (watchTitle && checkVideo(watchTitle, "") === -1) {
                location.replace(chrome.runtime.getURL("block.html?reason=distraction"));
            }
        }
    };

    const obs = new MutationObserver(scan);
    obs.observe(document.body, { childList: true, subtree: true });
})();