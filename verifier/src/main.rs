//! davy-verify: an independent check of the Davy Lamp's beacon and target points.
//!
//!   davy-verify derive <round> <compressed-signature-hex> <chain-id>
//!       Verify a drand quicknet round and print the four armed-rung points for that chain, as JSON.
//!   davy-verify check-test <DrandVectors.sol> <DerivedPoints.sol>
//!       Verify every round in the test vectors and re-derive the points the Foundry tests use.

use std::process::ExitCode;

use davy_verify::{beacon, derive_all, hex32, solidity, to_json};
use num_bigint::BigUint;
use num_traits::Num;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("derive") if args.len() == 4 => cmd_derive(&args[1], &args[2], &args[3]),
        Some("check-test") if args.len() == 3 => cmd_check_test(&args[1], &args[2]),
        _ => Err("usage: davy-verify derive <round> <signature-hex> <chain-id>\n       davy-verify check-test <DrandVectors.sol> <DerivedPoints.sol>".into()),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

fn parse_u64(s: &str, what: &str) -> Result<u64, String> {
    s.parse()
        .map_err(|_| format!("{what} must be a decimal integer, got {s}"))
}

fn unhex(s: &str) -> Result<Vec<u8>, String> {
    hex::decode(s.trim_start_matches("0x")).map_err(|e| format!("bad hex {s}: {e}"))
}

fn cmd_derive(round: &str, sig: &str, chain_id: &str) -> Result<(), String> {
    let round = parse_u64(round, "round")?;
    let chain_id = parse_u64(chain_id, "chain id")?;
    let beacon = beacon::verify(round, &unhex(sig)?)?;
    eprintln!("round {round} verified, beacon 0x{}", hex::encode(beacon));
    println!("{}", to_json(&derive_all(&beacon, chain_id)?));
    Ok(())
}

fn cmd_check_test(vectors_path: &str, points_path: &str) -> Result<(), String> {
    let read = |p: &str| std::fs::read_to_string(p).map_err(|e| format!("{p}: {e}"));
    let vectors = solidity::constants(&read(vectors_path)?);
    let points = solidity::constants(&read(points_path)?);
    let get = |m: &std::collections::HashMap<String, String>, k: &str| {
        m.get(k)
            .cloned()
            .ok_or_else(|| format!("constant {k} not found"))
    };

    let expected_beacon = get(&points, "BEACON")?;
    let mut beacon_round = None;
    let mut i = 0;
    while let Some(round) = vectors.get(&format!("ROUND_{i}")) {
        let round = parse_u64(round, "round")?;
        let randomness = beacon::verify(
            round,
            &unhex(&get(&vectors, &format!("SIG_COMPRESSED_{i}"))?)?,
        )?;
        let stated = get(&vectors, &format!("RANDOMNESS_{i}"))?;
        if hex::encode(randomness) != stated.to_lowercase() {
            return Err(format!(
                "round {round}: randomness 0x{} differs from the vectors' 0x{stated}",
                hex::encode(randomness)
            ));
        }
        println!("round {round}: signature verified, randomness matches");
        if stated.eq_ignore_ascii_case(&expected_beacon) {
            beacon_round = Some((round, randomness));
        }
        i += 1;
    }
    if i == 0 {
        return Err("no rounds found in the vectors".into());
    }
    let (round, beacon) =
        beacon_round.ok_or("the test beacon is not the randomness of any verified round")?;
    let chain_id = parse_u64(&get(&points, "CHAIN_ID")?, "chain id")?;

    let mut mismatches = 0;
    for p in derive_all(&beacon, chain_id)? {
        let key = p.curve.to_uppercase();
        let counter = parse_u64(&get(&points, &format!("{key}_COUNTER"))?, "counter")?;
        let qx = BigUint::from_str_radix(&get(&points, &format!("{key}_QX"))?, 16)
            .map_err(|e| e.to_string())?;
        let qy = BigUint::from_str_radix(&get(&points, &format!("{key}_QY"))?, 16)
            .map_err(|e| e.to_string())?;
        if p.counter == counter && p.x == qx && p.y == qy {
            println!(
                "rung {} {}: counter {} and point match",
                p.rung_id, p.curve, p.counter
            );
        } else {
            mismatches += 1;
            eprintln!(
                "rung {} {}: MISMATCH\n  rust:     counter {} x {} y {}\n  solidity: counter {} x {} y {}",
                p.rung_id, p.curve, p.counter, hex32(&p.x), hex32(&p.y), counter, hex32(&qx), hex32(&qy)
            );
        }
    }
    if mismatches > 0 {
        return Err(format!("{mismatches} rung(s) differ"));
    }
    println!("all points derived from round {round} on chain {chain_id} match {points_path}");
    Ok(())
}
