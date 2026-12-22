// Test-only helpers for other packages' tests (`@nyknyc/wallet-core/test-support`): a passkey that answers like a
// browser for app.nyknyc.app, and a fake chain. Never import this from app code.
export * from './passkey.ts';
export * from './fake-chain.ts';
export * from './lagging-chain.ts';
export * from './user-op-event.ts';
