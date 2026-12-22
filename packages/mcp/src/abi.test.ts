// call_contract's argument checks: a JSON number past 2^53 must never reach viem (it would encode another integer).
import { encodeFunctionData } from 'viem';
import { describe, expect, it } from 'vitest';
import { checkArgs, parseFunction } from './abi.ts';

const SPENDER = '0x00000000000000000000000000000000000000aa';

describe('parseFunction', () => {
  it('takes a signature with or without "function"', () => {
    expect(parseFunction('approve(address spender, uint256 amount)').name).toBe('approve');
    expect(parseFunction('  function deposit() payable ').stateMutability).toBe('payable');
  });
  it('refuses read-only functions, events and nonsense', () => {
    expect(() => parseFunction('function balanceOf(address) view returns (uint256)')).toThrow(
      /read-only/,
    );
    expect(() => parseFunction('event Transfer(address,address,uint256)')).toThrow(
      /not a function/,
    );
    expect(() => parseFunction('send all the money')).toThrow(/not a function signature/);
  });
});

describe('checkArgs', () => {
  const approve = parseFunction('function approve(address spender, uint256 amount)');

  it('turns digit strings and safe integers into bigints and checksums addresses', () => {
    const args = checkArgs(approve, [SPENDER, '1000000']);
    expect(args).toEqual(['0x00000000000000000000000000000000000000AA', 1_000_000n]);
    expect(checkArgs(approve, [SPENDER, 5])).toEqual([args[0], 5n]);
    expect(encodeFunctionData({ abi: [approve], functionName: 'approve', args })).toMatch(
      /^0x095ea7b3/,
    );
  });

  it('refuses a JSON number that lost digits, decimals, and out-of-range integers', () => {
    expect(() => checkArgs(approve, [SPENDER, 1e24])).toThrow(/string of digits/);
    expect(() => checkArgs(approve, [SPENDER, 2 ** 53])).toThrow(/string of digits/);
    expect(() => checkArgs(approve, [SPENDER, 1.5])).toThrow(/string of digits/);
    expect(() => checkArgs(approve, [SPENDER, '-1'])).toThrow(/out of range/);
    expect(() => checkArgs(approve, [SPENDER, (2n ** 256n).toString()])).toThrow(/out of range/);
    const small = parseFunction('function set(int8 x)');
    expect(checkArgs(small, ['-128'])).toEqual([-128n]);
    expect(() => checkArgs(small, ['128'])).toThrow(/out of range/);
  });

  it('refuses a wrong checksum, a wrong count and wrong types by name', () => {
    expect(() => checkArgs(approve, ['0x00000000000000000000000000000000000000Aa', '1'])).toThrow(
      /argument spender must be an address/,
    );
    expect(() => checkArgs(approve, [SPENDER])).toThrow(/takes 2 argument/);
    const f = parseFunction('function f(bool b, bytes4 s, bytes d, string t)');
    expect(() => checkArgs(f, ['true', '0x12345678', '0x', 'x'])).toThrow(/argument b/);
    expect(() => checkArgs(f, [true, '0x1234', '0x', 'x'])).toThrow(/exactly 4 bytes/);
    expect(() => checkArgs(f, [true, '0x12345678', '0x123', 'x'])).toThrow(/argument d/);
    expect(checkArgs(f, [true, '0x12345678', '0x', 'x'])).toEqual([true, '0x12345678', '0x', 'x']);
  });

  it('checks arrays and tuples inside out (tuples as lists or by field name)', () => {
    const f = parseFunction('function f((address to, uint256[2] amounts)[] items)');
    const byName = checkArgs(f, [[{ to: SPENDER, amounts: ['1', 2] }]]);
    const byList = checkArgs(f, [[[SPENDER, ['1', '2']]]]);
    expect(byName).toEqual(byList);
    expect(() => checkArgs(f, [[{ to: SPENDER, amounts: ['1'] }]])).toThrow(
      /items\[0\]\.amounts must have exactly 2/,
    );
    expect(() => checkArgs(f, [[{ to: SPENDER }]])).toThrow(/misses field amounts/);
    expect(() => checkArgs(f, [[{ to: SPENDER, amounts: ['1', 1e30] }]])).toThrow(
      /items\[0\]\.amounts\[1\]/,
    );
  });
});
