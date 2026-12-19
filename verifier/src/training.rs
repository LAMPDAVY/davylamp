//! The training ground's curves: small a = 0 curves read from the generated files instead of being trusted,
//! and every property the contract relies on checked here independently.

use num_bigint::BigUint;
use num_traits::{One, Zero};

use crate::curves::Curve;
use crate::derive::{derive, seed_in, Derived, TRAINING_DOMAIN};
use crate::field::{mul, on_curve, probably_prime};

/// Largest training curve, as in DavyTrainingGround.MAX_BITS: below the lamp's Warning tier.
pub const MAX_BITS: u64 = 96;
/// Smallest embedding degree accepted: no transfer of the discrete log to a field of size p^20 or less.
pub const MIN_EMBEDDING_DEGREE: u32 = 20;

/// Largest warning curve: the lamp's warning rungs sit at 112 and 128 bits, below the armed rungs.
pub const MAX_WARNING_BITS: u64 = 128;

/// Checks one training curve; see `check_rule_curve`.
pub fn check_training_curve(c: &Curve) -> Result<(), String> {
    check_rule_curve(c, MAX_BITS)
}

/// Checks a curve made by the public rule (training and warning rungs): p prime of the stated size, at most
/// `max_bits`, p = 7 (mod 12), n prime, n the full group order (inside the Hasse interval, so the cofactor is
/// 1), n * G = infinity, not anomalous, and an embedding degree above MIN_EMBEDDING_DEGREE.
pub fn check_rule_curve(c: &Curve, max_bits: u64) -> Result<(), String> {
    let name = c.name;
    if c.bits > max_bits || c.p.bits() != c.bits {
        return Err(format!(
            "{name}: p has {} bits, stated {}",
            c.p.bits(),
            c.bits
        ));
    }
    if &c.p % 12u8 != BigUint::from(7u8) {
        return Err(format!("{name}: p is not 7 mod 12"));
    }
    if !probably_prime(&c.p) || !probably_prime(&c.n) {
        return Err(format!("{name}: p or n is not prime"));
    }
    if c.b.is_zero() || c.b >= c.p || !on_curve(c, &c.gx, &c.gy) {
        return Err(format!("{name}: G is not on the curve"));
    }
    let w = (c.p.sqrt() << 1u32) + 2u8;
    let centre = &c.p + 1u8;
    if &c.n + &w < centre || c.n > &centre + &w {
        return Err(format!("{name}: n is outside the Hasse interval"));
    }
    if c.n == c.p {
        return Err(format!("{name}: anomalous curve (n = p)"));
    }
    if mul(c, &c.n, &Some((c.gx.clone(), c.gy.clone()))).is_some() {
        return Err(format!("{name}: n * G is not the point at infinity"));
    }
    let mut pk = BigUint::one();
    for k in 1..=MIN_EMBEDDING_DEGREE {
        pk = (pk * &c.p) % &c.n;
        if pk.is_one() {
            return Err(format!("{name}: embedding degree {k}"));
        }
    }
    Ok(())
}

pub fn derive_training(
    c: &Curve,
    beacon: &[u8; 32],
    chain_id: u64,
    rung_id: u8,
) -> Result<Derived, String> {
    derive(c, &seed_in(TRAINING_DOMAIN, beacon, chain_id, rung_id))
}

fn leak(s: String) -> &'static str {
    Box::leak(s.into_boxed_str())
}

fn big(hex: &str) -> Result<BigUint, String> {
    BigUint::parse_bytes(hex.trim_start_matches("0x").as_bytes(), 16)
        .ok_or_else(|| format!("bad hex {hex}"))
}

/// Reads script/training-curves.json. The file is written by gen-training-curves.ts in a fixed shape, so a
/// small scanner is enough: one object per curve with "name", "bits" and hex "p", "n", "b", "gx", "gy".
pub fn parse_curves_json(json: &str) -> Result<Vec<Curve>, String> {
    let field = |obj: &str, key: &str| -> Result<String, String> {
        let pat = format!("\"{key}\":");
        let start = obj.find(&pat).ok_or_else(|| format!("missing {key}"))? + pat.len();
        let rest = obj[start..].trim_start();
        let end = rest.find([',', '\n', '}']).unwrap_or(rest.len());
        Ok(rest[..end].trim().trim_matches('"').to_string())
    };
    json.split('{')
        .skip(1)
        .map(|obj| {
            Ok(Curve {
                name: leak(field(obj, "name")?),
                bits: field(obj, "bits")?
                    .parse()
                    .map_err(|_| "bad bits".to_string())?,
                p: big(&field(obj, "p")?)?,
                n: big(&field(obj, "n")?)?,
                b: big(&field(obj, "b")?)?,
                gx: big(&field(obj, "gx")?)?,
                gy: big(&field(obj, "gy")?)?,
            })
        })
        .collect()
}

/// Reads the curves out of the generated test/training/TrainingVectors.sol constants.
pub fn curves_from_vectors(
    consts: &std::collections::HashMap<String, String>,
) -> Result<Vec<Curve>, String> {
    let count: usize = consts
        .get("COUNT")
        .ok_or("COUNT not found")?
        .parse()
        .map_err(|_| "bad COUNT".to_string())?;
    let mut names: Vec<(u64, String)> = consts
        .keys()
        .filter_map(|k| k.strip_suffix("_BITS").map(str::to_string))
        .filter_map(|n| consts[&format!("{n}_BITS")].parse().ok().map(|b| (b, n)))
        .collect();
    names.sort();
    if names.len() != count {
        return Err(format!(
            "{} curves in the file, COUNT says {count}",
            names.len()
        ));
    }
    names
        .into_iter()
        .map(|(bits, n)| {
            let g = |f: &str| {
                consts
                    .get(&format!("{n}_{f}"))
                    .ok_or_else(|| format!("{n}_{f} not found"))
                    .and_then(|v| big(v))
            };
            Ok(Curve {
                name: leak(n.clone()),
                bits,
                p: g("P")?,
                n: g("N")?,
                b: g("B")?,
                gx: g("GX")?,
                gy: g("GY")?,
            })
        })
        .collect()
}
