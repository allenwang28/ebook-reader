const envName = (import.meta as { env?: Record<string, string | undefined> }).env?.VITE_SERVER_NAME;

/** Display name for the self-hosted library/sync server (configured via VITE_SERVER_NAME). */
export const SERVER_NAME = (envName ?? '').trim() || 'Server';
