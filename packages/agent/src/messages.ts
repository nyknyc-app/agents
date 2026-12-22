// Messages signed by the agent's wallet (spec §14.4): ERC-1271 over Kernel's wrapped hash, computed here (E1 case 2;
// 6492 before the wallet is deployed on that network), no API call needed to sign. Typed data that grants a token
// permission (a permit: domain a stablecoin or Permit2, or permit-like types; wallet-core `decodeTypedMessage`) is
// refused unless the call says `allowPermit: true`, and typed data naming another network is refused. Afterwards a
// short report goes to the API so the owner sees it (best effort).
import { decodePersonalMessage, decodeTypedMessage } from '@nyknyc/wallet-core';
import type { ChainConfig, PartnerMessage } from '@nyknyc/wallet-core';
import type { SignableMessage, TypedDataDefinition } from 'viem';
import { getAddress, isAddress, isHex, size } from 'viem';
import type { MessageReport, ReportedDomain } from './api.ts';

// eslint-disable-next-line no-control-regex -- the point is to remove control characters
const CONTROL = /[\u0000-\u001f\u007f-\u009f]+/g;

/** One line, at most `max` characters: report text is shown on the owner's screen. */
export function oneLine(text: string, max: number): string {
  const line = text.replace(CONTROL, ' ').replace(/\s+/g, ' ').trim();
  if (line === '') return '(empty)';
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

export function personalMessage(message: SignableMessage): PartnerMessage {
  return { kind: 'personal_sign', message };
}

export function messageReport(chain: ChainConfig, message: SignableMessage): MessageReport {
  const decoded = decodePersonalMessage(message);
  const summary =
    decoded.kind === 'text'
      ? `Signed a message: ${oneLine(decoded.text, 200)}`
      : `Signed ${String(decoded.kind === 'bytes' ? size(decoded.hex) : 0)} bytes of data`;
  return { kind: 'message', chainId: chain.chain.id, summary };
}

/**
 * Throws for a raw message of exactly 32 bytes unless `allowPermit` (AG9 S6): a digest signed as a personal message
 * is how some protocols take orders (`hashMessage(orderHash)`), so it may hand over tokens.
 */
export function assertMessageAllowed(message: SignableMessage, allowPermit: boolean): void {
  if (typeof message === 'string' || allowPermit) return;
  const raw = message.raw;
  if (size(raw) === 32)
    throw new Error(
      'refused: this message is 32 raw bytes, which is how some protocols sign orders that hand over tokens; pass allowPermit: true only if the agent really means to sign it',
    );
}

/** Throws when the agent should not sign this typed data on `chain` (above). */
export function assertTypedDataAllowed(
  chain: ChainConfig,
  typedData: TypedDataDefinition,
  allowPermit: boolean,
): void {
  const decoded = decodeTypedMessage(typedData, chain);
  if (decoded.kind !== 'typed') return;
  if (decoded.warnings.includes('other-chain'))
    throw new Error(
      `refused: this typed data is for network ${String(typedData.domain?.chainId)}, not ${String(chain.chain.id)}`,
    );
  if (decoded.warnings.includes('token-permission') && !allowPermit)
    throw new Error(
      'refused: this typed data looks like a token permission (a permit lets someone else move the wallet’s tokens); pass allowPermit: true only if the agent really means to give it',
    );
}

function reportedDomain(domain: TypedDataDefinition['domain']): ReportedDomain {
  if (domain === undefined) return {};
  const text = (value: unknown, max: number) =>
    typeof value === 'string' && value.trim() !== '' ? oneLine(value, max) : undefined;
  const name = text(domain.name, 100);
  const version = text(domain.version, 40);
  const chainId = domain.chainId === undefined ? undefined : Number(domain.chainId);
  const verifying = domain.verifyingContract;
  const salt = domain.salt;
  return {
    ...(name === undefined ? {} : { name }),
    ...(version === undefined ? {} : { version }),
    ...(chainId !== undefined && Number.isSafeInteger(chainId) && chainId > 0 ? { chainId } : {}),
    ...(verifying !== undefined && isAddress(verifying, { strict: false })
      ? { verifyingContract: getAddress(verifying) }
      : {}),
    ...(salt !== undefined && isHex(salt) && size(salt) === 32 ? { salt } : {}),
  };
}

export function typedDataReport(
  chain: ChainConfig,
  typedData: TypedDataDefinition,
): MessageReport | null {
  const domain = reportedDomain(typedData.domain);
  const primaryType = typedData.primaryType;
  // The API needs at least one domain field and an identifier-like type name; else the report is skipped.
  if (Object.keys(domain).length === 0 || !/^[A-Za-z_$][A-Za-z0-9_$]{0,99}$/.test(primaryType))
    return null;
  const where = domain.name ?? domain.verifyingContract ?? 'an app';
  return {
    kind: 'typed-data',
    chainId: chain.chain.id,
    domain,
    primaryType,
    summary: `Signed ${primaryType} for ${oneLine(where, 100)}`,
  };
}
