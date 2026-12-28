# Security Policy

## Supported versions

| Version | Supported |
| --- | --- |
| 1.2.x | Yes |
| < 1.2.0 | No |

## Reporting a vulnerability

Please report vulnerabilities privately through GitHub Security Advisories:

https://github.com/phoenine/obsidian-glean/security/advisories/new

Do not open a public issue for reports that involve credentials, sensitive data, or exploitable behavior. Include the affected version, steps to reproduce, and potential impact in the advisory.

## Scope and reminders

- ZhaiZhai Glean stores books, excerpts, and plugin data locally in your vault and plugin folder (`<vault>/.obsidian/plugins/zhaizhai/`).
- AI is off by default. When enabled, requests go directly from Obsidian to the API endpoint you configure; the API key is stored in plain text in the local plugin `data.json` and is not encrypted.
- Never include API keys, vault contents, or other secrets in bug reports, logs, screenshots, or public issues.
- Official release assets are built by GitHub Actions from this repository; download releases from https://github.com/phoenine/obsidian-glean/releases.
