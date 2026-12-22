// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Addresses} from "./Addresses.sol";
import {Execution, IKernel, IWeightedECDSAValidator} from "./Interfaces.sol";
import {WalletEncoding} from "./WalletEncoding.sol";

/// Byte layouts of backup-words recovery (PLAN N19, spec §6, V9 part 4). wallet-core must produce exactly these.
///
/// Shape: the 12 words give an EOA key. That key is the root (ZeroDev ECDSA validator) of a **helper** account, a
/// Kernel 3.3 that holds nothing and is deployed only when recovery starts. The wallet has ZeroDev's
/// WeightedECDSAValidator installed as a second validator whose only guardian is the helper (weight 1, threshold 1,
/// delay 3 days), allowed to call one selector: `doRecovery`, a fallback that delegatecalls ZeroDev's RecoveryAction.
/// - Start: the helper calls `approve(hash, wallet)`; hash = keccak256(abi.encode(wallet, callData, nonce)) of the
///   recovery userOp. The proposal becomes valid 3 days later (EntryPoint `validAfter`).
/// - Cancel: the wallet (any passkey) calls `veto(hash)`, or removes the validator (see the B-invariants in the test).
/// - Complete: anyone sends that exact userOp with a paymaster after 3 days.
/// Why the helper and not the words key itself as guardian: the validator signs ERC-1271 for its guardians with no
/// delay (BackupWordsForkTest, B1).
library BackupWordsEncoding {
    uint48 internal constant DELAY = 3 days;
    uint24 internal constant HELPER_WEIGHT = 1;
    uint24 internal constant THRESHOLD = 1;

    /// Least `callGasLimit` a completion is sent with (V13 M1): an op that runs out of gas in `doRecovery` still uses
    /// up the proposal. The app's recovery puts exactly one new key (the new device's): measured 57.6k call gas with
    /// one fresh slot on Osaka forks; 2 × (57.6k + 88k for the slot under Amsterdam) = 291k → 300k. Longer lists
    /// rely on the bundler's estimate (two keys: 178k, 6 fresh slots). wallet-core `invariants.ts` has the same value.
    uint256 internal constant COMPLETION_MIN_CALL_GAS = 300_000;

    /// `doRecovery(address,bytes)` on RecoveryAction.
    bytes4 internal constant DO_RECOVERY_SELECTOR = 0xac39fd0f;

    uint256 internal constant MODULE_TYPE_VALIDATOR = 1;
    uint256 internal constant MODULE_TYPE_FALLBACK = 3;
    bytes1 internal constant CALLTYPE_DELEGATECALL = 0xff;

    /// Kernel ValidationId of the words validator: type 0x01 ‖ address.
    bytes21 internal constant WORDS_VALIDATION_ID =
        bytes21((uint168(0x01) << 160) | uint168(uint160(Addresses.WEIGHTED_ECDSA_VALIDATOR)));

    /// EntryPoint nonce key for userOps the words validator checks: mode 0x00 ‖ type 0x01 ‖ validator ‖ 2-byte key.
    /// Kernel ignores the 2-byte key, so 65,536 keys (each with its own sequence) reach the same validator.
    function nonceKey(uint16 key) internal pure returns (uint192) {
        return (uint192(0x01) << 176) | (uint192(uint160(Addresses.WEIGHTED_ECDSA_VALIDATOR)) << 16) | uint192(key);
    }

    // --- helper account ---

    function helperSalt(address wallet) internal pure returns (bytes32) {
        return keccak256(abi.encode("nyknyc.v2.backup-words", wallet));
    }

    /// Helper `initialize`: root = ZeroDev ECDSA validator owned by the words address (onInstall data = 20 bytes).
    function helperInitializeCall(address words) internal pure returns (bytes memory) {
        bytes21 root = bytes21((uint168(0x01) << 160) | uint168(uint160(Addresses.ECDSA_VALIDATOR)));
        return abi.encodeCall(IKernel.initialize, (root, address(0), abi.encodePacked(words), "", new bytes[](0)));
    }

    function helperInitCode(address words, address wallet) internal pure returns (bytes memory) {
        return abi.encodePacked(
            Addresses.FACTORY_STAKER,
            abi.encodeWithSignature(
                "deployWithFactory(address,bytes,bytes32)",
                Addresses.KERNEL_FACTORY,
                helperInitializeCall(words),
                helperSalt(wallet)
            )
        );
    }

    // --- setup (wallet, one passkey userOp) ---

    /// WeightedECDSAValidator `onInstall` data: guardians, weights, threshold, delay.
    function validatorData(address helper) internal pure returns (bytes memory) {
        address[] memory guardians = new address[](1);
        guardians[0] = helper;
        uint24[] memory weights = new uint24[](1);
        weights[0] = HELPER_WEIGHT;
        return abi.encode(guardians, weights, THRESHOLD, DELAY);
    }

    /// `installModule(3, RecoveryAction, selector ‖ hook 0 (= only the EntryPoint may call it) ‖
    /// abi.encode(selectorData = 0xff delegatecall, hookData = ""))`.
    function installActionCall() internal pure returns (bytes memory) {
        return abi.encodeCall(
            IKernel.installModule,
            (
                MODULE_TYPE_FALLBACK,
                Addresses.RECOVERY_ACTION,
                abi.encodePacked(
                    DO_RECOVERY_SELECTOR, address(0), abi.encode(abi.encodePacked(CALLTYPE_DELEGATECALL), bytes(""))
                )
            )
        );
    }

    /// `installModule(1, WeightedECDSAValidator, hook 0 ‖ abi.encode(validatorData, hookData = "", selector))`:
    /// the only selector the words validator may call is `doRecovery`.
    function installValidatorCall(address helper) internal pure returns (bytes memory) {
        return abi.encodeCall(
            IKernel.installModule,
            (
                MODULE_TYPE_VALIDATOR,
                Addresses.WEIGHTED_ECDSA_VALIDATOR,
                abi.encodePacked(
                    address(0), abi.encode(validatorData(helper), bytes(""), abi.encodePacked(DO_RECOVERY_SELECTOR))
                )
            )
        );
    }

    /// The setup the app asks one Face ID for: both installs, as a batch of calls from the wallet to itself.
    function setupCalls(address wallet, address helper) internal pure returns (Execution[] memory calls) {
        calls = new Execution[](2);
        calls[0] = Execution(wallet, 0, installActionCall());
        calls[1] = Execution(wallet, 0, installValidatorCall(helper));
    }

    // --- recovery ---

    /// The recovery userOp's callData: re-initialise the root WeightedValidator with the new list (threshold 100,
    /// every weight 100: A3 applies, a threshold-0 list would let anyone sign).
    function recoveryCallData(bytes[] memory newGuardians) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(
            DO_RECOVERY_SELECTOR,
            Addresses.WEIGHTED_VALIDATOR,
            WalletEncoding.validatorData(WalletEncoding.THRESHOLD, newGuardians)
        );
    }

    /// What the helper approves and the wallet vetoes: keccak256(abi.encode(sender, callData, nonce)).
    function proposalHash(address wallet, bytes memory callData, uint256 nonce) internal pure returns (bytes32) {
        return keccak256(abi.encode(wallet, callData, nonce));
    }

    /// The helper's callData to start a recovery.
    function approveCall(bytes32 hash, address wallet) internal pure returns (bytes memory) {
        return WalletEncoding.executeSingle(
            Addresses.WEIGHTED_ECDSA_VALIDATOR, 0, abi.encodeCall(IWeightedECDSAValidator.approve, (hash, wallet))
        );
    }

    /// The wallet's callData to cancel one recovery (signed by a passkey).
    function vetoCall(bytes32 hash) internal pure returns (bytes memory) {
        return WalletEncoding.executeSingle(
            Addresses.WEIGHTED_ECDSA_VALIDATOR, 0, abi.encodeCall(IWeightedECDSAValidator.veto, (hash))
        );
    }
}
