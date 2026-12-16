//! drand quicknet: BLS signatures on G1 (min-sig), RFC 9380 hash-to-curve, unchained rounds.
//! Checked with blst, a different BLS library from the noble one used by the TypeScript scripts.

use blst::min_sig::{PublicKey, Signature};
use blst::BLST_ERROR;
use sha2::{Digest, Sha256};

/// Published by drand for chain 52db9ba70e0cc0f6eaf7803dd07447a1f5477735fd3f661792ba94600c84e971.
pub const PUBLIC_KEY: &str = "83cf0f2896adee7eb8b5f01fcad3912212c437e0073e911fb90022d3e760183c8c4b450b6a0a6c3ac6a5776a2d1064510d1fec758c921cc22b0e17e63aaf4bcb5ed66304de9cf809bd274ca73bab4af5a6e9c76a4bc09e76eae8991ef5ece45a";
pub const DST: &[u8] = b"BLS_SIG_BLS12381G1_XMD:SHA-256_SSWU_RO_NUL_";

/// Verifies a quicknet round and returns its randomness, sha256 of the compressed signature.
pub fn verify(round: u64, compressed_sig: &[u8]) -> Result<[u8; 32], String> {
    if round == 0 {
        return Err("round 0 does not exist".into());
    }
    if compressed_sig.len() != 48 {
        return Err(format!(
            "signature must be 48 bytes compressed, got {}",
            compressed_sig.len()
        ));
    }
    let pk_bytes = hex::decode(PUBLIC_KEY).expect("public key hex");
    let pk = PublicKey::from_bytes(&pk_bytes).map_err(|e| format!("public key: {e:?}"))?;
    let sig = Signature::from_bytes(compressed_sig).map_err(|e| format!("signature: {e:?}"))?;
    let message: [u8; 32] = Sha256::digest(round.to_be_bytes()).into();
    match sig.verify(true, &message, DST, &[], &pk, true) {
        BLST_ERROR::BLST_SUCCESS => Ok(Sha256::digest(compressed_sig).into()),
        e => Err(format!("round {round}: signature does not verify ({e:?})")),
    }
}
