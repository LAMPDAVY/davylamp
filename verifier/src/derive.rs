//! Target point derivation, written from the specification in contracts/README.md:
//!
//!   seed = keccak256(abi.encode(keccak256("davy.lamp.point.v1"), chainId, rungId, beacon))
//!   x_i  = uint256(keccak256(abi.encode(seed, i))) mod p, for the first i where x^3 + b is a non-zero square
//!   Q    = (x_i, the even square root)

use num_bigint::BigUint;
use num_traits::Zero;
use tiny_keccak::{Hasher, Keccak};

use crate::curves::Curve;
use crate::field::{is_square, on_curve, sqrt};

pub const MAX_COUNTER: u64 = 64;

pub fn keccak(parts: &[&[u8]]) -> [u8; 32] {
    let mut k = Keccak::v256();
    for p in parts {
        k.update(p);
    }
    let mut out = [0u8; 32];
    k.finalize(&mut out);
    out
}

/// A uint256 as its 32-byte ABI word.
fn word(v: u64) -> [u8; 32] {
    let mut w = [0u8; 32];
    w[24..].copy_from_slice(&v.to_be_bytes());
    w
}

pub const LAMP_DOMAIN: &[u8] = b"davy.lamp.point.v1";
pub const TRAINING_DOMAIN: &[u8] = b"davy.training.point.v1";

/// The lamp's seed.
pub fn seed(beacon: &[u8; 32], chain_id: u64, rung_id: u8) -> [u8; 32] {
    seed_in(LAMP_DOMAIN, beacon, chain_id, rung_id)
}

/// seed = keccak256(abi.encode(keccak256(tag), chainId, rungId, beacon)), for a given domain tag.
pub fn seed_in(tag: &[u8], beacon: &[u8; 32], chain_id: u64, rung_id: u8) -> [u8; 32] {
    let domain = keccak(&[tag]);
    keccak(&[&domain, &word(chain_id), &word(rung_id as u64), beacon])
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Derived {
    pub counter: u64,
    pub x: BigUint,
    pub y: BigUint,
}

pub fn derive(c: &Curve, seed: &[u8; 32]) -> Result<Derived, String> {
    for i in 0..MAX_COUNTER {
        let x = BigUint::from_bytes_be(&keccak(&[seed, &word(i)])) % &c.p;
        let rhs = (&x * &x * &x + &c.b) % &c.p;
        if rhs.is_zero() || !is_square(&rhs, &c.p) {
            continue;
        }
        let mut y = sqrt(&rhs, &c.p).ok_or_else(|| format!("{}: square root failed", c.name))?;
        if y.bit(0) {
            y = &c.p - y;
        }
        debug_assert!(on_curve(c, &x, &y));
        return Ok(Derived { counter: i, x, y });
    }
    Err(format!(
        "{}: no point within {} candidates",
        c.name, MAX_COUNTER
    ))
}
