# S.3F: catalog planning (inactive)

The attendance path in #600 uses a synthetic trusted transaction and an immutable receipt. It does not authorize any other kind. This step explicitly defines the smallest catalog policy that can be evaluated without changing financial calculations during Run 4.

| Durable original kind | This step |
| --- | --- |
| daily | Previous attendance validator, plan and synthetic transaction; not live |
| entities | Whole bundle, explicit captured same-project identity, no employees; nonfinancial cosmetic edits of already existing positions/leaders only |
| settings | Hold full-map replacement (may contain financial configuration) |
| mirror | Hold (mixed entire account snapshot) |
| delete | Hold (requires reference, historical and tombstone policy) |
| loanLedger | Hold; coordinate Run 4 |
| payrollClosure, payrollRecoveredClosure, payrollClosureBundle | Hold; coordinate Run 4 |

For a position, only an existing color or icon may change. A leader may change an existing icon, phone, email or notes field. Do not silently add or remove fields, change title or number (possibly relevant to matching/history), position assignment, rate, workday, active status, rest-day factor, or any unknown metadata. Full, strictly typed exact original content is hashed, including financial data that must match the current trusted record. The only mutable timestamp is the update timestamp accompanying a newer cosmetic change. Cases with missing records, equal/older contradictory revisions, missing original scope, unknown schema, mixed ownership, an existing receipt or future receipt shape are left for review, as a whole. Identical records produce an unchanged planning result, not an acknowledgement.

Existing legacy entities outbox entries do not capture scope; they are *not* silently attributed to a live selected project. New capture, real authenticated server transaction, versioned catalog storage and receipt schema/rules must be implemented and checked before any sender will use this. A supplied snapshot is only data, not authenticated proof. The planner provides immutable canonical changes and always returns `writeAuthorized:false`. No normal app path imports it. Production rules, backend, and local data are unchanged.
