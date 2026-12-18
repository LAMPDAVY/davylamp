//! davy-verify: an independent check of the Davy Lamp's beacon and target points.
//!
//!   davy-verify derive <round> <compressed-signature-hex> <chain-id>
//!       Verify a drand quicknet round and print the four armed-rung points for that chain, as JSON.
//!   davy-verify check-test <DrandVectors.sol> <DerivedPoints.sol>
//!       Verify every round in the test vectors and re-derive the points the Foundry tests use.
//!   davy-verify derive-training <round> <compressed-signature-hex> <chain-id> <training-curves.json>
//!       Check every training curve and print the training-ground points for that chain, as JSON.
//!   davy-verify check-training <DrandVectors.sol> <TrainingVectors.sol>
//!       Check the training curves and re-derive the training points the Foundry tests use.

use std::process::ExitCode;

use davy_verify::training::{
    check_training_curve, curves_from_vectors, derive_training, parse_curves_json,
};
use davy_verify::{beacon, derive_all, field, hex32, solidity, to_json, RungPoint};
use num_bigint::BigUint;
use num_traits::Num;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let result = match args.first().map(String::as_str) {
        Some("derive") if args.len() == 4 => cmd_derive(&args[1], &args[2], &args[3]),
        Some("check-test") if args.len() == 3 => cmd_check_test(&args[1], &args[2]),
        Some("derive-training") if args.len() == 5 => {
            cmd_derive_training(&args[1], &args[2], &args[3], &args[4])
        }
        Some("check-training") if args.len() == 3 => cmd_check_training(&args[1], &args[2]),
        _ => Err(concat!(
            "usage: davy-verify derive <round> <signature-hex> <chain-id>\n",
            "       davy-verify check-test <DrandVectors.sol> <DerivedPoints.sol>\n",
            "       davy-verify derive-training <round> <signature-hex> <chain-id> <training-curves.json>\n",
            "       davy-verify check-training <DrandVectors.sol> <TrainingVectors.sol>"
        )
        .into()),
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

fn cmd_derive_training(
    round: &str,
    sig: &str,
    chain_id: &str,
    curves_path: &str,
) -> Result<(), String> {
    let round = parse_u64(round, "round")?;
    let chain_id = parse_u64(chain_id, "chain id")?;
    let beacon = beacon::verify(round, &unhex(sig)?)?;
    eprintln!("round {round} verified, beacon 0x{}", hex::encode(beacon));
    let json = std::fs::read_to_string(curves_path).map_err(|e| format!("{curves_path}: {e}"))?;
    let mut points = Vec::new();
    for (i, c) in parse_curves_json(&json)?.iter().enumerate() {
        check_training_curve(c)?;
        let d = derive_training(c, &beacon, chain_id, i as u8)?;
        points.push(RungPoint {
            rung_id: i as u8,
            curve: c.name,
            counter: d.counter,
            x: d.x,
            y: d.y,
        });
    }
    eprintln!("{} training curves checked", points.len());
    println!("{}", to_json(&points));
    Ok(())
}

fn cmd_check_training(vectors_path: &str, training_path: &str) -> Result<(), String> {
    let read = |p: &str| std::fs::read_to_string(p).map_err(|e| format!("{p}: {e}"));
    let vectors = solidity::constants(&read(vectors_path)?);
    let consts = solidity::constants(&read(training_path)?);
    let get = |k: &str| {
        consts
            .get(k)
            .cloned()
            .ok_or_else(|| format!("constant {k} not found"))
    };
    let big =
        |k: &str| get(k).and_then(|v| BigUint::from_str_radix(&v, 16).map_err(|e| e.to_string()));

    // The test beacon must be the randomness of a round whose signature verifies.
    let expected = get("BEACON")?;
    let mut beacon = None;
    let mut i = 0;
    while let Some(round) = vectors.get(&format!("ROUND_{i}")) {
        let round = parse_u64(round, "round")?;
        let sig = vectors
            .get(&format!("SIG_COMPRESSED_{i}"))
            .ok_or("signature missing")?;
        let r = beacon::verify(round, &unhex(sig)?)?;
        if hex::encode(r).eq_ignore_ascii_case(&expected) {
            beacon = Some((round, r));
        }
        i += 1;
    }
    let (round, beacon) =
        beacon.ok_or("the training test beacon is not the randomness of any verified round")?;
    let chain_id = parse_u64(&get("CHAIN_ID")?, "chain id")?;

    let mut failures = 0;
    for (id, c) in curves_from_vectors(&consts)?.iter().enumerate() {
        let key = c.name;
        let result = check_training_curve(c).and_then(|()| {
            let d = derive_training(c, &beacon, chain_id, id as u8)?;
            let counter = parse_u64(&get(&format!("{key}_COUNTER"))?, "counter")?;
            if d.counter != counter
                || d.x != big(&format!("{key}_DQX"))?
                || d.y != big(&format!("{key}_DQY"))?
            {
                return Err(format!(
                    "derived point differs: rust counter {} x {}",
                    d.counter,
                    hex32(&d.x)
                ));
            }
            // The test key must really be the discrete log of the test point.
            let q = field::mul(
                c,
                &big(&format!("{key}_K"))?,
                &Some((c.gx.clone(), c.gy.clone())),
            );
            if q != Some((big(&format!("{key}_QX"))?, big(&format!("{key}_QY"))?)) {
                return Err("test key does not give the test point".into());
            }
            Ok(d.counter)
        });
        match result {
            Ok(counter) => {
                println!("training rung {id} {key}: curve sound, counter {counter} and point match")
            }
            Err(e) => {
                failures += 1;
                eprintln!("training rung {id} {key}: {e}");
            }
        }
    }
    if failures > 0 {
        return Err(format!("{failures} training rung(s) failed"));
    }
    println!(
        "all training points derived from round {round} on chain {chain_id} match {training_path}"
    );
    Ok(())
}
