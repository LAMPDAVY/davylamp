pub mod beacon;
pub mod curves;
pub mod derive;
pub mod field;
pub mod solidity;
pub mod training;

use num_bigint::BigUint;

use curves::{curves, Curve};
use field::{mul, on_curve, probably_prime};

/// Checks the curve parameters themselves instead of trusting the constants: p and n prime, p of the rung's
/// size, G on the curve and of order n; for the warning curves, which are ours, every property of the rule.
pub fn check_curve(c: &Curve) -> Result<(), String> {
    if c.name.starts_with("Warn") {
        training::check_rule_curve(c, training::MAX_WARNING_BITS)?;
    }
    if c.p.bits() != c.bits {
        return Err(format!(
            "{}: p has {} bits, expected {}",
            c.name,
            c.p.bits(),
            c.bits
        ));
    }
    if !probably_prime(&c.p) || !probably_prime(&c.n) {
        return Err(format!("{}: p or n is not prime", c.name));
    }
    if !on_curve(c, &c.gx, &c.gy) {
        return Err(format!("{}: G is not on the curve", c.name));
    }
    let g = Some((c.gx.clone(), c.gy.clone()));
    if mul(c, &c.n, &g).is_some() {
        return Err(format!("{}: n * G is not the point at infinity", c.name));
    }
    Ok(())
}

pub struct RungPoint {
    pub rung_id: u8,
    pub curve: &'static str,
    pub counter: u64,
    pub x: BigUint,
    pub y: BigUint,
}

pub fn derive_all(beacon: &[u8; 32], chain_id: u64) -> Result<Vec<RungPoint>, String> {
    curves()
        .iter()
        .enumerate()
        .map(|(i, c)| {
            check_curve(c)?;
            let id = i as u8;
            let d = derive::derive(c, &derive::seed(beacon, chain_id, id))?;
            Ok(RungPoint {
                rung_id: id,
                curve: c.name,
                counter: d.counter,
                x: d.x,
                y: d.y,
            })
        })
        .collect()
}

pub fn hex32(v: &BigUint) -> String {
    format!("0x{:0>64}", v.to_str_radix(16))
}

pub fn to_json(points: &[RungPoint]) -> String {
    let items: Vec<String> = points
        .iter()
        .map(|p| {
            format!(
                "  {{\n    \"rungId\": {},\n    \"curve\": \"{}\",\n    \"counter\": {},\n    \"x\": \"{}\",\n    \"y\": \"{}\"\n  }}",
                p.rung_id,
                p.curve,
                p.counter,
                hex32(&p.x),
                hex32(&p.y)
            )
        })
        .collect();
    format!("[\n{}\n]", items.join(",\n"))
}
