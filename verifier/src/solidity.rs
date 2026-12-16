//! Reads `NAME = value;` constants from the generated Solidity test files, so the verifier can be pointed at
//! exactly what the Foundry tests use.

use std::collections::HashMap;

pub fn constants(source: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    // Join wrapped declarations, then split on statement ends.
    let flat: String = source.lines().map(str::trim).collect::<Vec<_>>().join(" ");
    for stmt in flat.split(';') {
        let Some((lhs, rhs)) = stmt.split_once(" = ") else {
            continue;
        };
        if !lhs.contains("constant") {
            continue;
        }
        let Some(name) = lhs.split_whitespace().last() else {
            continue;
        };
        let value = rhs
            .trim()
            .trim_start_matches("hex\"")
            .trim_end_matches('"')
            .trim_start_matches("0x");
        out.insert(name.to_string(), value.to_string());
    }
    out
}
