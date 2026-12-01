# Howl Cloud Sync — Security Specification (Phase 0 TDD)

## 1. Data Invariants
1. **Strict Authentication (Verified Google or Anonymous Device Session)**: Every read and write requires an authenticated Firebase user with either `email_verified == true` (Google Sign-In on web) or `firebase.sign_in_provider == 'anonymous'` (Android APK / standalone passcode unlock), with all household access cryptographically gated by `passcodeHash` / `joinProof`.
2. **Non-Enumerable Households**: Listing `/households` or `/users` is strictly denied (`allow list: if false`).
3. **Passcode Verification Gate**: A user cannot join `/households/{householdId}/members/{uid}` unless they supply `joinProof` strictly matching `households/{householdId}.passcodeHash` (or are creating the household atomically as `owner`).
4. **Master Gate Membership**: Every household document and subcollection (`members`, `channels`, `messages`, `attachments`, `typing`) requires active membership at `/households/{householdId}/members/{request.auth.uid}`.
5. **PII Isolation**: `/users/{uid}` is strictly readable and writable only by `request.auth.uid == uid`. Shared household member documents never store emails or phone numbers.
6. **Author & Role Integrity**: Messages can only be created with `senderId == request.auth.uid`, edited only by their original sender, and deleted only by their original sender or the household owner. Members cannot self-escalate `role` to `owner`.
7. **Temporal & Volumetric Integrity**: All `createdAt` and `updatedAt` timestamps must equal `request.time`. All string fields and attachment payloads have strict `.size()` limits, and `participantIds` is bounded to `<= 2`.

## 2. The Dirty Dozen Attack Payloads (All Must Return PERMISSION_DENIED)
1. **Unverified Email Write**: Auth token with `email_verified: false` attempts to create `/users/{uid}`.
2. **Household Enumeration Scrape**: Signed-in user attempts `list` on `/households`.
3. **Wrong Passcode Join**: Outsider attempts to create `/households/{hhId}/members/{outsiderUid}` with invalid `joinProof`.
4. **Role Self-Escalation on Join**: User joining an existing household attempts to set `role: "owner"`.
5. **Role Escalation on Update**: Existing `member` attempts to update their own member doc to `role: "owner"`.
6. **Shadow Field Injection**: Member attempts to create a message with an extra undeclared field `isAdmin: true`.
7. **Sender Identity Spoofing**: Member A attempts to create a message with `senderId: memberBUid`.
8. **Cross-Author Message Edit**: Member B attempts to edit Member A's message text.
9. **ID Poisoning Attack**: Attacker attempts to create a channel with an invalid 200-char or special-character document ID.
10. **Denial-of-Wallet Oversized Payload**: Member attempts to send a message with `text` > 4000 chars or attachment `dataUrl` > 680000 chars.
11. **Backdated Timestamp Forgery**: Member attempts to create a message with a client-forged `createdAt` timestamp instead of `request.time`.
12. **Cross-User Profile Read (PII Leak)**: User A attempts to `get` `/users/{userBUid}`.
