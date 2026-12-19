use davy_verify::beacon;
use davy_verify::curves::curves;
use davy_verify::derive::{derive, seed, MAX_COUNTER};
use davy_verify::field::{is_square, on_curve, probably_prime, sqrt};
use davy_verify::{check_curve, derive_all};
use num_bigint::BigUint;

// drand quicknet round 1, from the public API.
const ROUND_1_SIG: &str = "b55e7cb2d5c613ee0b2e28d6750aabbb78c39dcc96bd9d38c2c2e12198df95571de8e8e402a0cc48871c7089a2b3af4b";
const ROUND_1_RANDOMNESS: &str = "1466a6cd24e327188770752f6134001c64d6efcc590ccc26b721611ad96f165a";

#[test]
fn curve_parameters_are_sound() {
    for c in curves() {
        check_curve(&c).unwrap();
    }
}

#[test]
fn warning_curves_follow_the_rule_and_sit_below_the_armed_rungs() {
    let cs = curves();
    let names: Vec<&str> = cs.iter().map(|c| c.name).collect();
    assert_eq!(
        names,
        [
            "Secp160k1",
            "Secp192k1",
            "Secp224k1",
            "Secp256k1",
            "Warn112",
            "Warn128"
        ]
    );
    for c in &cs[4..] {
        davy_verify::training::check_rule_curve(c, 128).unwrap();
        assert!(c.bits < cs[0].bits);
    }
    let mut bad = curves().remove(4);
    bad.n -= 2u8;
    assert!(check_curve(&bad).is_err());
}

#[test]
fn sqrt_matches_squares_on_every_curve() {
    for c in curves() {
        let mut found = 0;
        for v in 1u32..200 {
            let a = BigUint::from(v) % &c.p;
            if is_square(&a, &c.p) {
                let r = sqrt(&a, &c.p).expect("root of a square");
                assert_eq!((&r * &r) % &c.p, a, "{}", c.name);
                found += 1;
            } else {
                assert!(
                    sqrt(&a, &c.p).is_none(),
                    "{}: non-square has no root",
                    c.name
                );
            }
        }
        assert!(found > 50);
    }
}

#[test]
fn round_1_verifies_and_gives_drand_randomness() {
    let r = beacon::verify(1, &hex::decode(ROUND_1_SIG).unwrap()).unwrap();
    assert_eq!(hex::encode(r), ROUND_1_RANDOMNESS);
}

#[test]
fn round_1_signature_fails_for_another_round() {
    assert!(beacon::verify(2, &hex::decode(ROUND_1_SIG).unwrap()).is_err());
    assert!(beacon::verify(0, &hex::decode(ROUND_1_SIG).unwrap()).is_err());
}

#[test]
fn tampered_signature_fails() {
    let mut sig = hex::decode(ROUND_1_SIG).unwrap();
    sig[47] ^= 1;
    assert!(beacon::verify(1, &sig).is_err());
    assert!(beacon::verify(1, &sig[..47]).is_err());
}

#[test]
fn derived_points_are_on_curve_even_and_first() {
    let beacon: [u8; 32] = hex::decode(ROUND_1_RANDOMNESS).unwrap().try_into().unwrap();
    for (i, c) in curves().iter().enumerate() {
        let s = seed(&beacon, 1, i as u8);
        let d = derive(c, &s).unwrap();
        assert!(d.counter < MAX_COUNTER);
        assert!(on_curve(c, &d.x, &d.y));
        assert!(!d.y.bit(0));
    }
}

#[test]
fn chain_id_and_beacon_change_every_point() {
    let a: [u8; 32] = hex::decode(ROUND_1_RANDOMNESS).unwrap().try_into().unwrap();
    let mut b = a;
    b[0] ^= 1;
    let base = derive_all(&a, 1).unwrap();
    for other in [derive_all(&a, 42161).unwrap(), derive_all(&b, 1).unwrap()] {
        for (p, q) in base.iter().zip(other.iter()) {
            assert_ne!(p.x, q.x);
        }
    }
}

#[test]
fn miller_rabin_rejects_composites() {
    assert!(!probably_prime(&BigUint::from(561u32))); // Carmichael number
    assert!(!probably_prime(&(BigUint::from(1u8) << 127u32)));
    assert!(probably_prime(&((BigUint::from(1u8) << 127u32) - 1u8)));
}

mod training {
    use davy_verify::curves::Curve;
    use davy_verify::training::{check_training_curve, parse_curves_json};
    use num_bigint::BigUint;

    fn curves() -> Vec<Curve> {
        let json = std::fs::read_to_string("../contracts/script/training-curves.json").unwrap();
        parse_curves_json(&json).unwrap()
    }

    #[test]
    fn every_published_training_curve_is_sound() {
        let cs = curves();
        assert_eq!(cs.len(), 11);
        for c in &cs {
            check_training_curve(c).unwrap();
        }
        assert_eq!(cs.first().unwrap().bits, 16);
        assert_eq!(cs.last().unwrap().bits, 96);
    }

    #[test]
    fn a_wrong_order_is_rejected() {
        for bump in [2u8, 4u8] {
            let mut c = curves().remove(4);
            c.n += BigUint::from(bump);
            assert!(check_training_curve(&c).is_err());
        }
        let mut half = curves().remove(4);
        half.n >>= 1u32;
        assert!(check_training_curve(&half).is_err());
    }

    #[test]
    fn an_anomalous_order_is_rejected() {
        let mut c = curves().remove(2);
        c.n = c.p.clone();
        assert!(check_training_curve(&c).is_err());
    }

    #[test]
    fn a_wrong_size_or_generator_is_rejected() {
        let mut c = curves().remove(3);
        c.bits = 48;
        assert!(check_training_curve(&c).is_err());
        let mut g = curves().remove(3);
        g.gy += 1u8;
        assert!(check_training_curve(&g).is_err());
    }
}
