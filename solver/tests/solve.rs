use davy_solve::{solve, Options, Problem};

/// The training curves of script/training-curves.json up to 48 bits, with a key we pick, so the solver's
/// answer can be compared with the truth.
fn curve(bits: u32) -> (u64, u128, u64, (u64, u64)) {
    let json = std::fs::read_to_string("../contracts/script/training-curves.json").unwrap();
    let obj = json
        .split('{')
        .find(|o| o.contains(&format!("\"bits\": {bits},")))
        .unwrap();
    let f = |k: &str| {
        let pat = format!("\"{k}\": \"0x");
        let s = &obj[obj.find(&pat).unwrap() + pat.len()..];
        u128::from_str_radix(&s[..s.find('"').unwrap()], 16).unwrap()
    };
    (
        f("p") as u64,
        f("n"),
        f("b") as u64,
        (f("gx") as u64, f("gy") as u64),
    )
}

fn problem_with_key(bits: u32, k: u128) -> Problem {
    let (p, n, b, g) = curve(bits);
    let mut pr = Problem { p, n, b, g, q: g };
    pr.q = pr.mul(k % n, Some(g)).unwrap();
    pr
}

#[test]
fn solves_every_small_training_curve() {
    for (bits, k) in [
        (16, 12_345u128),
        (24, 9_876_543),
        (32, 3_141_592_653),
        (40, 777_777_777_777),
    ] {
        let pr = problem_with_key(bits, k);
        let s = solve(
            &pr,
            Options {
                threads: 2,
                ..Options::default()
            },
        )
        .unwrap();
        assert_eq!(s.k, k % pr.n, "{bits} bits");
    }
}

#[test]
fn single_thread_and_fixed_dp_bits_work() {
    let pr = problem_with_key(32, 42);
    let s = solve(
        &pr,
        Options {
            threads: 1,
            dp_bits: Some(4),
            ..Options::default()
        },
    )
    .unwrap();
    assert_eq!(s.k, 42);
}

#[test]
fn trivial_key_is_found() {
    let pr = problem_with_key(16, 1);
    assert_eq!(solve(&pr, Options::default()).unwrap().k, 1);
}

#[test]
fn bad_inputs_are_refused() {
    let mut pr = problem_with_key(24, 5);
    pr.q.1 ^= 1;
    assert!(solve(&pr, Options::default()).is_err());
    let mut wrong_n = problem_with_key(24, 5);
    wrong_n.n += 2;
    assert!(solve(&wrong_n, Options::default()).is_err());
}
