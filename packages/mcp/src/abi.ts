// `call_contract`'s function and arguments, from an AI model's JSON. The function is a human-readable signature
// ("function approve(address spender, uint256 amount)"); every argument is checked against its ABI type here, before
// viem encodes it, because viem would turn a JSON number past 2^53 into a different integer without a word (a money
// bug: 1e24 is not 10^24 once it went through a double). Integers therefore come as decimal strings or safe integers;
// addresses must be valid (all lower case, or the right checksum); bytes are hex of the right length.
import type { Abi, AbiFunction, AbiParameter } from 'viem';
import { getAddress, isAddress, isHex, parseAbiItem, size } from 'viem';
import { z } from 'zod';

/** The function to call, refusing anything but a state-changing function (a view call in an op only costs a fee). */
export function parseFunction(signature: string): AbiFunction {
  const trimmed = signature.trim();
  const text = trimmed.startsWith('function ') ? trimmed : `function ${trimmed}`;
  let item: Abi[number];
  try {
    item = parseAbiItem(text);
  } catch {
    throw new Error(
      `"${signature.slice(0, 120)}" is not a function signature like "function approve(address spender, uint256 amount)"`,
    );
  }
  if (item.type !== 'function') throw new Error(`"${signature.slice(0, 120)}" is not a function`);
  const fn = item;
  if (fn.stateMutability === 'view' || fn.stateMutability === 'pure')
    throw new Error(
      `${fn.name} is a read-only (${fn.stateMutability}) function: calling it in a transaction changes nothing and costs a fee`,
    );
  return fn;
}

/** The arguments in viem's form (integers as bigint, tuples positional), or an error naming the argument. */
export function checkArgs(fn: AbiFunction, args: readonly unknown[]): unknown[] {
  if (args.length !== fn.inputs.length)
    throw new Error(
      `${fn.name} takes ${String(fn.inputs.length)} argument(s), got ${String(args.length)}`,
    );
  return fn.inputs.map((param, index) =>
    checkValue(
      param,
      args[index],
      param.name !== undefined && param.name !== '' ? param.name : `#${String(index + 1)}`,
    ),
  );
}

type Param = Pick<AbiParameter, 'type'> & { readonly components?: readonly AbiParameter[] };

function checkValue(param: Param, value: unknown, path: string): unknown {
  const { type } = param;
  const array = /^(.*)\[(\d*)\]$/.exec(type);
  if (array !== null) {
    const [, inner = '', length = ''] = array;
    if (!Array.isArray(value)) throw new Error(`argument ${path} must be a list (${type})`);
    if (length !== '' && value.length !== Number(length))
      throw new Error(`argument ${path} must have exactly ${length} items (${type})`);
    return value.map((item: unknown, index) =>
      checkValue({ ...param, type: inner }, item, `${path}[${String(index)}]`),
    );
  }
  if (type === 'tuple') {
    const components = param.components ?? [];
    if (Array.isArray(value)) {
      if (value.length !== components.length)
        throw new Error(`argument ${path} must have ${String(components.length)} fields`);
      return components.map((c, i) => checkValue(c, value[i], `${path}.${c.name ?? String(i)}`));
    }
    const parsed = z.record(z.string(), z.unknown()).safeParse(value);
    if (!parsed.success)
      throw new Error(`argument ${path} must be a list or an object of its fields`);
    const record = parsed.data;
    return components.map((c, i) => {
      const name = c.name ?? '';
      if (name === '' || !(name in record))
        throw new Error(
          `argument ${path} misses field ${name === '' ? `#${String(i + 1)}` : name}`,
        );
      return checkValue(c, record[name], `${path}.${name}`);
    });
  }
  const int = /^(u?)int(\d*)$/.exec(type);
  if (int !== null)
    return checkInteger(value, int[1] === 'u', Number(int[2] === '' ? '256' : int[2]), path, type);
  if (type === 'address') {
    if (typeof value !== 'string' || !isAddress(value))
      throw new Error(
        `argument ${path} must be an address (0x + 40 hex characters, all lower case or with the right checksum)`,
      );
    return getAddress(value);
  }
  if (type === 'bool') {
    if (typeof value !== 'boolean') throw new Error(`argument ${path} must be true or false`);
    return value;
  }
  if (type === 'string') {
    if (typeof value !== 'string') throw new Error(`argument ${path} must be text`);
    return value;
  }
  const bytes = /^bytes(\d*)$/.exec(type);
  if (bytes !== null) {
    if (typeof value !== 'string' || !isHex(value, { strict: true }) || value.length % 2 !== 0)
      throw new Error(`argument ${path} must be hex bytes like 0x1234 (${type})`);
    if (bytes[1] !== '' && size(value) !== Number(bytes[1]))
      throw new Error(`argument ${path} must be exactly ${String(bytes[1])} bytes`);
    return value;
  }
  throw new Error(`argument ${path} has a type this tool can't take (${type})`);
}

function checkInteger(
  value: unknown,
  unsigned: boolean,
  bits: number,
  path: string,
  type: string,
): bigint {
  let n: bigint;
  if (typeof value === 'string' && /^-?\d{1,78}$/.test(value.trim())) n = BigInt(value.trim());
  else if (typeof value === 'number' && Number.isSafeInteger(value)) n = BigInt(value);
  else
    throw new Error(
      `argument ${path} must be a whole number written as a string of digits, e.g. "1000000" (${type}, in the token's smallest units)`,
    );
  const min = unsigned ? 0n : -(2n ** BigInt(bits - 1));
  const max = unsigned ? 2n ** BigInt(bits) - 1n : 2n ** BigInt(bits - 1) - 1n;
  if (n < min || n > max) throw new Error(`argument ${path} is out of range for ${type}`);
  return n;
}
