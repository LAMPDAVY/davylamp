//! The lamp's curves, in rung order. The four armed rungs use SEC 2 version 2, section 2; the two warning
//! rungs use curves fixed by the training rule at 112 and 128 bits (script/gen-training-curves.ts), whose
//! properties `training::check_rule_curve` checks. All have a = 0.

use num_bigint::BigUint;
use num_traits::Num;

pub struct Curve {
    pub name: &'static str,
    pub bits: u64,
    pub p: BigUint,
    pub n: BigUint,
    pub b: BigUint,
    pub gx: BigUint,
    pub gy: BigUint,
}

fn h(s: &str) -> BigUint {
    BigUint::from_str_radix(s, 16).expect("hex constant")
}

pub fn curves() -> Vec<Curve> {
    vec![
        Curve {
            name: "Secp160k1",
            bits: 160,
            p: h("fffffffffffffffffffffffffffffffeffffac73"),
            n: h("0100000000000000000001b8fa16dfab9aca16b6b3"),
            b: BigUint::from(7u8),
            gx: h("3b4c382ce37aa192a4019e763036f4f5dd4d7ebb"),
            gy: h("938cf935318fdced6bc28286531733c3f03c4fee"),
        },
        Curve {
            name: "Secp192k1",
            bits: 192,
            p: h("fffffffffffffffffffffffffffffffffffffffeffffee37"),
            n: h("fffffffffffffffffffffffe26f2fc170f69466a74defd8d"),
            b: BigUint::from(3u8),
            gx: h("db4ff10ec057e9ae26b07d0280b7f4341da5d1b1eae06c7d"),
            gy: h("9b2f2f6d9c5628a7844163d015be86344082aa88d95e2f9d"),
        },
        Curve {
            name: "Secp224k1",
            bits: 224,
            p: h("fffffffffffffffffffffffffffffffffffffffffffffffeffffe56d"),
            n: h("010000000000000000000000000001dce8d2ec6184caf0a971769fb1f7"),
            b: BigUint::from(5u8),
            gx: h("a1455b334df099df30fc28a169a467e9e47075a90f7e650eb6b7a45c"),
            gy: h("7e089fed7fba344282cafbd6f7e319f7c0b0bd59e2ca4bdb556d61a5"),
        },
        Curve {
            name: "Secp256k1",
            bits: 256,
            p: h("fffffffffffffffffffffffffffffffffffffffffffffffffffffffefffffc2f"),
            n: h("fffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141"),
            b: BigUint::from(7u8),
            gx: h("79be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798"),
            gy: h("483ada7726a3c4655da4fbfc0e1108a8fd17b448a68554199c47d08ffb10d4b8"),
        },
        Curve {
            name: "Warn112",
            bits: 112,
            p: h("ffffffffffffffffffffffffff43"),
            n: h("1000000000000010de73b2b8cd925"),
            b: BigUint::from(2u8),
            gx: BigUint::from(2u8),
            gy: h("d9700600320e1e9a22803028f002"),
        },
        Curve {
            name: "Warn128",
            bits: 128,
            p: h("ffffffffffffffffffffffffffffad47"),
            n: h("10000000000000001e246bc1979c3bb07"),
            b: BigUint::from(7u8),
            gx: BigUint::from(1u8),
            gy: h("1ad2390df1bdfe422d7411186179fb92"),
        },
    ]
}
