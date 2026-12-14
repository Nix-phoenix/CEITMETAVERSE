'use strict';

const express = require('express');

const config = require('./config');
const { securityHeaders, localhostReferrerPolicy, corsPolicy, noStore, requestLogger } = require('./middleware/security');
const { apiLimiter } = require('./middleware/rateLimit');
const { notFound, errorHandler } = require('./middleware/errors');
const { gameFiles, mountUserContent, mountFrontend } = require('./static');
const { ensureUploadDirs } = require('./services/files');

const systemRoutes = require('./routes/system.routes');
const authRoutes = require('./routes/auth.routes');
const userRoutes = require('./routes/user.routes');
const gameRoutes = require('./routes/game.routes');

function createApp() {
    ensureUploadDirs();

    const app = express();
    app.disable('x-powered-by');
    // Needed to see the visitor's real IP behind cloudflared / Docker (rate limiting).
    app.set('trust proxy', config.trustProxy);

    // Uploaded games come first and get only their own headers: they are
    // third-party pages shown in an <iframe>, with different needs from our own pages.
    app.use('/uploads/games', gameFiles);

    app.use(securityHeaders);
    app.use(localhostReferrerPolicy);
    app.use(corsPolicy);

    mountUserContent(app);
    mountFrontend(app);

    // ── API ──────────────────────────────────────────────────────────────────
    if (config.docsEnabled) {
        const swaggerUi = require('swagger-ui-express');
        app.use('/docs', swaggerUi.serve, swaggerUi.setup(require('../swagger.json')));
    }

    const api = express.Router();
    api.use(requestLogger);
    api.use(apiLimiter);
    api.use(noStore);
    // JSON bodies here are tiny (login, profile). Files arrive as multipart instead.
    api.use(express.json({ limit: '100kb' }));
    api.use(systemRoutes);
    api.use(authRoutes);
    api.use(userRoutes);
    api.use(gameRoutes);
    app.use(api);

    app.use(notFound);
    app.use(errorHandler);

    return app;
}

module.exports = { createApp };
