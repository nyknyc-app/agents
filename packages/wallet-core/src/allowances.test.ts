import { getAddress } from 'viem';
import { describe, expect, it } from 'vitest';
import { approveCall, approveThenCall, leftoverAllowances } from './allowances.ts';

const usdt = getAddress('0xdAC17F958D2ee523a2206206994597C13D831ec7');
const factory = getAddress('0x00000000000000000000000000000000000000f1');
const pay = { to: factory, value: 0n, data: '0x12345678' as const };

describe('A4: no allowance left behind', () => {
  it('a pay batch is approve(exact) → pay → approve(0)', () => {
    const batch = approveThenCall({
      token: usdt,
      spender: factory,
      amount: 500_000_000n,
      call: pay,
    });
    expect(batch).toEqual([
      approveCall(usdt, factory, 500_000_000n),
      pay,
      approveCall(usdt, factory, 0n),
    ]);
    expect(leftoverAllowances(batch)).toEqual([]);
  });

  it('finds an allowance a batch would leave', () => {
    expect(leftoverAllowances([approveCall(usdt, factory, 5n), pay])).toEqual([
      { token: usdt, spender: factory, amount: 5n },
    ]);
    expect(
      leftoverAllowances([approveCall(usdt, factory, 0n), approveCall(usdt, factory, 5n)]),
    ).toHaveLength(1);
  });

  it('refuses a zero or negative pay amount', () => {
    expect(() =>
      approveThenCall({ token: usdt, spender: factory, amount: 0n, call: pay }),
    ).toThrow();
  });
});
