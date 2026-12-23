# Security policy

We support the [latest stable release](https://github.com/NKKFu/knotch/releases/latest). When reporting an issue on an earlier build, include that version so we can check whether the problem is still present.

## Report a vulnerability

[Open a private GitHub security advisory](https://github.com/NKKFu/knotch/security/advisories/new). Keep security reports out of public issues and pull requests. Include the app version, OS and architecture, installation format, affected integration, impact and minimal steps to reproduce using synthetic data. Remove tokens, session IDs, credentials, file paths and private prompts. Please coordinate disclosure through the private report.

## Trust boundaries

- Hooks and provider plugins run on your account. Review the proposed configuration before connecting. Approvals are scoped to a single request. If in doubt, respond in the original tool.
- Session history and command previews may contain private text. Disable previews before sharing your screen. Redaction is best effort.
- Automatic checks contact GitHub. Disable them in **Settings → Updates**. Releases include SHA-256 checksums for integrity. Checksums hosted alongside a download rely on the same GitHub account and release infrastructure.
- On macOS v0.3.0 and later, a signed, bundle-specific Sparkle feed and an Ed25519 signature over the full DMG protect updates. The public key ships in the app. A signature failure stops the update. The initial download still requires trusting the release source. Report suspected signing key compromise privately.
- The v0.3.0 Mac packages use ad hoc signatures and have no Apple notarization. Windows packages are unsigned. [Build from source](README.md#run-from-source) if your environment requires it.
