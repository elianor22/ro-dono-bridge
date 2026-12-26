import 'dotenv/config';
import { loadDbEnv } from './src/config/env.js';
import { buildKnexConfig } from './src/db/client.js';

// Least-privilege DB-only env validation: migrations & seeds do not require API/webhook secrets.
const dbEnv = loadDbEnv(process.env, { exitOnError: true });

export default buildKnexConfig(dbEnv);
