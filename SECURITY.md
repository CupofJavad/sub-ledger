# Security Policy

## Architecture Guarantees

`sub-ledger` is designed as a hostile-environment local utility:
- **Zero external npm dependencies** (`"dependencies": {}` — Node.js standard library only)
- **Loopback-only HTTP server** (`127.0.0.1` only — never binds `0.0.0.0`)
- **Strict Content Security Policy** (`default-src 'none'`, zero inline `<script>`/`<style>`, zero external URLs)
- **Zero unsafe DOM sinks** (no `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or `document.write`)
- **Zero cookies & zero telemetry** (no outbound network calls)
- **Cross-site write protection** (rejects cross-site `POST`/`DELETE` with HTTP `403` and enforces strict `Host` validation)

## Reporting a Vulnerability

Please use GitHub **Private Vulnerability Reporting** under the **Security → Advisories** tab rather than posting exploit details in a public issue.
