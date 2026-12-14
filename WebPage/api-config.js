// ── API Configuration ─────────────────────────────────────────────────────────
// Central place to manage the backend base URL and all endpoints.
// Resolution order for base URL:
// 1. window.__API_BASE__ (set in env.js — the single place to update the URL)
// 2. <meta name="api-base" content="..."> on the page (legacy fallback)
// 3. current origin when page is served over http(s)
// 4. localhost fallback when opened from file:// during local dev

function resolveBaseURL() {
    if (typeof window !== 'undefined' && window.__API_BASE__) {
        return String(window.__API_BASE__).replace(/\/+$/, '');
    }

    try {
        const meta = document.querySelector('meta[name="api-base"]');
        if (meta && meta.content) return meta.content.replace(/\/+$/, '');
    } catch (e) {}

    if (location.protocol === 'http:' || location.protocol === 'https:') {
        return location.origin.replace(/\/+$/, '');
    }

    return 'http://localhost:5000';
}

const API_CONFIG = {
    baseURL: resolveBaseURL(),
};

// ── Endpoints ─────────────────────────────────────────────────────────────────
const API_ENDPOINTS = {
    // Auth
    register:    `${API_CONFIG.baseURL}/register`,
    login:       `${API_CONFIG.baseURL}/login`,
    googleAuth:  `${API_CONFIG.baseURL}/auth/google`,
    me:          `${API_CONFIG.baseURL}/auth/me`,
    logoutAll:   `${API_CONFIG.baseURL}/auth/logout-all`,

    // Games
    addGame:              `${API_CONFIG.baseURL}/addGame`,
    // Uploading a game: start (details + cover) → one PUT per file → finish
    uploadStart:          `${API_CONFIG.baseURL}/games/upload`,
    uploadFile: (id, path) => `${API_CONFIG.baseURL}/games/${encodeURIComponent(id)}/files/${String(path).split('/').map(encodeURIComponent).join('/')}`,
    uploadFinish: (id) => `${API_CONFIG.baseURL}/games/${encodeURIComponent(id)}/upload/finish`,
    gamesList:            `${API_CONFIG.baseURL}/games`,
    gameById:  (id) =>   `${API_CONFIG.baseURL}/games/${id}`,
    playGame:  (id) =>   `${API_CONFIG.baseURL}/play/${id}`,
    downloadGame: (id) => `${API_CONFIG.baseURL}/download/${id}`,

    // User / Profile
    userProfile: (id) => `${API_CONFIG.baseURL}/profile/${id}`,
    userPicture: (id) => `${API_CONFIG.baseURL}/profile/${id}/picture`,
    userPassword:(id) => `${API_CONFIG.baseURL}/profile/${id}/password`,
};

// ── Helper: unified fetch wrapper ─────────────────────────────────────────────
// Usage:
//   const data = await apiCall(API_ENDPOINTS.login, { method: 'POST', body: {...} });
//
// Options (all optional):
//   method  – HTTP verb, default 'GET'
//   body    – plain object → will be JSON-stringified
//   token   – JWT string  → added as Authorization: Bearer <token>
//   isForm  – set true to send body as FormData instead of JSON

async function apiCall(url, options = {}) {
    const { method = 'GET', body, token, isForm = false } = options;

    const headers = {};

    // Add auth header when a token is supplied
    const storedToken = token
        || sessionStorage.getItem('authToken')
        || localStorage.getItem('authToken');
    if (storedToken) {
        headers['Authorization'] = `Bearer ${storedToken}`;
    }

    const fetchOptions = { method, headers };

    if (body !== undefined && body !== null) {
        if (isForm || (typeof FormData !== 'undefined' && body instanceof FormData)) {
            // FormData: let the browser set Content-Type (including boundary)
            fetchOptions.body = body;
        } else {
            headers['Content-Type'] = 'application/json';
            // Accepts a plain object, or a string that is already JSON
            fetchOptions.body = typeof body === 'string' ? body : JSON.stringify(body);
        }
    }

    const response = await fetch(url, fetchOptions);
    const data = await response.json().catch(() => ({}));

    if (!response.ok) {
        throw Object.assign(
            new Error(data.error || `Request failed: ${response.status}`),
            { status: response.status, data }
        );
    }

    return data;
}

// ── Auth helpers ──────────────────────────────────────────────────────────────
// Call after any successful login/register/Google-auth response.
// rememberMe=true persists to localStorage so the session survives browser restart.
function saveAuthSession(data, rememberMe = false) {
    const store = rememberMe ? localStorage : sessionStorage;
    store.setItem('authToken', data.token);
    store.setItem('userId',    data.userId);
    store.setItem('username',  data.username  || '');
    store.setItem('fullName',  data.fullName  || data.username || '');
    store.setItem('email',     data.email     || '');
}

function clearAuthSession() {
    ['authToken', 'userId', 'username', 'fullName', 'email'].forEach(k => {
        sessionStorage.removeItem(k);
        localStorage.removeItem(k);
    });
}

function getAuthToken() {
    return sessionStorage.getItem('authToken') || localStorage.getItem('authToken') || null;
}

// The server issues a new token when the password changes (older tokens stop
// working). Store it wherever the current session lives.
function updateAuthToken(token) {
    if (!token) return;
    const store = !sessionStorage.getItem('authToken') && localStorage.getItem('authToken')
        ? localStorage
        : sessionStorage;
    store.setItem('authToken', token);
}

// ── Safe HTML output ──────────────────────────────────────────────────────────
// Always wrap text that came from the API (game titles, descriptions, tags,
// user names) in escapeHtml() before placing it inside innerHTML / template
// HTML. Otherwise a game called <img onerror=...> would run script in every
// visitor's browser.
function escapeHtml(value) {
    return String(value === undefined || value === null ? '' : value).replace(/[&<>"']/g, (ch) => (
        { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
    ));
}
