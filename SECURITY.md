# Security policy

## Reporting a vulnerability

Report privately through GitHub: open the repository's **Security** tab and choose **Report a vulnerability**
(https://github.com/pacong12/davylamp/security/advisories/new). Please do not open a public issue or pull
request for a security problem.

Include what you found, where (file and line, or contract address and chain), and how to reproduce it. We
reply within three days and keep you informed until it is fixed. We credit reporters who want credit.

## Scope

The contracts in `contracts/src`, deployed on testnet today and on mainnet after the audit, are the priority.
The scope, trust model and known issues are in [audit/README.md](audit/README.md); issues listed there as known
are design decisions.

Solving a rung is not a vulnerability: claim it through the contract, that is what it is for.

Nothing is audited or deployed to mainnet yet. A bug bounty with fixed rewards starts with mainnet.
