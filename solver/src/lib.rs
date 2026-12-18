//! davy-solve: a reference solver for the Davy training ground.
//!
//! Finds k with k * G = Q on y^2 = x^3 + b over F_p (a = 0) by parallel Pollard rho with distinguished
//! points (van Oorschot and Wiener): every thread runs many walks at once, each step adds one of 32 fixed
//! points R_j = c_j G + d_j Q, and a walk that lands on a point whose x has `dp_bits` low zero bits reports it
//! to a shared table. Two walks that reach the same point (or its negative) with different coefficients give
//! the key. Steps use affine coordinates with one field inversion per batch of walks (Montgomery's trick).
//!
//! Expected work is about sqrt(pi * n / 2) group operations. This is a baseline, written to be read: field
//! elements are u64 with u128 products, so p must be below 2^64 (training rungs 16 to 64). It uses neither
//! the negation map nor the curve's endomorphism, which would each give a constant speed-up.

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// A curve y^2 = x^3 + b over F_p with a base point of prime order n, and the target Q.
#[derive(Clone, Debug)]
pub struct Problem {
    pub p: u64,
    pub n: u128,
    pub b: u64,
    pub g: (u64, u64),
    pub q: (u64, u64),
}

/// An affine point; None is the point at infinity.
pub type Point = Option<(u64, u64)>;

#[inline]
fn add_mod(a: u64, b: u64, p: u64) -> u64 {
    let (s, carry) = a.overflowing_add(b);
    if carry || s >= p {
        s.wrapping_sub(p)
    } else {
        s
    }
}

#[inline]
fn sub_mod(a: u64, b: u64, p: u64) -> u64 {
    if a >= b {
        a - b
    } else {
        a.wrapping_sub(b).wrapping_add(p)
    }
}

#[inline]
fn mul_mod(a: u64, b: u64, p: u64) -> u64 {
    ((a as u128 * b as u128) % p as u128) as u64
}

/// Inverse modulo p by the extended Euclidean algorithm. a must be non-zero mod p.
pub fn inv_mod(a: u64, p: u64) -> u64 {
    let (mut r0, mut r1) = (a as i128, p as i128);
    let (mut s0, mut s1) = (1i128, 0i128);
    while r1 != 0 {
        let q = r0 / r1;
        (r0, r1) = (r1, r0 - q * r1);
        (s0, s1) = (s1, s0 - q * s1);
    }
    debug_assert_eq!(r0, 1, "not invertible");
    s0.rem_euclid(p as i128) as u64
}

/// a * b mod m for m up to 2^127, by doubling, so no product overflows. Only used off the hot path.
pub fn mul_mod_u128(mut a: u128, mut b: u128, m: u128) -> u128 {
    a %= m;
    b %= m;
    let mut r = 0u128;
    while b > 0 {
        if b & 1 == 1 {
            r = (r + a) % m;
        }
        a = (a << 1) % m;
        b >>= 1;
    }
    r
}

/// Inverse modulo a prime m < 2^127, by Fermat.
pub fn inv_mod_u128(a: u128, m: u128) -> u128 {
    let (mut base, mut e, mut r) = (a % m, m - 2, 1u128);
    while e > 0 {
        if e & 1 == 1 {
            r = mul_mod_u128(r, base, m);
        }
        base = mul_mod_u128(base, base, m);
        e >>= 1;
    }
    r
}

impl Problem {
    pub fn on_curve(&self, (x, y): (u64, u64)) -> bool {
        let p = self.p;
        mul_mod(y, y, p) == add_mod(mul_mod(mul_mod(x, x, p), x, p), self.b % p, p)
    }

    pub fn add(&self, a: Point, b: Point) -> Point {
        let p = self.p;
        let ((x1, y1), (x2, y2)) = match (a, b) {
            (None, q) | (q, None) => return q,
            (Some(a), Some(b)) => (a, b),
        };
        let lambda = if x1 == x2 {
            if add_mod(y1, y2, p) == 0 {
                return None;
            }
            mul_mod(
                mul_mod(3, mul_mod(x1, x1, p), p),
                inv_mod(add_mod(y1, y1, p), p),
                p,
            )
        } else {
            mul_mod(sub_mod(y2, y1, p), inv_mod(sub_mod(x2, x1, p), p), p)
        };
        let x3 = sub_mod(sub_mod(mul_mod(lambda, lambda, p), x1, p), x2, p);
        let y3 = sub_mod(mul_mod(lambda, sub_mod(x1, x3, p), p), y1, p);
        Some((x3, y3))
    }

    pub fn mul(&self, k: u128, pt: Point) -> Point {
        let (mut acc, mut base, mut k) = (None, pt, k);
        while k > 0 {
            if k & 1 == 1 {
                acc = self.add(acc, base);
            }
            base = self.add(base, base);
            k >>= 1;
        }
        acc
    }

    /// a * G + b * Q.
    fn combo(&self, a: u128, b: u128) -> Point {
        self.add(self.mul(a, Some(self.g)), self.mul(b, Some(self.q)))
    }

    pub fn check(&self) -> Result<(), String> {
        if self.p < 5 || self.p.is_multiple_of(2) {
            return Err("p must be an odd prime".into());
        }
        if !self.on_curve(self.g) || !self.on_curve(self.q) {
            return Err("G or Q is not on the curve".into());
        }
        if self.mul(self.n, Some(self.g)).is_some() {
            return Err("n * G is not the point at infinity".into());
        }
        Ok(())
    }

    pub fn verify(&self, k: u128) -> bool {
        k > 0 && k < self.n && self.mul(k, Some(self.g)) == Some(self.q)
    }
}

/// Small, fast generator for walk coefficients. Not for secrets: the key is public once found.
struct XorShift(u64);

impl XorShift {
    fn next(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.0 = x;
        x
    }

    fn below(&mut self, n: u128) -> u128 {
        (((self.next() as u128) << 64) | self.next() as u128) % n
    }
}

const PARTITIONS: usize = 32;

/// Distinguished points seen so far: x, then (y, a, b) with the point equal to a * G + b * Q.
type DpTable = HashMap<u64, (u64, u128, u128)>;

#[derive(Clone, Copy)]
struct Walk {
    x: u64,
    y: u64,
    a: u128,
    b: u128,
    steps: u64,
}

pub struct Options {
    pub threads: usize,
    /// Distinguished points have this many low zero bits in x. None picks a value from the problem size.
    pub dp_bits: Option<u32>,
    pub seed: u64,
    /// Called about every two seconds with the number of steps taken so far.
    pub progress: Option<Box<dyn Fn(u64, Duration) + Send + Sync>>,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            threads: std::thread::available_parallelism().map_or(1, |n| n.get()),
            dp_bits: None,
            seed: 0x9e37_79b9_7f4a_7c15,
            progress: None,
        }
    }
}

pub struct Solution {
    pub k: u128,
    pub steps: u64,
    pub elapsed: Duration,
}

/// Expected group operations for rho: sqrt(pi * n / 2).
pub fn expected_steps(n: u128) -> f64 {
    (std::f64::consts::PI * n as f64 / 2.0).sqrt()
}

/// From two representations of the same x, return the key if it can be recovered.
fn key_from_collision(
    pr: &Problem,
    (y1, a1, b1): (u64, u128, u128),
    (y2, a2, b2): (u64, u128, u128),
) -> Option<u128> {
    let n = pr.n;
    let (num, den) = if y1 == y2 {
        // a1 G + b1 Q = a2 G + b2 Q  =>  k = (a1 - a2) / (b2 - b1)
        ((a1 + n - a2) % n, (b2 + n - b1) % n)
    } else {
        // a1 G + b1 Q = -(a2 G + b2 Q)  =>  k = -(a1 + a2) / (b1 + b2)
        ((2 * n - (a1 + a2) % n) % n, (b1 + b2) % n)
    };
    if den == 0 {
        return None;
    }
    let k = mul_mod_u128(num, inv_mod_u128(den, n), n);
    pr.verify(k).then_some(k)
}

pub fn solve(pr: &Problem, opts: Options) -> Result<Solution, String> {
    pr.check()?;
    if pr.q == pr.g {
        return Ok(Solution {
            k: 1,
            steps: 0,
            elapsed: Duration::ZERO,
        });
    }
    let threads = opts.threads.max(1);
    let sqrt_n = (pr.n as f64).sqrt();
    // Enough walks to keep every thread busy, few enough that small rungs do not waste work.
    let walks_per_thread = ((sqrt_n / (threads as f64 * 64.0)) as usize).clamp(4, 512);
    let total_walks = (walks_per_thread * threads) as f64;
    // After the collision each walk still needs about 2^dp steps to report it: keep that under an eighth of
    // the expected work.
    let dp_bits = opts.dp_bits.unwrap_or_else(|| {
        (sqrt_n / (8.0 * total_walks))
            .log2()
            .floor()
            .clamp(0.0, 30.0) as u32
    });
    let dp_mask = (1u64 << dp_bits) - 1;
    // A walk that wanders this long without a distinguished point is probably in a cycle: restart it.
    let max_walk = (20u64 << dp_bits).max(1 << 12);

    let mut rng = XorShift(opts.seed | 1);
    let table_r: Vec<((u64, u64), u128, u128)> = (0..PARTITIONS)
        .map(|_| loop {
            let (c, d) = (rng.below(pr.n), rng.below(pr.n));
            if let Some(pt) = pr.combo(c, d) {
                break (pt, c, d);
            }
        })
        .collect();

    let found = Arc::new(AtomicBool::new(false));
    let answer = Arc::new(Mutex::new(None::<u128>));
    let total = Arc::new(AtomicU64::new(0));
    let table: Arc<Mutex<DpTable>> = Arc::new(Mutex::new(HashMap::new()));
    let table_r = Arc::new(table_r);
    let start = Instant::now();

    std::thread::scope(|s| {
        for t in 0..threads {
            let (found, answer, total, table, table_r) = (
                found.clone(),
                answer.clone(),
                total.clone(),
                table.clone(),
                table_r.clone(),
            );
            let seed = opts.seed ^ (0x5851_f42d_4c95_7f2d_u64.wrapping_mul(t as u64 + 1));
            s.spawn(move || {
                let p = pr.p;
                let mut rng = XorShift(seed | 1);
                let fresh = |rng: &mut XorShift| loop {
                    let (a, b) = (rng.below(pr.n), rng.below(pr.n));
                    if let Some((x, y)) = pr.combo(a, b) {
                        break Walk {
                            x,
                            y,
                            a,
                            b,
                            steps: 0,
                        };
                    }
                };
                let mut walks: Vec<Walk> = (0..walks_per_thread).map(|_| fresh(&mut rng)).collect();
                let mut dx = vec![0u64; walks_per_thread];
                let mut prefix = vec![0u64; walks_per_thread];
                let mut local = 0u64;
                while !found.load(Ordering::Relaxed) {
                    // Batch inversion of every walk's x(R_j) - x.
                    let mut acc = 1u64;
                    for i in 0..walks_per_thread {
                        let j = (walks[i].x as usize) % PARTITIONS;
                        let mut d = sub_mod(table_r[j].0 .0, walks[i].x, p);
                        if d == 0 {
                            // The walk sits on +-R_j: restart it, rare.
                            walks[i] = fresh(&mut rng);
                            d = sub_mod(
                                table_r[(walks[i].x as usize) % PARTITIONS].0 .0,
                                walks[i].x,
                                p,
                            );
                            if d == 0 {
                                d = 1;
                            }
                        }
                        dx[i] = d;
                        prefix[i] = acc;
                        acc = mul_mod(acc, d, p);
                    }
                    let mut inv = inv_mod(acc, p);
                    for i in (0..walks_per_thread).rev() {
                        let inv_i = mul_mod(inv, prefix[i], p);
                        inv = mul_mod(inv, dx[i], p);
                        let w = &mut walks[i];
                        let j = (w.x as usize) % PARTITIONS;
                        let ((rx, ry), c, d) = table_r[j];
                        if sub_mod(rx, w.x, p) != dx[i] {
                            continue; // restarted above with a placeholder; step it next round
                        }
                        let lambda = mul_mod(sub_mod(ry, w.y, p), inv_i, p);
                        let x3 = sub_mod(sub_mod(mul_mod(lambda, lambda, p), w.x, p), rx, p);
                        let y3 = sub_mod(mul_mod(lambda, sub_mod(w.x, x3, p), p), w.y, p);
                        w.x = x3;
                        w.y = y3;
                        w.a = (w.a + c) % pr.n;
                        w.b = (w.b + d) % pr.n;
                        w.steps += 1;
                        if x3 & dp_mask == 0 {
                            let mine = (w.y, w.a, w.b);
                            let prior = {
                                let mut t = table.lock().unwrap();
                                match t.get(&x3) {
                                    Some(&other) => Some(other),
                                    None => {
                                        t.insert(x3, mine);
                                        None
                                    }
                                }
                            };
                            if let Some(other) = prior {
                                if let Some(k) = key_from_collision(pr, mine, other) {
                                    *answer.lock().unwrap() = Some(k);
                                    found.store(true, Ordering::Relaxed);
                                }
                            }
                            *w = fresh(&mut rng);
                        } else if w.steps > max_walk {
                            *w = fresh(&mut rng);
                        }
                    }
                    local += walks_per_thread as u64;
                    if local >= 1 << 16 {
                        total.fetch_add(local, Ordering::Relaxed);
                        local = 0;
                    }
                }
                total.fetch_add(local, Ordering::Relaxed);
            });
        }
        if let Some(report) = opts.progress.as_ref() {
            let mut last = Instant::now();
            while !found.load(Ordering::Relaxed) {
                std::thread::sleep(Duration::from_millis(50));
                if last.elapsed() >= Duration::from_secs(2) {
                    report(total.load(Ordering::Relaxed), start.elapsed());
                    last = Instant::now();
                }
            }
        }
    });

    let k = answer.lock().unwrap().ok_or("no key found")?;
    Ok(Solution {
        k,
        steps: total.load(Ordering::Relaxed),
        elapsed: start.elapsed(),
    })
}
