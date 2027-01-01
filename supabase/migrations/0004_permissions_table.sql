-- =============================================================================
-- permissions (#1074)
-- Permission keys that roles grant. A key grants exactly one action: reading
-- and changing a resource are separate keys. The rows are reference data from
-- the permission matrices in
-- docs/wiki/database-schema-revised.md#accounts-and-roles. Platform keys start
-- with `platform.`; the rest are organization keys.
-- =============================================================================

CREATE TABLE permissions (
  id  smallint GENERATED ALWAYS AS IDENTITY,
  key varchar(50) NOT NULL,

  CONSTRAINT permissions_pkey PRIMARY KEY (id),
  CONSTRAINT uq_permissions_key UNIQUE (key)
);

-- Permission matrix (platform_admin)
INSERT INTO permissions (key) VALUES
  ('platform.user.read'),
  ('platform.organization.read'),
  ('platform.tournament.read'),
  ('platform.org_application.read'),
  ('platform.org_application.review'),
  ('platform.org_pricing_plan.read'),
  ('platform.org_pricing_plan.update'),
  ('platform.oku.read'),
  ('platform.oku.review'),
  ('platform.profile_claim.read'),
  ('platform.profile_claim.review'),
  ('platform.tournament_cancellation.read'),
  ('platform.tournament_cancellation.review'),
  ('platform.tournament_reschedule.read'),
  ('platform.tournament_reschedule.review'),
  ('platform.bank_account.read'),
  ('platform.bank_account.review'),
  ('platform.bank_account.register'),
  ('platform.payment.read'),
  ('platform.payout.read'),
  ('platform.payout.review'),
  ('platform.payout.queue'),
  ('platform.payout.send'),
  ('platform.payout.adjust'),
  ('platform.refund.read'),
  ('platform.refund.refire'),
  ('platform.refund.create'),
  ('platform.chargeback.read'),
  ('platform.chargeback.close'),
  ('platform.commission.read'),
  ('platform.commission.schedule'),
  ('platform.commission.cancel'),
  ('platform.audit_log.read'),
  ('platform.role.read'),
  ('platform.role.grant'),
  ('platform.role.revoke'),
  ('platform.bug_report.read');

-- Permission matrix (organization)
INSERT INTO permissions (key) VALUES
  ('org.update'),
  ('org.agreement.accept'),
  ('org.ownership.transfer'),
  ('pricing_plan.read'),
  ('org.document.read'),
  ('org.audit_log.read'),
  ('staff.invite'),
  ('staff.role.update'),
  ('staff.remove'),
  ('bank_account.read'),
  ('bank_account.replace'),
  ('tournament.read'),
  ('tournament.create'),
  ('tournament.delete'),
  ('tournament.update'),
  ('tournament.publish'),
  ('tournament.registration.close'),
  ('tournament.reschedule'),
  ('tournament.cancel'),
  ('registration.read'),
  ('registration.export'),
  ('payment.read'),
  ('chargeback.read'),
  ('refund.read'),
  ('payout.read'),
  ('payout.request'),
  ('payout.beneficiary.nominate'),
  ('payout.beneficiary.respond'),
  ('winner.update');
