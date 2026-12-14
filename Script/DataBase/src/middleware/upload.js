'use strict';

/**
 * Multipart uploads. Files are first written to a private temp folder under a
 * random name; route handlers verify their real content and move them into
 * place. Nothing in the temp folder is ever served.
 *
 * Always place requireAuth BEFORE these middlewares, so anonymous clients cannot
 * make the server store large files.
 */

const path = require('path');
const multer = require('multer');

const config = require('../config');
const { HttpError } = require('./errors');
const { randomName, removeQuietly } = require('../services/files');

const IMAGE_UPLOAD_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.gif', '.webp']);

const storage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, config.paths.tmp),
    filename: (req, file, cb) => cb(null, `upload-${randomName()}`),
});

const extensionOf = (file) => path.extname(String(file.originalname || '')).toLowerCase();

function imageFilter(file) {
    if (!IMAGE_UPLOAD_EXTENSIONS.has(extensionOf(file))) {
        throw new HttpError(400, 'Images must be JPG, PNG, GIF or WebP files');
    }
}

function gameFileFilter(file) {
    const extension = extensionOf(file);
    if (extension === '.zip') return;
    if (extension === '.exe') {
        if (config.uploads.allowExe) return;
        throw new HttpError(400, 'Windows .exe uploads are turned off on this server. Upload a WebGL build as a .zip file.');
    }
    throw new HttpError(400, 'Game file must be a .zip file');
}

const fieldLimits = { fields: 20, fieldSize: 100 * 1024, fieldNameSize: 100, parts: 30 };

function filterBy(rules) {
    return (req, file, cb) => {
        try {
            const rule = rules[file.fieldname];
            if (!rule) throw new HttpError(400, 'Unexpected file field');
            rule(file);
            cb(null, true);
        } catch (err) {
            cb(err);
        }
    };
}

/** POST /addGame: coverImage + gameFile. */
const gameUpload = multer({
    storage,
    limits: { ...fieldLimits, files: 2, fileSize: config.uploads.maxGameBytes },
    fileFilter: filterBy({ coverImage: imageFilter, gameFile: gameFileFilter }),
}).fields([
    { name: 'coverImage', maxCount: 1 },
    { name: 'gameFile', maxCount: 1 },
]);

/** A single image in the given form field. */
function singleImage(fieldName) {
    return multer({
        storage,
        limits: { ...fieldLimits, files: 1, fileSize: config.uploads.maxImageBytes },
        fileFilter: filterBy({ [fieldName]: imageFilter }),
    }).single(fieldName);
}

/** Every temp file multer stored for this request. */
function uploadedTempFiles(req) {
    const files = [];
    if (req.file) files.push(req.file);
    if (req.files) {
        const groups = Array.isArray(req.files) ? [req.files] : Object.values(req.files);
        for (const group of groups) files.push(...group);
    }
    return files.map((file) => file.path).filter(Boolean);
}

/**
 * Removes whatever is still in the temp folder when the response is finished,
 * whether the handler succeeded, failed validation or crashed. Files the handler
 * moved elsewhere are simply no longer there.
 */
function cleanupTempFiles(req, res, next) {
    const cleanup = () => {
        for (const tempPath of uploadedTempFiles(req)) removeQuietly(tempPath);
    };
    res.once('finish', cleanup);
    res.once('close', cleanup);
    next();
}

module.exports = { gameUpload, singleImage, cleanupTempFiles };
