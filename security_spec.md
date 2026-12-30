# Tanza-MD Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. **Admin-Only Ownership**: Only verified administrators (`request.auth.token.email_verified == true` and either bootstrapped owner email `peterjoram21@gmail.com` or an existing `/admins/{uid}` document) may read or write any Tanza-MD configuration, passcode hash, device status, ping target, group guard, banned user PII, or AI Studio log.
2. **No Plaintext Secrets**: `/adminConfig/security` stores ONLY a salted `scrypt` hex hash (`salt:key`), never plaintext passcodes or `TANZA_AI_API_KEY`.
3. **Immutable Ownership & Timestamps**: `ownerUid` and `createdAt` cannot be modified after creation. `createdAt == request.time` on create; `updatedAt == request.time` on create and update.
4. **Master Gate for Subcollections**: Access to `/groupGuards/{groupId}/suspendedAdmins/{adminId}` verifies that the parent `/groupGuards/{groupId}` document exists and belongs to an authorized admin.
5. **Bounded Arrays & String Lengths**: Every string enforces `.size()` limits; `bannedWords` and `pairedAiUsers` are strictly bounded to `<= 100` items with first-element type validation.
6. **PII Isolation**: Phone numbers (`ownerNumber`, `phone`) live exclusively in admin-only documents; unauthenticated users and non-admins have zero read/list access.
7. **Terminal State Locking**: Once a `SuspendedAdmin` has `restored == true`, non-correction transitions cannot revert it back to pending except explicit admin override.
8. **Secure List Queries**: Every `allow list` verifies `isAdmin() && resource.data.ownerUid == request.auth.uid` (or exact admin scope) so security is never delegated to the client.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Unauthenticated read of `/adminConfig/security`**: `{ auth: null, op: "get", path: "adminConfig/security" }` -> MUST return `PERMISSION_DENIED`.
2. **Email spoofing (unverified admin email)**: `{ auth: { uid: "evil", email: "peterjoram21@gmail.com", email_verified: false }, op: "get", path: "botSettings/global" }` -> MUST return `PERMISSION_DENIED`.
3. **Self-assigned admin escalation**: `{ auth: { uid: "user1", email: "user1@example.com", email_verified: true }, op: "create", path: "admins/user1", data: { uid: "user1", email: "user1@example.com", role: "owner" } }` -> MUST return `PERMISSION_DENIED`.
4. **Plaintext passcode injection**: `{ op: "create", path: "adminConfig/security", data: { passcodeHash: "my-plain-pass", passcodeConfigured: true, ownerUid: "<uid>" } }` -> MUST fail regex `^[a-f0-9]+:[a-f0-9]+$`.
5. **Shadow field ("Ghost Field") update**: `{ op: "update", path: "botSettings/global", data: { mode: "public", isVerified: true, updatedAt: "serverTimestamp" } }` -> MUST return `PERMISSION_DENIED`.
6. **Identity spoofing (`ownerUid` mismatch)**: `{ op: "create", path: "pingTargets/t1", data: { label: "Bot", url: "https://example.com", enabled: true, ownerUid: "someone-else" } }` -> MUST return `PERMISSION_DENIED`.
7. **ID poisoning (oversized or invalid path ID)**: `{ op: "create", path: "pingTargets/" + "a".repeat(200), data: { ... } }` -> MUST fail `isValidId()`.
8. **Array overflow ("Denial of Wallet")**: `{ op: "update", path: "botSettings/global", data: { bannedWords: Array(150).fill("spam") } }` -> MUST fail `size() <= 100`.
9. **Value poisoning (`warningLimit` wrong type/range)**: `{ op: "update", path: "botSettings/global", data: { warningLimit: "999" } }` -> MUST fail `is int && >= 1 && <= 10`.
10. **Orphaned subcollection write**: `{ op: "create", path: "groupGuards/missingGroup/suspendedAdmins/255712345678", data: { ... } }` -> MUST fail parent `exists()` check.
11. **Timestamp spoofing**: `{ op: "create", path: "aiStudioLogs/log1", data: { createdAt: "2020-01-01T00:00:00Z", ... } }` -> MUST fail `createdAt == request.time`.
12. **Blanket list scrape by non-owner**: `{ auth: { uid: "stranger", email: "s@example.com", email_verified: true }, op: "list", path: "bannedUsers" }` -> MUST return `PERMISSION_DENIED`.
