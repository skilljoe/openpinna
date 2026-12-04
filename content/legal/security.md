---
title: Security
description: How OpenPinna protects the Evidence System and the people who use it.
---

# Security

Public-safety information needs careful handling. These are the controls in place today. If you are reviewing OpenPinna for procurement, email security@openpinna.com for our security questionnaire responses.

## Access control

- **Invite only.** There is no public sign-up. Accounts are created only after a participating organization confirms the person is authorized.
- **Multi-factor authentication required.** Evidence records can only be read or written from a session verified with a second factor.
- **Role-based access.** Each person has a role in their organization: viewer, investigator, auditor or admin. Roles are stored on the server and cannot be changed by the user.
- **Organization isolation.** Database row-level security keeps each organization's records invisible to every other organization.

## Integrity and accountability

- **Hash-chained chain of custody.** Every event on an evidence item (upload, view, download, tag change, share, export) is recorded with a SHA-256 hash linked to the previous event, so any later change to the history is detectable.
- **Append-only records.** No user, including admins, can edit or delete custody history through the application.
- **Audit log.** Changes to evidence, custody records and memberships are logged automatically with who, what and when. Auditors and admins in each organization can review their own log.

## Data protection

- **Canadian hosting.** Evidence System data is stored in Supabase's Canada (Central) region.
- **Encryption.** All traffic uses TLS with HSTS. Data is encrypted at rest.
- **Hardened website.** Strict Content Security Policy, clickjacking protection, and no third-party advertising or tracking scripts.
- **Spam and abuse protection.** Public forms use Cloudflare Turnstile and store only a one-way hash of the sender's IP address.

## What we have not done yet

OpenPinna is in its pilot phase. We have not yet completed an independent penetration test or a formal certification such as SOC 2. For U.S. agencies, we have not yet been assessed against the FBI CJIS Security Policy. We will publish each of these here as it is completed.

## Report a vulnerability

Email security@openpinna.com. We will acknowledge your report within 3 business days and will not take legal action against good-faith research that avoids privacy violations and service disruption.
