# Security Specification — Grocery Store POS & Inventory

## 1. Data Invariants
1. **Store Ownership**: A `Store` document at `/stores/{storeId}` may only be created, read, or updated by the verified authenticated user whose `request.auth.uid == storeId` and `ownerId == request.auth.uid`.
2. **Master Gate Subcollection Sync**: `products`, `invoices`, and `stockMovements` under `/stores/{storeId}` may only be accessed if the parent `/stores/{storeId}` document exists and belongs to `request.auth.uid` (verified via `get()` on single-doc reads/writes, and bound path + `resource.data.ownerId == request.auth.uid` on list queries).
3. **Immutable Audit Records**: `invoices` and `stockMovements` cannot be modified or deleted once created.
4. **No Client Timestamp Forgery**: `createdAt` and `updatedAt` must equal `request.time`.
5. **Strict Schema & Bounds**: Every document enforces `keys().hasAll(...)` and `keys().hasOnly(...)`, positive/non-negative numeric limits, bounded string sizes, and bounded `items` array (`1..50`) on invoices.

## 2. The "Dirty Dozen" Adversarial Payloads (Must All Return PERMISSION_DENIED)
1. **Cross-Tenant Read**: User B attempts `get` on `/stores/userA/products/prod1`.
2. **Cross-Tenant List Scraping**: User B attempts `list` on `/stores/userA/invoices` without matching `ownerId == userB`.
3. **Unverified Email Write**: User with `email_verified: false` attempts to create a `Store` or `Product`.
4. **Shadow Ghost Field Injection**: User A creates a `Product` with an extra field `isAdminApproved: true`.
5. **OwnerId Spoofing**: User A creates a `Product` under `/stores/userA/products/p1` with `ownerId: "userB"`.
6. **ID Poisoning**: User A writes to `/stores/userA/products/invalid id with spaces and 2kb payload...`.
7. **Negative Stock / Price**: User A creates a `Product` with `stock: -5` or `sellPrice: -1000`.
8. **Timestamp Forgery**: User A creates an `Invoice` with `createdAt` set to a past client date instead of `request.time`.
9. **Immutable Field Mutation**: User A updates a `Product` trying to overwrite `createdAt` or `ownerId`.
10. **Invoice Tampering**: User A attempts to `update` or `delete` an existing `Invoice` to alter revenue totals.
11. **Unbounded Array / Type Poisoning**: User A creates an `Invoice` with `items: []` or `items.size() > 50` or `items: ["bad"]`.
12. **Orphaned Subcollection Write**: User A attempts to create a `Product` before `/stores/userA` exists.
