# I2 pinned validation source

The private Python verifier is copied from the user's `D:/xiaosi/题库软件`
at the commit and file SHA-256 values recorded in `python/SOURCE.json`.
Its accepted implementation baseline is `ba5f5977d4c74d29abfde7b8564fbb04abc87cbc`.
The sole Python adaptation classifies MemoryError/OSError/ImportError as an
infrastructure exit (3), rather than an invalid-package exit (1). The I1 verifier's upstream provenance
and internal reuse licensing remain in `python/vendor/qb_i1/SOURCE.json`.
This is authorized internal reuse, not a claim of an open source licence.

Runtime verification uses this repository's files exclusively, in a separate
Python process. `config.python` selects a server-controlled Python executable;
the package cannot select the executable, dependency path, code or callback.
The inherited dependency lock is `python/validator/requirements.lock`.
Deployment packaging must include these files and the existing pinned Python
dependencies; this task enables only the isolated configuration.

`tests/fixtures/i2/synthetic-i2.json` is a contract-only three-question synthetic
package copied without modification from
`D:/xiaosi/题库软件/.local/c26-root-acceptance-20261026/artifacts/synthetic-i2.json`.
Its file SHA-256 is `63dc22963105c4e11971684dc2d52f207fd784c93a7c80385c8087e022007df0`.
It does not represent multiple genuine source questions or a new product release.

The complete validated package and resource bytes are field-encrypted into one
PostgreSQL text value in the owning tenant database. SQL transactions publish
the package and receipts atomically. No staging filesystem or background worker
is involved; a failed transaction leaves no visible partial resource package.
Shared transport reservations and source revocation tombstones deliberately
commit independently, so retries remain pinned and revoked content cannot revive
after rollback. The callback is not a distributed transaction with the producer.

All seven I2 audit columns are supplied explicitly from the existing database
audit clock. Authorization checks and final commit deadlines use the module's
`trustedI2Now` port (`SELECT clock_timestamp()`), including inside the current
SQL transaction: `CURRENT_TIMESTAMP` is fixed at BEGIN and cannot detect an
authorization grant expiring while SQL work is in progress.
