import { Cell, beginCell, Address } from '@ton/core';

import { sha512_sync, mnemonicToMlDsa44Seed, mnemonicToSlhDsaSha2_192sSeed } from '@ton/crypto';

// RSVK v2 opcodes (ASCII "RSVK")
const RSVK_V2_OPCODE = 0x5253564b;

// Post-quantum algorithm tags (to be verified against TONresistor/Tonnet-Browser#147)
// ML-DSA-44 tag: 48 bits (6 bytes)
const ML_DSA_44_TAG = Buffer.from([0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
// SLH-DSA-SHA2-192s tag: 8 bits (1 byte)
const SLH_DSA_TAG = 0x01;

// Bit sizes
const OPCODE_BITS = 32;
const ML_DSA_44_TAG_BITS = 48;
const ADDRESS_BITS = 266; // MsgAddressInt: 2 (anycast) + 8 (workchain) + 256 (hash)
const SHA512_BITS = 512;
const SLH_DSA_TAG_BITS = 8;

// Total root cell: 32 + 48 + 266 + 512 = 858 bits + 1 ref
const ROOT_CELL_BITS = OPCODE_BITS + ML_DSA_44_TAG_BITS + ADDRESS_BITS + SHA512_BITS;
// Total ref cell: 8 + 512 = 520 bits + 0 refs
const REF_CELL_BITS = SLH_DSA_TAG_BITS + SHA512_BITS;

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
 *   - ML-DSA-44 tag (48 bits): 6 bytes
 *   - wallet address (266 bits): MsgAddressInt
 *   - SHA-512 ML-DSA-44 hash (512 bits): 64 bytes
 *
 * Ref cell structure (520 bits + 0 refs):
 *   - SLH-DSA-SHA2-192s tag (8 bits): 1 byte
 *   - SHA-512 SLH-DSA hash (512 bits): 64 bytes
 */
export function buildReserveKeysV2Cell(
  walletAddress: string,
  mlDsa44Hash: Buffer,
  slhDsaHash: Buffer,
): Cell {
  // Build ref cell first (520 bits, no refs) using builder API
  const refCell = beginCell()
    // SLH-DSA tag (8 bits = 1 byte)
    .storeUint(SLH_DSA_TAG, SLH_DSA_TAG_BITS)
    // SHA-512 SLH-DSA hash (512 bits = 64 bytes)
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
    // Opcode (32 bits)
    .storeUint(RSVK_V2_OPCODE, OPCODE_BITS)
    // ML-DSA-44 tag (48 bits = 6 bytes)
    .storeBuffer(ML_DSA_44_TAG)
    // Wallet address (267 bits)
    .storeWritable(addressToBitsCell(walletAddress))
    // SHA-512 ML-DSA-44 hash (512 bits = 64 bytes)
    .storeBuffer(mlDsa44Hash)
    // Add reference to the ref cell
    .storeRef(refCell)
    .endCell();

  // Verify root cell bit count
  if (rootCell.bits.length !== ROOT_CELL_BITS) {
    throw new Error(
      `Root cell bit count mismatch: expected ${ROOT_CELL_BITS}, got ${rootCell.bits.length}`,
    );
  }

  // Diagnostic logging for PQ key registration debugging
  console.log('[PQ Debug] Built RSVK v2 cell:', rootCell.toBoc().toString('base64'));
  console.log('[PQ Debug] Root cell bits:', rootCell.bits.length, 'refs:', rootCell.refs.length);

  return rootCell;
}

/**
 * Convert a TON Address string to its MsgAddressInt bit representation (266 bits).
 * MsgAddressInt format:
 *   - 2 bits: anycast info (0)
 *   - 8 bits: workchain id (0 for regular accounts)
 *   - 256 bits: address hash (32 bytes)
 * Total: 266 bits
 */
function addressToBitsCell(addressStr: string): (builder: any) => void {
  return (builder: any) => {
    // Parse the friendly address to get the raw hash
    // Address.parseFriendly returns { address: Address, isBounceable: boolean }
    // The Address object has a hash property (Uint8Array) which is exactly what we need
    const parsed = Address.parseFriendly(addressStr);
    const addressBytes = Buffer.from(parsed.address.hash);

    // Write individual fields using the builder's store methods
    builder.storeUint(0, 2); // anycast info (2 bits, value 0)
    builder.storeInt(0, 8); // workchain (8 bits, value 0 for basechain)
    builder.storeBuffer(addressBytes, 32); // 256-bit address hash (32 bytes)
  };
}
