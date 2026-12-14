// -- Environment Config -------------------------------------------------------
// Decides which backend every page talks to. This is the only place to change it.
//
//   Page served by the backend itself (port 5000, or its Cloudflare tunnel
//   address)                  -> that same address.
//   Page opened on this computer some other way (VS Code Live Server on
//   localhost / 127.0.0.1, or a file:// page)
//                             -> the local backend, http://localhost:5000
//   Anywhere else (Cloudflare Pages)
//                             -> DEPLOYED_API below.
//
// Locally, "npm run dev" in Worker/ (or the old START-DEV.bat / Docker) serves
// the API on http://localhost:5000.
//
// DEPLOYED_API is the Cloudflare Worker (Worker/). "npm run setup" in Worker/
// writes it here; redeploy the frontend afterwards. Nothing else needs editing.
(function () {
    var DEPLOYED_API = 'https://mods-miller-focused-downloadable.trycloudflare.com';
    var LOCAL_API = 'http://localhost:5000';

    var host = location.hostname;
    var onThisComputer = location.protocol === 'file:'
        || host === 'localhost' || host === '127.0.0.1' || host === '[::1]';

    if (location.port === '5000' || /\.trycloudflare\.com$/i.test(host)) {
        // The page is served by the backend itself: use that same address.
        window.__API_BASE__ = location.origin;
    } else if (onThisComputer) {
        // Served by another local tool (e.g. VS Code Live Server).
        window.__API_BASE__ = LOCAL_API;
    } else {
        window.__API_BASE__ = DEPLOYED_API;
    }
})();
