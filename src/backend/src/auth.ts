import { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import type { WebSocket } from "ws";
import { getTokenVersion, bumpTokenVersion } from "./services/userService.js";

/* ------------------------------------------------------------------ tokens
 * Every JWT carries:
 *   id   - user id
 *   type - 'access' (Authorization header, 15 min) or 'refresh' (HttpOnly cookie, 30 days).
 *          A token is only accepted where its type is expected, so a refresh token
 *          can't be used as an access token and vice versa.
 *   ver  - users.token_version at signing time. Bumping it (revokeSessions) invalidates
 *          every token issued before: logout, password change, 2FA change.
 */
export type TokenType = 'access' | 'refresh';
export interface TokenPayload { id: number; type: TokenType; ver: number; exp: number; }

const ACCESS_TTL = '15m';
const REFRESH_TTL_SECONDS = 30 * 24 * 3600;
export const REFRESH_COOKIE = 'Refresh_jwt';
const REFRESH_COOKIE_OPTIONS = {
    httpOnly: true,
    secure: false,
    sameSite: 'strict' as const,
    path: '/',
};

async function sign(server: FastifyInstance, userId: number, type: TokenType, expiresIn: string): Promise<string> {
    const ver = await getTokenVersion(userId);
    if (ver === null) {
        throw new Error(`Cannot sign a token for unknown user ${userId}`);
    }
    return server.jwt.sign({ id: userId, type, ver }, { expiresIn });
}

export function signAccessToken(server: FastifyInstance, userId: number, expiresIn: string = ACCESS_TTL): Promise<string> {
    return sign(server, userId, 'access', expiresIn);
}

// Starts a session: sets the refresh cookie and returns the access token for the response body.
export async function issueSession(server: FastifyInstance, reply: FastifyReply, userId: number): Promise<string> {
    const refreshToken = await sign(server, userId, 'refresh', '30d'); // fast-jwt reads a number as milliseconds
    reply.setCookie(REFRESH_COOKIE, refreshToken, { ...REFRESH_COOKIE_OPTIONS, maxAge: REFRESH_TTL_SECONDS }); // maxAge is in seconds
    return signAccessToken(server, userId);
}

export function clearRefreshCookie(reply: FastifyReply) {
    reply.clearCookie(REFRESH_COOKIE, REFRESH_COOKIE_OPTIONS);
}

// Signature + expiry + expected type + not revoked. Returns null when any check fails.
export async function verifyToken(server: FastifyInstance, token: string, type: TokenType): Promise<TokenPayload | null> {
    let payload: TokenPayload;
    try {
        payload = server.jwt.verify<TokenPayload>(token);
    } catch {
        return null;
    }
    if (payload.type !== type || typeof payload.id !== 'number') {
        return null;
    }
    const currentVersion = await getTokenVersion(payload.id);
    if (currentVersion === null || payload.ver !== currentVersion) {
        return null; // user deleted or session revoked
    }
    return payload;
}

// Invalidates every token of the user and closes their open WebSockets.
export async function revokeSessions(userId: number) {
    await bumpTokenVersion(userId);
    closeUserSockets(userId, 4003, 'session revoked');
}

/* --------------------------------------------------------------- websockets
 * A WebSocket is authenticated once, at the handshake. To make logout and expiry
 * effective, open sockets are tracked per user and closed:
 *   - 4001 when the access token used for the handshake expires,
 *   - 4003 when the user's sessions are revoked.
 * The frontend reconnects on these codes with a fresh token when it still has a session.
 */
const userSockets = new Map<number, Set<WebSocket>>();

export function trackUserSocket(userId: number, socket: WebSocket, expiresAtSeconds?: number) {
    if (!userSockets.has(userId)) {
        userSockets.set(userId, new Set());
    }
    userSockets.get(userId)!.add(socket);

    let timer: NodeJS.Timeout | undefined;
    if (expiresAtSeconds) {
        const delay = Math.max(0, expiresAtSeconds * 1000 - Date.now());
        timer = setTimeout(() => socket.close(4001, 'token expired'), delay);
    }
    socket.on('close', () => {
        if (timer) clearTimeout(timer);
        const sockets = userSockets.get(userId);
        sockets?.delete(socket);
        if (sockets?.size === 0) userSockets.delete(userId);
    });
}

export function closeUserSockets(userId: number, code: number, reason: string) {
    for (const socket of userSockets.get(userId) ?? []) {
        socket.close(code, reason);
    }
}

/* ------------------------------------------------------------- global hook */

// Routes reachable without an access token (full path, query string excluded).
// Everything else under /api requires a valid access token.
const PUBLIC_ROUTES = new Set([
    '/api/register',
    '/api/login',
    '/api/usernameLogin',
    '/api/final-log',
    '/api/refreshToken',
    '/api/login/google',
    '/api/login/google/callback',
    '/api/CliToken', // CLI "login": only for CLI accounts, still without a secret (see REVIEW_PLAN.md, P0 0.1)
]);

// A browser cannot set an Authorization header on a WebSocket handshake,
// so these routes also accept the access token as ?token=...
const WEBSOCKET_ROUTES = new Set([
    '/api/ws/chat',
    '/api/ws/game',
]);

function extractToken(request: FastifyRequest, path: string): string | undefined {
    const authHeader = request.headers['authorization'];
    if (authHeader?.startsWith('Bearer ')) {
        return authHeader.slice('Bearer '.length);
    }
    if (WEBSOCKET_ROUTES.has(path)) {
        const { token } = request.query as { token?: string };
        return token;
    }
    return undefined;
}

// Global onRequest hook: authentication is on by default for every /api route.
export async function authHook(request: FastifyRequest, reply: FastifyReply) {
    const path = request.url.split('?')[0];
    if (!path.startsWith('/api/') || PUBLIC_ROUTES.has(path)) {
        return;
    }
    const token = extractToken(request, path);
    if (!token) {
        return reply.code(401).send({ error: 'No authorization token found' });
    }
    const payload = await verifyToken(request.server, token, 'access');
    if (!payload) {
        return reply.code(401).send({ error: 'Invalid token' });
    }
    request.user = payload;
}

// Id of the authenticated user. Use this instead of an id taken from the URL or the body
// whenever a route acts on behalf of the caller.
export function currentUserId(request: FastifyRequest): number {
    return Number((request.user as TokenPayload).id);
}

// Expiry (seconds since epoch) of the access token used for this request.
export function currentTokenExpiry(request: FastifyRequest): number {
    return (request.user as TokenPayload).exp;
}
