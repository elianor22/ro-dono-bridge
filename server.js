// Entry point for Vercel, which looks for a file with this name that imports express.
// Everywhere else, start dist/index.js (npm start).
import 'express';
import fs from 'node:fs';
import './dist/index.js';

// Vercel uploads only files that the code mentions by a fixed path, so mention the two that the app
// looks up while running.
fs.existsSync(new URL('./certs/supabase-ca.crt', import.meta.url));
fs.existsSync(new URL('./web/dist/index.html', import.meta.url));
