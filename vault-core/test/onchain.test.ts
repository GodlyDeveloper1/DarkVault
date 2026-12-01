// The hashes and the signature must be exactly what the contracts in
// reactive/ compute. The expected values were made with ethers.
import assert from "node:assert/strict";
import { test } from "node:test";
import { secp256k1 } from "@noble/curves/secp256k1";
import { assetHashOf, callData, claimHashOf, evmAddressOf, isEvmAddress, outcomeDigest, signDigest, words } from "../src/index.ts";

const lotKey = "0x" + "11".repeat(32);
const salt = "0x" + "22".repeat(32);
const contract = "0x1234567890abcdef1234567890abcdef12345678";

test("the claim hash is keccak256(abi.encode(lotKey, to, salt))", () => {
  assert.equal(claimHashOf(lotKey, "0x00000000000000000000000000000000000000aa", salt), "0xc703b63fcef1a27347f8477448329929a673f3e61a467c31123937c2fd490448");
  // Checksummed or not, the same address.
  assert.equal(claimHashOf(lotKey, "0x00000000000000000000000000000000000000AA", salt), claimHashOf(lotKey, "0x00000000000000000000000000000000000000aa", salt));
});

test("the asset hash is keccak256(abi.encode(token, kind, value))", () => {
  assert.equal(assetHashOf(contract, 1, 7n), "0xdbf0c7a9dc1902b85b5af7899510b71230684e16047a965dab024ed5254a1a82");
});

test("the outcome digest matches VaultOutcomes.digest()", () => {
  const d = outcomeDigest({ chainId: 84532, outcomes: contract, lotKey, claimHash: salt, kind: 1, validUntil: 1767225600 });
  assert.equal(d, "0xb2918e1a56052d922522b9c6052db91417fb19a1a3f27e46c869a6a38950aa64");
});

test("signatures are what ecrecover expects, from the right address", () => {
  const secret = "0x" + "01".repeat(32);
  assert.equal(evmAddressOf(secret), "0x1a642f0E3c3aF545E7AcBD38b07251B3990914F1".toLowerCase());
  const sig = signDigest(secret, "0x" + "33".repeat(32));
  assert.deepEqual(sig, {
    v: 27,
    r: "0x67c28531f4285d702550725507545cc1b7c8fb6c89f3df0e5d58e670219511a8",
    s: "0x0e67d26ec697bb85be552f69b86621ade4f10e299c8adf9bbeaf03f663334914",
  });
  assert.ok(BigInt(sig.s) <= secp256k1.CURVE.n / 2n, "low s");
});

test("call data and results", () => {
  // lots(bytes32): selector then one word.
  const data = callData("lots(bytes32)", lotKey);
  assert.equal(data.length, 2 + 8 + 64);
  assert.deepEqual(words("0x" + "00".repeat(31) + "01" + "ff".repeat(32)), ["0x" + "00".repeat(31) + "01", "0x" + "ff".repeat(32)]);
  assert.ok(isEvmAddress(contract));
  assert.ok(!isEvmAddress("0x" + "0".repeat(40)));
  assert.throws(() => claimHashOf(lotKey, "nope", salt));
});
