//! Arithmetic modulo a prime and on a = 0 short Weierstrass curves, written for clarity, not speed.

use num_bigint::BigUint;
use num_integer::Integer;
use num_traits::{One, Zero};

use crate::curves::Curve;

/// Euler's criterion: a is a non-zero square mod p.
pub fn is_square(a: &BigUint, p: &BigUint) -> bool {
    let e = (p - 1u8) >> 1;
    a.modpow(&e, p).is_one()
}

/// Square root of a known non-zero square, by a closed formula instead of Tonelli-Shanks (which the TypeScript
/// derivation uses), so the two implementations do not share an algorithm.
/// p = 3 mod 4: a^((p + 1) / 4). p = 5 mod 8: Atkin's formula. Every armed-rung prime is one of the two.
pub fn sqrt(a: &BigUint, p: &BigUint) -> Option<BigUint> {
    let four = BigUint::from(4u8);
    let eight = BigUint::from(8u8);
    let r = if (p % &four) == BigUint::from(3u8) {
        a.modpow(&((p + 1u8) >> 2), p)
    } else if (p % &eight) == BigUint::from(5u8) {
        // Atkin (1992): v = (2a)^((p - 5) / 8), i = 2a v^2, r = a v (i - 1).
        let two_a: BigUint = (a << 1u32) % p;
        let v = two_a.modpow(&((p - 5u8) >> 3), p);
        let i = (&two_a * &v * &v) % p;
        (a * &v % p) * ((i + p - 1u8) % p) % p
    } else {
        return None;
    };
    if (&r * &r) % p == a % p {
        Some(r)
    } else {
        None
    }
}

fn inv(a: &BigUint, p: &BigUint) -> BigUint {
    a.modpow(&(p - 2u8), p)
}

/// Affine point; None is the point at infinity.
pub type Point = Option<(BigUint, BigUint)>;

pub fn on_curve(c: &Curve, x: &BigUint, y: &BigUint) -> bool {
    (y * y) % &c.p == (x * x * x + &c.b) % &c.p
}

pub fn add(c: &Curve, a: &Point, b: &Point) -> Point {
    let p = &c.p;
    match (a, b) {
        (None, q) | (q, None) => q.clone(),
        (Some((x1, y1)), Some((x2, y2))) => {
            let lambda = if x1 == x2 {
                if ((y1 + y2) % p).is_zero() {
                    return None;
                }
                // Doubling, a = 0: 3x^2 / 2y.
                (BigUint::from(3u8) * x1 * x1) % p * inv(&((y1 << 1) % p), p) % p
            } else {
                ((y2 + p - y1) % p) * inv(&((x2 + p - x1) % p), p) % p
            };
            let x3 = (&lambda * &lambda + p * 2u8 - x1 - x2) % p;
            let y3 = (&lambda * ((x1 + p - &x3) % p) + p - y1) % p;
            Some((x3, y3))
        }
    }
}

pub fn mul(c: &Curve, k: &BigUint, pt: &Point) -> Point {
    let mut acc: Point = None;
    let mut base = pt.clone();
    let mut k = k.clone();
    while !k.is_zero() {
        if k.is_odd() {
            acc = add(c, &acc, &base);
        }
        base = add(c, &base, &base);
        k >>= 1;
    }
    acc
}

/// Miller-Rabin with the first 24 primes as bases. Deterministic far beyond 2^64; for the 160 to 256-bit
/// values here the error probability is below 4^-24.
pub fn probably_prime(n: &BigUint) -> bool {
    const BASES: [u32; 24] = [
        2, 3, 5, 7, 11, 13, 17, 19, 23, 29, 31, 37, 41, 43, 47, 53, 59, 61, 67, 71, 73, 79, 83, 89,
    ];
    if n < &BigUint::from(2u8) {
        return false;
    }
    for b in BASES {
        let b = BigUint::from(b);
        if n == &b {
            return true;
        }
        if (n % &b).is_zero() {
            return false;
        }
    }
    let n1 = n - 1u8;
    let s = n1.trailing_zeros().unwrap_or(0);
    let d = &n1 >> s;
    'outer: for b in BASES {
        let mut x = BigUint::from(b).modpow(&d, n);
        if x.is_one() || x == n1 {
            continue;
        }
        for _ in 1..s {
            x = (&x * &x) % n;
            if x == n1 {
                continue 'outer;
            }
        }
        return false;
    }
    true
}
