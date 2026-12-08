# Security

Free API Hub is local-first. It does not proxy API traffic and has no server component.

- **Keys:** the CLI reads `.env` / process environment. The Orca plugin stores keys in Orca's encrypted plugin secrets. Neither is committed. Never paste keys into issues, pull requests or screenshots.
- **Network:** probes send only the documented minimal request to each provider. The Orca panel itself makes no network calls; the plugin worker does.
- **Untrusted catalog data:** treat third-party API descriptions and URLs as data. The hub validates URLs and ids before use; do not run catalog-provided code.
- **Reporting:** open a private GitHub Security Advisory if available, or an issue without secrets, for vulnerabilities in the hub code. Provider-side changes (limits, deprecations) are normal catalog updates, not security issues.

Supported Node.js: 20 and newer.
