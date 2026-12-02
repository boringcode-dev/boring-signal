-- Source health with freshness SLOs (issue #55).
--
-- last_error_kind is classified from the raw error before recordFailure
-- stores its 500-character message, so /status keeps the failure category
-- even when the message itself is truncated.
--
-- consecutive_failures feeds the alert threshold; saveSnapshot resets it.
--
-- health_state is the last derived health state. The scheduler writes it only
-- when the derived state changes, so a stable source costs no extra D1 write
-- on an hourly cron tick. /status never reads it: it re-derives state from
-- last_success_at/last_attempt_at/last_error on every request.

ALTER TABLE sync_state ADD COLUMN last_error_kind TEXT;
ALTER TABLE sync_state ADD COLUMN consecutive_failures INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sync_state ADD COLUMN health_state TEXT;
