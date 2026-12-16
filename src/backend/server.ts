import Fastify, {FastifyInstance} from "fastify";
import fastifyCookie from "@fastify/cookie";
import fastifyJwt from '@fastify/jwt';
import fastifyStatic from '@fastify/static';
import multipart from '@fastify/multipart';
import oauth2 from '@fastify/oauth2';
import { dbReady } from "./src/database.js";
import { fileURLToPath } from 'url';
import path from 'path';
import fs from 'fs';
import  userRoutes  from "./src/Routes/userRoutes.js";
import pongRoutes from "./src/Routes/pongRoutes.js";
import fastifyWebsocket from '@fastify/websocket';
import messagingRoutes from './src/Routes/MessagingRoutes.js';
import { createChatBot } from './src/services/userService.js';
import { PUBLIC_URL } from './src/config.js';
import { authHook } from './src/auth.js';

const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '0.0.0.0';

// console.log(`voici mon addresse host backend = ${HOST}`);
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const httpsOptions = {
  key: fs.readFileSync('/certs/server.key'),
  cert: fs.readFileSync('/certs/server.crt'),
};
const server: FastifyInstance = Fastify({
    logger:true,
    https: httpsOptions,
});

async function registerRoutes(){
    //const userRoutes = require('./src/Routes/userRoutes').default;

    await server.register(async (instance) => {
        instance.register(userRoutes, {prefix: '/api'});
        instance.register(pongRoutes, {prefix: '/api'});
        instance.register(messagingRoutes, {prefix: '/api'});
    });
    
}

async function registerPlugin(){
    
    // No CORS: the browser only ever talks to one origin (PUBLIC_URL).
    // Dev: Vite proxies /api and /uploads here. Prod: this server also serves the built frontend.
    await server.register(fastifyCookie);
    await server.register(fastifyJwt, {
        secret: process.env.JWTS || 'secretPhrase',
        cookie: {
            cookieName: 'jwt',
            signed: false
        }
    });
    await server.register(fastifyStatic, {
        root: path.join(__dirname, 'src', 'Routes', 'uploads'), // chemin réel du dossier images
        prefix: '/uploads/',
    });
    if (process.env.NODE_ENV === 'production') {
        const frontendRoot = path.join(__dirname, 'frontend');
        await server.register(fastifyStatic, {
            root: frontendRoot,
            prefix: '/',
            decorateReply: false,
        });
        // SPA fallback: unknown non-API paths without a file extension get index.html
        server.setNotFoundHandler((request, reply) => {
            const url = request.raw.url || '';
            if (url.startsWith('/api') || path.extname(url.split('?')[0])) {
                return reply.code(404).send({ error: 'Not found' });
            }
            return reply.type('text/html').sendFile('index.html', frontendRoot);
        });
    }
    await server.register(multipart);
    await server.register(fastifyWebsocket);
    await server.register(oauth2 as any, {
        name: 'googleOAuth2',
        credentials: {
            client: {
                id: process.env.CLIENT_ID,
                secret: process.env.CLIENT_SECRET
            },
            auth: {
                authorizeHost: 'https://accounts.google.com',
                authorizePath: '/o/oauth2/v2/auth',
                tokenHost: 'https://oauth2.googleapis.com',
                tokenPath: '/token'
            }
        },
        scope: ['profile', 'email'],
        startRedirectPath: '/login/google',
        callbackUri: `${PUBLIC_URL}/api/login/google/callback`
    });
}

async function start(){
    try{
        await dbReady; // tables must exist before the first request / createChatBot

        // will register all plugins: JWT, cookies, static files, multipart, WebSocket, OAuth
        // (no CORS on purpose: front and API share the same origin)
        await registerPlugin();

        // Authentication for every /api route except the public ones listed in src/auth.ts
        server.addHook('onRequest', authHook);

        // will register the Pong API routes including the game state
        await registerRoutes();

        await server.listen({port : Number(PORT), host: HOST});
        // console.log(`Server backend démarré sur ${HOST}:${PORT}`);
        const chatBotId = await createChatBot({
            username : "ChatBot",
            password : "ChatBot",
            email : "ChatBot",
            avatar_url : "ChatBot",
            auth_provider : "ChatBot"
        });
        // console.log(`ChatBot ID : ${chatBotId}`)
    }
    catch(err)
    {
        server.log.error(err);
        process.exit(1);
    }
}

start();
