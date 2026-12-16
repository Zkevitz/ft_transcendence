// Public URL of the app, as seen by the browser (frontend and /api share this origin).
// Used for absolute URLs the server has to build itself: OAuth callback and redirects.
export const PUBLIC_URL = (process.env.PUBLIC_URL || 'https://localhost:3001').replace(/\/+$/, '');
