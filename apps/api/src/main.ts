import 'dotenv/config';
import { createApp } from './app.js';
import { config } from './config.js';

const app = await createApp();
const { PORT } = config();
await app.listen(PORT, '0.0.0.0');
console.log(`API listening on :${PORT}`);
