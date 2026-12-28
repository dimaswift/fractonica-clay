import { defineConfig } from 'vite';
export default defineConfig({ base: './', worker: { format: 'es' }, server: { port: Number(process.env.PORT) || 5173 } });
