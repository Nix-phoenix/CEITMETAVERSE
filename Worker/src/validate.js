// Input validation, ported unchanged from the Express server (utils/validate.js).
import { HttpError } from './http.js';

const bad = (message) => new HttpError(400, message);

const CONTROL_CHARS = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;
const LINE_BREAKS = /[\r\n\t]/;

export function object(body) {
    if (body === undefined || body === null) return {};
    if (typeof body !== 'object' || Array.isArray(body)) throw bad('Request body must be an object');
    return body;
}

export function str(value, label, options = {}) {
    const { required = false, min = 0, max = 255, multiline = false, noAngle = false, trim = true } = options;
    if (value === undefined || value === null) {
        if (required) throw bad(`${label} is required`);
        return undefined;
    }
    if (typeof value !== 'string') throw bad(`${label} must be text`);
    const text = trim ? value.trim() : value;
    if (text === '') {
        if (required) throw bad(`${label} is required`);
        return min > 0 ? undefined : '';
    }
    if (text.length < min) throw bad(`${label} must be at least ${min} characters`);
    if (text.length > max) throw bad(`${label} must be at most ${max} characters`);
    if (CONTROL_CHARS.test(text)) throw bad(`${label} contains invalid characters`);
    if (!multiline && LINE_BREAKS.test(text)) throw bad(`${label} must be a single line`);
    if (noAngle && /[<>]/.test(text)) throw bad(`${label} must not contain < or >`);
    return text;
}

const EMAIL_RE = /^[^\s@<>"'\\]+@[^\s@<>"'\\]+\.[^\s@<>"'\\.]{2,}$/;

export function email(value) {
    const text = str(value, 'Email', { required: true, max: 100 });
    if (!EMAIL_RE.test(text)) throw bad('Enter a valid email address');
    return text.toLowerCase();
}

const USERNAME_RE = /^[A-Za-z0-9_.-]{3,30}$/;

export function username(value) {
    const text = str(value, 'Username', { required: true, max: 30 });
    if (!USERNAME_RE.test(text)) throw bad('Username must be 3-30 characters: letters, numbers, dot, dash or underscore');
    return text;
}

export function password(value, label = 'Password') {
    if (value === undefined || value === null || value === '') throw bad(`${label} is required`);
    if (typeof value !== 'string') throw bad(`${label} must be text`);
    if (value.length < 8) throw bad(`${label} must be at least 8 characters`);
    if (new TextEncoder().encode(value).length > 72) throw bad(`${label} is too long (72 bytes maximum)`);
    if (value.trim() === '') throw bad(`${label} cannot be only spaces`);
    return value;
}

const ID_RE = /^[A-Za-z0-9_-]{1,100}$/;

export function id(value, label = 'ID') {
    if (typeof value !== 'string' || !ID_RE.test(value)) throw bad(`${label} is not valid`);
    return value;
}

export function tags(value) {
    if (value === undefined || value === null) return undefined;
    let list = value;
    if (typeof value === 'string') {
        const text = value.trim();
        if (text === '') return [];
        if (text.startsWith('[')) {
            try { list = JSON.parse(text); } catch { throw bad('Tags are not valid'); }
        } else {
            list = text.split(',');
        }
    }
    if (!Array.isArray(list)) throw bad('Tags are not valid');
    const seen = new Set();
    const result = [];
    for (const item of list) {
        const tag = str(item, 'Tag', { max: 30, noAngle: true });
        if (!tag) continue;
        const key = tag.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        result.push(tag);
    }
    if (result.length > 20) throw bad('At most 20 tags are allowed');
    return result;
}

export function int(value, label, { min, max, fallback } = {}) {
    if (value === undefined || value === null || value === '') return fallback;
    if (typeof value !== 'string' || !/^\d{1,9}$/.test(value)) throw bad(`${label} must be a whole number`);
    const number = Number(value);
    if (number < min || number > max) throw bad(`${label} must be between ${min} and ${max}`);
    return number;
}
