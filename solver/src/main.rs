//! davy-solve: find the key of a Davy training rung.
//!
//!   davy-solve --p <hex> --n <hex> --b <hex> --gx <hex> --gy <hex> --qx <hex> --qy <hex>
//!              [--threads <count>] [--dp-bits <bits>]
//!
//! `bun script/training-claim.ts params <rung>` prints this command for a deployed rung. The key is printed
//! in decimal and hex on stdout; progress goes to stderr.

use std::process::ExitCode;

use davy_solve::{expected_steps, solve, Options, Problem};

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

fn hex(s: &str) -> Result<u128, String> {
    u128::from_str_radix(s.trim_start_matches("0x"), 16).map_err(|e| format!("bad hex {s}: {e}"))
}

fn field(s: &str) -> Result<u64, String> {
    u64::try_from(hex(s)?)
        .map_err(|_| format!("{s} is 64 bits or more: this solver handles rungs up to 64 bits"))
}

fn run() -> Result<(), String> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let opt = |name: &str| -> Option<&str> {
        args.iter()
            .position(|a| a == name)
            .and_then(|i| args.get(i + 1))
            .map(String::as_str)
    };
    let need = |name: &str| opt(name).ok_or_else(|| format!("missing {name}\n{USAGE}"));
    let pr = Problem {
        p: field(need("--p")?)?,
        n: hex(need("--n")?)?,
        b: field(need("--b")?)?,
        g: (field(need("--gx")?)?, field(need("--gy")?)?),
        q: (field(need("--qx")?)?, field(need("--qy")?)?),
    };
    let mut opts = Options::default();
    if let Some(t) = opt("--threads") {
        opts.threads = t.parse().map_err(|_| "--threads must be a number")?;
    }
    if let Some(d) = opt("--dp-bits") {
        opts.dp_bits = Some(d.parse().map_err(|_| "--dp-bits must be a number")?);
    }
    let expected = expected_steps(pr.n);
    eprintln!(
        "p {} bits, n {} bits, {} threads, about {:.3e} steps expected",
        64 - pr.p.leading_zeros(),
        128 - pr.n.leading_zeros(),
        opts.threads,
        expected
    );
    opts.progress = Some(Box::new(move |steps, t| {
        let rate = steps as f64 / t.as_secs_f64().max(1e-9);
        eprintln!(
            "{:>8.1}s  {:.3e} steps  {:.2e}/s  {:>5.1}% of expected",
            t.as_secs_f64(),
            steps as f64,
            rate,
            100.0 * steps as f64 / expected
        );
    }));
    let s = solve(&pr, opts)?;
    if !pr.verify(s.k) {
        return Err("internal error: the key found does not verify".into());
    }
    eprintln!(
        "found after {:.3e} steps in {:.2}s; k * G = Q checked",
        s.steps as f64,
        s.elapsed.as_secs_f64()
    );
    println!("{}", s.k);
    println!("0x{:x}", s.k);
    Ok(())
}

const USAGE: &str =
    "usage: davy-solve --p <hex> --n <hex> --b <hex> --gx <hex> --gy <hex> --qx <hex> --qy <hex> \
[--threads <count>] [--dp-bits <bits>]";
