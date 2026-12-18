import { Cell, beginCell, Address } from '@ton/core';

import { sha512_sync, mnemonicToMlDsa44Seed, mnemonicToSlhDsaSha2_192sSeed } from '@ton/crypto';

import { callToncenterV3 } from './toncenter/other';
import type { ApiNetwork } from '../../types/misc';

// RSVK v2 opcodes (ASCII "RSVK") — per Tonnet/Tonnet-Browser specification
const RSVK_V2_OPCODE = 0x5253564b;
const FORMAT_VERSION = 2;
export const MAINNET_GLOBAL_ID = -239;
const ML_DSA_TAG = 1;
const SLH_DSA_TAG = 2;

// Bit sizes
const OPCODE_BITS = 32;
const FORMAT_VERSION_BITS = 8;
const GLOBAL_ID_BITS = 32;
const SHA512_BITS = 512;
const TAG_BITS = 8;

// Root cell: 32 + 8 + 32 + 267 + 8 + 512 = 859 bits + 1 ref
const ROOT_CELL_BITS = OPCODE_BITS + FORMAT_VERSION_BITS + GLOBAL_ID_BITS + 267 + TAG_BITS + SHA512_BITS;
// Ref cell: 8 + 512 = 520 bits + 0 refs
const REF_CELL_BITS = TAG_BITS + SHA512_BITS;

/**
 * Derive post-quantum key hashes from a mnemonic phrase.
 * Security: seeds are zeroed in a finally block after public key derivation.
 */
export async function derivePostQuantumKeyHashes(
  mnemonic: string[],
  password?: string,
): Promise<{ mlDsa44HashHex: string; slhDsaHashHex: string }> {
  let seed32: Buffer | undefined;
  let seed72: Buffer | undefined;

  try {
    // Derive seeds (32 bytes for ML-DSA-44, 72 bytes for SLH-DSA-SHA2-192s)
    seed32 = await mnemonicToMlDsa44Seed(mnemonic, password ?? null);
    seed72 = await mnemonicToSlhDsaSha2_192sSeed(mnemonic, password ?? null);

    // Dynamic import to avoid SSR/window issues in Web Worker context
    const { mlDsa44, slhDsaSha2_192s } = await import('@ton/crypto/post-quantum.mjs');

    // Derive public keys from seeds
    const mlDsa44PubKey = mlDsa44.publicKeyFromSeed(seed32 as Uint8Array);
    const slhDsaPubKey = slhDsaSha2_192s.publicKeyFromSeed(seed72 as Uint8Array);

    // Compute SHA-512 hashes of public keys (not seeds!)
    const mlDsa44HashHex = sha512_sync(Buffer.from(mlDsa44PubKey)).toString('hex');
    const slhDsaHashHex = sha512_sync(Buffer.from(slhDsaPubKey)).toString('hex');

    return { mlDsa44HashHex, slhDsaHashHex };
  } finally {
    // Security requirement: zero seeds from memory immediately after use
    if (seed32) {
      seed32.fill(0);
    }
    if (seed72) {
      seed72.fill(0);
    }
  }
}

/**
 * Build the RSVK v2 Cell for post-quantum key registration.
 *
 * Root cell structure (859 bits + 1 ref):
 *   - opcode (32 bits): 0x5253564b ("RSVK")
 *   - format_version (8 bits): 2
 *   - global_id (32 bits): -239 (signed, mainnet)
 *   - wallet_address (267 bits): internal tag + anycast + workchain + hash
 *   - ml_dsa_tag (8 bits): 1
 *   - SHA-512 ML-DSA-44 hash (512 bits): 64 bytes
 *
 * Ref cell structure (520 bits + 0 refs):
 *   - slh_dsa_tag (8 bits): 2
 *   - SHA-512 SLH-DSA hash (512 bits): 64 bytes
 */
export function buildReserveKeysV2Cell(
  walletAddress: string,
  mlDsa44Hash: Buffer,
  slhDsaHash: Buffer,
): Cell {
  // Build ref cell first (520 bits, no refs)
  const refCell = beginCell()
    .storeUint(SLH_DSA_TAG, TAG_BITS)
    .storeBuffer(slhDsaHash)
    .endCell();

  // Verify ref cell bit count
  if (refCell.bits.length !== REF_CELL_BITS) {
    throw new Error(
      `Ref cell bit count mismatch: expected ${REF_CELL_BITS}, got ${refCell.bits.length}`,
    );
  }

  // Build root cell (859 bits + 1 ref)
  const rootCell = beginCell()
    .storeUint(RSVK_V2_OPCODE, OPCODE_BITS)
    .storeUint(FORMAT_VERSION, FORMAT_VERSION_BITS)
    .storeInt(MAINNET_GLOBAL_ID, GLOBAL_ID_BITS)
    .storeAddress(Address.parse(walletAddress)) // 267 bits: internal tag + anycast + workchain + hash
    .storeUint(ML_DSA_TAG, TAG_BITS)
    .storeBuffer(mlDsa44Hash)
    .storeRef(refCell)
    .endCell();

  // Verify root cell bit count
  if (rootCell.bits.length !== ROOT_CELL_BITS) {
    throw new Error(
      `Root cell bit count mismatch: expected ${ROOT_CELL_BITS}, got ${rootCell.bits.length}`,
    );
  }

  return rootCell;
}

/**
 * Check if PQ keys are registered on-chain by scanning recent transactions
 * for the RSVK opcode (0x5253564b = "RSVK" in ASCII).
 * Returns true if a matching outgoing message is found.
 * Silently fails and returns false on API errors.
 */
export async function checkPqKeysOnChain(
  network: ApiNetwork,
  walletAddress: string,
): Promise<boolean> {
  const RSVK_OPCODE = '5253564b'; // 0x5253564b in hex string
  try {
    const { transactions } = await callToncenterV3<{
      transactions: Array<{ in_msg?: { opcode?: string }; out_msgs?: Array<{ opcode?: string }> }>;
    }>(network, '/transactions', {
      account: walletAddress,
      limit: 50,
      sort: 'desc',
    });

    for (const tx of transactions) {
      // Check outgoing messages for RSVK opcode
      if (tx.out_msgs) {
        for (const msg of tx.out_msgs) {
          if (msg.opcode === RSVK_OPCODE) {
            return true;
          }
        }
      }
    }
  } catch {
    // Silently fail — caller should treat as "not found"
  }
  return false;
}
