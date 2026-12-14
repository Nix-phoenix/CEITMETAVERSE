'use strict';

const multer = require('multer');
const config = require('../config');

/** An error whose message is safe to show to the client. */
class HttpError extends Error {
    constructor(status, message) {
        super(message);
        this.name = 'HttpError';
        this.status = status;
    }
}

/** Lets async route handlers throw; the error reaches errorHandler. */
const asyncHandler = (fn) => (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
};

function notFound(req, res) {
    res.status(404).json({ error: 'Not found' });
}

const MULTER_MESSAGES = {
    LIMIT_FILE_SIZE: [413, 'File is too large'],
    LIMIT_FILE_COUNT: [400, 'Too many files'],
    LIMIT_UNEXPECTED_FILE: [400, 'Unexpected file field'],
    LIMIT_FIELD_VALUE: [400, 'A form field is too long'],
    LIMIT_FIELD_KEY: [400, 'A form field name is too long'],
    LIMIT_FIELD_COUNT: [400, 'Too many form fields'],
    LIMIT_PART_COUNT: [400, 'Too many form parts'],
};

function translate(err) {
    if (err instanceof HttpError) return [err.status, err.message];

    if (err instanceof multer.MulterError) {
        return MULTER_MESSAGES[err.code] || [400, 'Invalid upload'];
    }

    // body-parser
    if (err.type === 'entity.parse.failed') return [400, 'Request body is not valid JSON'];
    if (err.type === 'entity.too.large') return [413, 'Request body is too large'];
    if (err.type === 'encoding.unsupported' || err.type === 'charset.unsupported') {
        return [415, 'Unsupported request encoding'];
    }

    // Prisma
    if (err.code === 'P2002') return [409, 'Username or email already exists'];
    if (err.code === 'P2025') return [404, 'Not found'];

    return [500, 'Internal server error'];
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
    if (res.headersSent) return next(err);

    const [status, message] = translate(err);
    const body = { error: message };

    if (status >= 500) {
        console.error(`[error] ${req.method} ${req.path}:`, err);
        // Internal details help while debugging but must never reach real users,
        // so they are only added when EXPOSE_ERROR_DETAILS=true. They are always
        // in the server log.
        if (config.exposeErrorDetails && err && err.message) body.details = err.message;
    }

    if (status === 401) res.setHeader('WWW-Authenticate', 'Bearer');
    res.status(status).json(body);
}

module.exports = { HttpError, asyncHandler, notFound, errorHandler };
