// Small HTTP helpers shared by every route.

/** An error whose message is safe to show to the client. */
export class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.name = 'HttpError';
        this.status = status;
    }
}

export function json(data, status = 200, headers = {}) {
    return new Response(JSON.stringify(data), {
        status,
        headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers },
    });
}

export const clientIp = (request) => request.headers.get('CF-Connecting-IP') || '127.0.0.1';

/** Parses a JSON body. An empty body counts as {}. */
export async function readJson(request, maxBytes = 100 * 1024) {
    const length = Number(request.headers.get('Content-Length') || 0);
    if (length > maxBytes) throw new HttpError(413, 'Request body is too large');
    const text = await request.text();
    if (text.length > maxBytes) throw new HttpError(413, 'Request body is too large');
    if (text.trim() === '') return {};
    try {
        return JSON.parse(text);
    } catch {
        throw new HttpError(400, 'Request body is not valid JSON');
    }
}

/** Parses multipart/form-data into { fields, files }. Checks the total size first. */
export async function readForm(request, maxBytes) {
    const length = Number(request.headers.get('Content-Length') || 0);
    if (!length) throw new HttpError(411, 'Content-Length is required');
    if (length > maxBytes) throw new HttpError(413, 'File is too large');
    let form;
    try {
        form = await request.formData();
    } catch {
        throw new HttpError(400, 'Request body is not valid form data');
    }
    const fields = {};
    const files = {};
    let count = 0;
    for (const [name, value] of form.entries()) {
        count += 1;
        if (count > 30) throw new HttpError(400, 'Too many form fields');
        if (typeof value === 'string') {
            if (value.length > 100 * 1024) throw new HttpError(400, 'A form field is too long');
            fields[name] = value;
        } else {
            files[name] = value;
        }
    }
    return { fields, files };
}

export const isMultipart = (request) => /^multipart\/form-data/i.test(request.headers.get('Content-Type') || '');

export const escapeHtml = (text) => String(text).replace(/[&<>"']/g, (ch) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]
));

/** A small HTML page shown inside the game <iframe> (errors, Windows download link). */
export function framePage(status, bodyHtml) {
    return new Response(
        '<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">'
        + '<style>body{margin:0;height:100vh;display:flex;flex-direction:column;align-items:center;justify-content:center;'
        + 'gap:16px;background:#1c1c1e;color:#f5f5f7;font:15px system-ui,sans-serif;text-align:center;padding:16px;box-sizing:border-box}'
        + 'a{background:#0071e3;color:#fff;text-decoration:none;padding:10px 22px;border-radius:999px;font-weight:600}'
        + 'small{color:#86868b}</style></head><body>' + bodyHtml + '</body></html>',
        {
            status,
            headers: {
                'Content-Type': 'text/html; charset=utf-8',
                'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
                'Cache-Control': 'no-store',
            },
        },
    );
}

export function randomHex(bytes = 16) {
    const data = crypto.getRandomValues(new Uint8Array(bytes));
    return [...data].map((b) => b.toString(16).padStart(2, '0')).join('');
}
