-- =============================================================================
-- Audit registered names, document holds and reschedule choices (#962, from
-- the #861 review). Three tables changed without leaving a trail:
--
--   organization_registered_names  the registered names bank accounts are
--                                  matched against (#374)
--   organization_document_holds    holds that stop the document purge (#669)
--   tournament_reschedule_choices  switching from keep to refund overwrote
--                                  chosen_at and chosen_by, so an earlier
--                                  answer left no record (#592)
--
-- Each gets the audit_trail trigger. The first two are keyed by
-- organization_id (their primary key), the choices by registration_id.
--
-- Retention: none of them is added to audit_log_retention(), so their rows are
-- never pruned. They are financial and compliance records, like the bank
-- accounts and refunds they explain.
--
-- Visibility: audit_trigger_func doesn't scope these rows to an organization,
-- so only platform admins read them. A document hold's reason is an internal
-- note (a dispute, a legal hold) that the organization's own admins shouldn't
-- see through the audit log.
--
-- Redaction: no column needs masking. A registered name is the organization's
-- legal name, already on its documents; held_by and chosen_by are user ids.
-- =============================================================================

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON organization_registered_names
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('organization_id');

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON organization_document_holds
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('organization_id');

CREATE TRIGGER audit_trail AFTER INSERT OR UPDATE OR DELETE ON tournament_reschedule_choices
  FOR EACH ROW EXECUTE FUNCTION audit_trigger_func('registration_id');
