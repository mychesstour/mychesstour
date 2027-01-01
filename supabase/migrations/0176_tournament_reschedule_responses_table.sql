-- =============================================================================
-- tournament_reschedule_responses (#1115)
-- Each confirmed player's response to an approved reschedule (#592), was
-- tournament_reschedule_choices. No answer counts as keep. A refund choice
-- points at the refund it queued.
-- =============================================================================

CREATE TYPE reschedule_choice AS ENUM ('keep', 'refund');

CREATE TABLE tournament_reschedule_responses (
  request_id      integer NOT NULL,
  registration_id uuid NOT NULL,
  choice          reschedule_choice,
  responded_by    uuid,
  responded_at    timestamptz,
  refund_id       integer,

  CONSTRAINT tournament_reschedule_responses_pkey PRIMARY KEY (request_id, registration_id),
  CONSTRAINT tournament_reschedule_responses_responded_by_fkey FOREIGN KEY (responded_by)
    REFERENCES users(id) ON DELETE SET NULL,
  CONSTRAINT tournament_reschedule_responses_refund_id_fkey FOREIGN KEY (refund_id)
    REFERENCES refunds(id) ON DELETE RESTRICT,
  CONSTRAINT tournament_reschedule_responses_registration_id_fkey FOREIGN KEY (registration_id)
    REFERENCES registrations(id) ON DELETE RESTRICT,
  CONSTRAINT tournament_reschedule_responses_request_id_fkey FOREIGN KEY (request_id)
    REFERENCES tournament_reschedule_requests(id) ON DELETE CASCADE,
  CONSTRAINT chk_tournament_reschedule_responses_responded_by
    CHECK ((responded_by IS NULL) OR (responded_at IS NOT NULL)),
  CONSTRAINT chk_tournament_reschedule_responses_refund
    CHECK ((NOT (choice IS DISTINCT FROM 'refund')) = (refund_id IS NOT NULL)),
  CONSTRAINT chk_tournament_reschedule_responses_shape
    CHECK ((choice IS NULL) = (responded_at IS NULL))
);
