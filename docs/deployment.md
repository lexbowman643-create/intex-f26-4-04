# Production deployments

## Final UI handoff: sample data and readiness

This handoff and the linked rollout guides retain project and sample-data
provenance for internal operators. Public pages do not describe sample records
as verified charity outcomes.

- Active businesses use the same reporting workflow, including records carrying the
  legacy database flag. Demo-business records are excluded from public business,
  map, service-encounter and approved-report totals. One donation history includes
  all eligible records, with payment environment metadata retained for validation.
- The six legacy impact values are supplied program figures, not independently
  audited. Admins can edit and publish each value, category, description and image
  under **Site content → Impact statistics**. Approved field-report totals are
  calculated separately from distinct approved report IDs. Public map results
  group eligible activity by province and keep individual records private.
- Bundled articles, the fictional Get Involved story and illustrative images are
  not evidence of verified project outcomes. Retain the concise contextual labels
  and image credits; do not replace an empty live response with sample results.
- The public newsletter form stores signups in the existing CRM contacts table.
  New signups join the same newsletter audience as contacts who opted in through
  the inquiry form after confirming by email. Confirmation and campaign delivery
  require `MAIL_FROM` and SES permissions. Campaign sends remain subject to the
  configured recipient allowlist until production delivery settings are reviewed.
- Keep Stripe sandbox credentials and its webhook configuration. The application refuses live credentials. See [donations](donations.md).
- Missing payment configuration uses `STRIPE_SECRET_KEY` and
  `STRIPE_WEBHOOK_SECRET`; missing AI configuration uses `GEMINI_API_KEY`;
  email needs `MAIL_FROM` and SES permissions. Prototype delivery also requires `PROTOTYPE_MAIL_RECIPIENTS`. A saved outbox entry does not
  establish delivery. Settings report connection state; implementation instructions
  belong here and in the [admin guide](../srca-admin/README.md).
- Before operational acceptance, review privacy/terms/refund policies, verified
  governance and registration documents, financial statements, partner listings,
  public contact details and image permissions with SRCA. Unprovided material must
  not be invented or implied by a polished interface. Source notes for legacy
  impact values and the map data remain in `docs/impact-reporting.md`.
- Preserve disabled-MFA warnings and consent/security controls. Confirm production
  two-step verification, backup/recovery, email delivery and physical-device offline
  photo synchronization during acceptance. Existing deployment health checks are
  not a substitute for these checks. This change adds six CMS content records
  on first initialization using the existing tables; it requires no schema or
  infrastructure migration.

Before deploying hostname separation, complete the DNS/certificate, origin-variable,
provider-callback and device steps in [the rollout guide](hostname-separation.md).
The workflow verifies both hostnames and rejects mixed routing after deployment.

Normal password + emailed 6-digit code is the production default (needs `MAIL_FROM` and SES). For explicitly
authorized temporary testing, `MFA_TEST_MODE=on` skips the code only after valid
password verification. Remove it or set it to `off` before judging/client
handoff; after all instances restart, bypass sessions are invalidated on next
use. See the [admin guide](../srca-admin/README.md#local-sign-in-and-temporary-hosted-testing).
CI/CD does not change that setting.

Pull requests targeting main run the read-only `Validate pull request / validate`
check: Node.js 24 tests plus runtime ZIP validation, with no OIDC token or AWS
access. Configure this check as required in branch protection to prevent merging
failures; merely adding a workflow does not enforce branch protection. The tests
cover fixed-port startup, public News/donation routes, local image/font delivery
under production CSP, the email code sign-in and the field app cache/sync routes.

`.github/workflows/deploy.yml` deploys pushes to `main`. To redeploy manually,
open GitHub Actions > Deploy INTEX production > Run workflow and choose **main**.
Other branches are skipped. Only one run in the production concurrency group
can execute at once; newer pending runs can replace older pending runs, but an
active deployment is never automatically cancelled. Do not deploy through the
AWS console while this workflow is active. The workflow also refuses to update
an environment that is already busy.

The workflow uses Node.js 24, `npm ci`, and `npm test`, then packages the same
runtime allowlist as the manual deployment using `scripts/package-deployment.ps1`.
The ZIP has package.json at its root, both apps, lockfiles and the RDS CA bundle.
No credentials, environment files, node_modules, uploads, tests, docs, SQL or
initialization scripts are bundled. Root postinstall installs the locked admin
dependencies on Beanstalk. No database setup is run.

OIDC provides temporary credentials for
`arn:aws:iam::487902442203:role/intex-github-deploy-policy`; no AWS access keys
belong in GitHub secrets. Existing production secrets, environment variables,
RDS, photo bucket and infrastructure are unchanged.

Bundles go to
`s3://elasticbeanstalk-us-east-1-487902442203/github-deployments/`.
Versions are labeled `gh-<12-character-commit>-<run-id>-<attempt>` so reruns
cannot collide. The workflow creates a version in `intex-f26-4-04` and updates
only `intex-production` in `us-east-1` with that version label. It waits for the
update, verifies Ready/the exact version/Green (and Ok when enhanced health is
reported), then requires HTTPS https://srca.4-04.is404.net/health to return
200 and `ok`. This endpoint is process liveness, not a database connectivity test.

The run summary records the prior and requested versions. On failure, inspect
the failing step and the final Beanstalk events. A timeout does not cancel an
AWS-side deployment: inspect its status before retrying. The workflow does not
automatically roll back or delete old versions/bundles.

## IAM requirements (review; do not grant administrator access)

The deploy role trust policy must allow `sts:AssumeRoleWithWebIdentity` from
the account's GitHub OIDC provider with:

```text
token.actions.githubusercontent.com:aud = sts.amazonaws.com
token.actions.githubusercontent.com:sub = repo:lexbowman643-create/intex-f26-4-04:ref:refs/heads/main
```

No GitHub environment is attached to the job, so this branch subject applies.
Restrict who can push main or modify this workflow: those changes can deploy.

The first run (46560450797) passed tests and packaging but AWS denied
`sts:AssumeRoleWithWebIdentity`. Deployment never started. Review the named
role's trust relationship (and confirm this is a role, not just a similarly
named policy). The required narrowly scoped trust statement is:

```json
{
  "Effect": "Allow",
  "Principal": {
    "Federated": "arn:aws:iam::487902442203:oidc-provider/token.actions.githubusercontent.com"
  },
  "Action": "sts:AssumeRoleWithWebIdentity",
  "Condition": {
    "StringEquals": {
      "token.actions.githubusercontent.com:aud": "sts.amazonaws.com",
      "token.actions.githubusercontent.com:sub": "repo:lexbowman643-create/intex-f26-4-04:ref:refs/heads/main"
    }
  }
}
```

An administrator should review the existing provider, trust policy and any
organization restrictions; this error alone does not reveal which condition
is wrong. Adding broad service permissions will not repair the OIDC trust.
After correcting it, rerun from main. S3/Beanstalk permissions remain unverified
until role assumption succeeds.

Required API access for the commands in this workflow:

| Permission | Scope |
| --- | --- |
| `s3:PutObject`, `s3:GetObject` | `arn:aws:s3:::elasticbeanstalk-us-east-1-487902442203/github-deployments/*` |
| `elasticbeanstalk:CreateApplicationVersion` | `arn:aws:elasticbeanstalk:us-east-1:487902442203:applicationversion/intex-f26-4-04/gh-*` |
| `elasticbeanstalk:UpdateEnvironment` | `arn:aws:elasticbeanstalk:us-east-1:487902442203:environment/intex-f26-4-04/intex-production` |
| `elasticbeanstalk:DescribeEnvironments`, `elasticbeanstalk:DescribeEvents` | Use supported resource scoping from the AWS authorization reference; where unsupported, `Resource: "*"` for these read-only actions only |

Beanstalk's existing service/instance roles must be able to read the deployment
objects. Bucket policies or a customer-managed KMS key may impose additional
requirements: if applicable, scope KMS encrypt/data-key/decrypt grants to that
key and S3 service context. Do not add RDS, Secrets Manager, IAM administration,
infrastructure creation or unrestricted `iam:PassRole` to the deploy role.
If AWS reports a dependent permission denial, inspect the exact action/resource
and grant only that required scope after review. This workflow does not change
IAM policies. Its first run tests the configured trust and permissions; a list
of requirements alone does not establish that permissions have been granted.

References: [GitHub OIDC action](https://github.com/aws-actions/configure-aws-credentials),
[AWS Beanstalk authorization](https://docs.aws.amazon.com/service-authorization/latest/reference/list_elasticbeanstalk.html).

## Rollback

1. Ensure no deployment run is active or pending; coordinate with teammates to
   avoid new main pushes. If a run failed/timed out, wait until AWS reports Ready.
2. Copy the previous version label from the failed run summary. Confirm its
   bundle/version still exists. Use an authorized AWS session (never put keys
   into files or commits).
3. Deploy that existing version; no schema or configuration rollback is involved:

```bash
aws elasticbeanstalk update-environment --region us-east-1 \
  --environment-name intex-production --version-label PREVIOUS_VERSION_LABEL
aws elasticbeanstalk wait environment-updated --region us-east-1 \
  --environment-names intex-production
aws elasticbeanstalk describe-environments --region us-east-1 \
  --environment-names intex-production \
  --query 'Environments[].{Version:VersionLabel,Status:Status,Health:Health,HealthStatus:HealthStatus}'
curl --fail --proto '=https' https://srca.4-04.is404.net/health
```

Confirm the prior version, Ready/Green/Ok health and HTTP 200/body `ok` before
declaring recovery. Revert the problematic commit through the team's normal
review process before resuming deployment, so the next push does not reintroduce
it. This procedure never resets the database or changes environment variables.
