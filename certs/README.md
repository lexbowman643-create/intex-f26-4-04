# AWS RDS trust bundle

`global-bundle.pem` is the unmodified public CA bundle downloaded on 2026-11-30
from https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem, linked by
[AWS RDS TLS documentation](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/UsingWithRDS.SSL.html).
It contains public certificates, not credentials or private keys.

SHA-256: `90a6f1a7978a1b1b096dca6c57511ca48d3b8cf052f8e704baf358f34ea2f21b`

Include this directory in the repository-root deployment bundle. Set:

```text
RDS_DB_NAME=intex
PGSSLROOTCERT=/var/app/current/certs/global-bundle.pem
```

For local use, PGSSLROOTCERT should be the absolute path to this PEM file.
Leave PGSSL unset/on for RDS. The application verifies certificate trust and
hostname. Refresh the bundle from the same official HTTPS URL when AWS changes
its trusted CAs, record the new checksum/date, run tests, and include it in the
next deployment. No runtime download is required.
