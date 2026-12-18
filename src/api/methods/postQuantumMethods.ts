import type { OnApiUpdate, ApiAccountWithMnemonic } from '../types';

import chains from '../chains';
import {
  derivePostQuantumKeyHashes,
  buildReserveKeysV2Cell,
  checkPqKeysOnChain,
} from '../chains/ton/postQuantum';
import { fetchStoredAccount, fetchStoredTonWallet } from '../common/accounts';
import { ApiTransactionError } from '../types';
import { fetchMnemonic } from './wallet';
import { parseAccountId } from '../../util/account';

let onUpdate: OnApiUpdate;

export function initPostQuantumMethods(_onUpdate: OnApiUpdate) {
  onUpdate = _onUpdate;
}

const { ton } = chains;

const POST_QUANTUM_REGISTRATION_AMOUNT = 1_000_000n; // 0.001 TON in nanoton

/**
 * Prepare post-quantum key registration:
 * 1. Decrypt mnemonic from storage
 * 2. Derive post-quantum key hashes
 * 3. Estimate fee for self-transfer transaction
 */
export async function preparePostQuantumRegistration(
  accountId: string,
  password: string,
): Promise<{
  mlDsa44HashHex: string;
  slhDsaHashHex: string;
  fee: bigint;
  amount: bigint;
}> {
  const mnemonic = await fetchMnemonic(accountId, password);

  // Derive post-quantum key hashes
  const { mlDsa44HashHex, slhDsaHashHex } = await derivePostQuantumKeyHashes(mnemonic, password);

  // Get wallet address for fee estimation
  const { address } = await fetchStoredTonWallet(accountId);

  // Build the Cell with the real wallet address
  const mlDsa44HashBuffer = Buffer.from(mlDsa44HashHex, 'hex');
  const slhDsaHashBuffer = Buffer.from(slhDsaHashHex, 'hex');
  const testCell = buildReserveKeysV2Cell(
    address,
    mlDsa44HashBuffer,
    slhDsaHashBuffer,
  );

  // Estimate fee using checkTransactionDraft
  const draftResult = await ton.checkTransactionDraft({
    accountId,
    amount: POST_QUANTUM_REGISTRATION_AMOUNT,
    toAddress: address,
    data: testCell,
  });

  if ('error' in draftResult) {
    throw new Error(`Fee estimation failed: ${draftResult.error}`);
  }

  const fee = draftResult.fee ?? 0n;

  return {
    mlDsa44HashHex,
    slhDsaHashHex,
    fee,
    amount: POST_QUANTUM_REGISTRATION_AMOUNT,
  };
}

/**
 * Submit post-quantum key registration transaction:
 * 1. Decrypt mnemonic
 * 2. Derive post-quantum key hashes (re-verify)
 * 3. Build Cell from confirmed hashes
 * 4. Send self-transfer transaction with Cell payload
 */
export async function submitPostQuantumRegistration(
  accountId: string,
  password: string,
  mlDsa44HashHex: string,
  slhDsaHashHex: string,
): Promise<{ transactionHash: string }> {
  const mnemonic = await fetchMnemonic(accountId, password);
  if (!mnemonic) {
    throw new Error('Failed to fetch mnemonic');
  }

  // Re-derive to verify consistency
  const { mlDsa44HashHex: derivedMlDsa44Hash, slhDsaHashHex: derivedSlhDsaHash } =
    await derivePostQuantumKeyHashes(mnemonic, password);

  if (derivedMlDsa44Hash !== mlDsa44HashHex || derivedSlhDsaHash !== slhDsaHashHex) {
    throw new Error('Hash mismatch: derived hashes do not match provided hashes');
  }

  // Get wallet address
  const storedAccount = await fetchStoredAccount<ApiAccountWithMnemonic>(accountId);
  const { address: selfAddress } = storedAccount.ton;

  // Build the Cell from confirmed hashes using the real wallet address
  const mlDsa44HashBuffer = Buffer.from(mlDsa44HashHex, 'hex');
  const slhDsaHashBuffer = Buffer.from(slhDsaHashHex, 'hex');
  const cell = buildReserveKeysV2Cell(
    selfAddress,
    mlDsa44HashBuffer,
    slhDsaHashBuffer,
  );

  // Submit self-transfer transaction
  const result = await ton.submitTransfer({
    accountId,
    password,
    toAddress: selfAddress,
    amount: POST_QUANTUM_REGISTRATION_AMOUNT,
    data: cell,
  });

  if ('error' in result) {
    throw new Error(result.error || 'Failed to submit post-quantum registration');
  }

  return { transactionHash: result.msgHashNormalized };
}

/**
 * Check if PQ keys are registered on-chain for the given account.
 * Wraps the blockchain check with account context.
 */
export async function checkPqKeysRegistration(accountId: string): Promise<{ hasRecord: boolean }> {
  const { network } = parseAccountId(accountId);
  const { address } = await fetchStoredTonWallet(accountId);
  const hasRecord = await checkPqKeysOnChain(network, address);
  return { hasRecord };
}
