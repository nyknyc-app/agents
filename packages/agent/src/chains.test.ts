import { describe, expect, it } from 'vitest';
import { AGENT_CHAINS, chainClients } from './chains.ts';

describe('RPC URLs (AG9 S11)', () => {
  it('takes https, and plain http only to this machine; the error never quotes the URL', () => {
    const sepolia = AGENT_CHAINS.find((chain) => chain.chain.id === 11_155_111);
    if (sepolia === undefined) throw new Error('no Sepolia');
    const client = (url: string) => () => chainClients(new Map([[11_155_111, url]]))(sepolia);
    expect(client('https://rpc.example/key123')).not.toThrow();
    expect(client('http://127.0.0.1:8545')).not.toThrow();
    expect(client('http://localhost:8545')).not.toThrow();
    for (const url of ['http://rpc.example/key123', 'ws://rpc.example/key123', 'nonsense key123']) {
      expect(client(url)).toThrow('NYKNYC_RPC_SEPOLIA');
      try {
        client(url)();
      } catch (error) {
        expect(String(error)).not.toContain('key123');
      }
    }
  });
});
