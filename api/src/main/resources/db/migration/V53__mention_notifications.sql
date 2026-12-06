-- Delivery state for a mention notification, one row per source mention.
--
-- comment_mentions / document_mentions stay the index of who was mentioned; their
-- nullable notified_at is the pending queue and the partial index on it is the only
-- scan that queue needs. This table exists next to it because a delivery has outcomes
-- the source row cannot carry from the timestamp alone: a send that is retried, one
-- that stopped because the recipient lost access, and one this deployment cannot send.
-- A row is inserted when the worker claims the mention, so the claim is one idempotent
-- INSERT that two replicas cannot both win, without a lock on the source table, and the
-- row is the durable record that a crash between claim and send is retried rather than
-- lost.
--
-- The mention id is the primary key, not a foreign key: the source rows carry their own
-- foreign keys to the comment/document, and a second cascade here would only duplicate
-- the delete paths. outcome is also the retry guard: only a due FAILED row is picked up
-- again, so a settled notice can never be sent twice.

CREATE TABLE mention_notifications (
    mention_id      UUID         PRIMARY KEY,
    outcome         TEXT         NOT NULL,
    attempts        INTEGER      NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ,
    last_error      TEXT,
    created_at      TIMESTAMPTZ  NOT NULL DEFAULT now(),
    handled_at      TIMESTAMPTZ,

    CONSTRAINT chk_mention_notifications_outcome CHECK (outcome IN (
        'SENT', 'SUPPRESSED', 'NO_ACCESS', 'UNSUBSCRIBABLE', 'DISABLED', 'FAILED'))
);

-- Mentions that predate delivery were indexed from content nobody just edited: a
-- migration must not mail a backlog describing old page bodies. Recording them as
-- suppressed keeps the source rows pending-free without sending anything. The source
-- stamp is part of that close-out: a null notified_at would leave every historical row
-- in the pending index the worker scans, even though its notification row is settled.
INSERT INTO mention_notifications (mention_id, outcome, created_at, handled_at)
SELECT m.id, 'SUPPRESSED', now(), now() FROM comment_mentions m WHERE m.notified_at IS NULL
ON CONFLICT (mention_id) DO NOTHING;

INSERT INTO mention_notifications (mention_id, outcome, created_at, handled_at)
SELECT m.id, 'SUPPRESSED', now(), now() FROM document_mentions m WHERE m.notified_at IS NULL
ON CONFLICT (mention_id) DO NOTHING;

UPDATE comment_mentions SET notified_at = now() WHERE notified_at IS NULL;
UPDATE document_mentions SET notified_at = now() WHERE notified_at IS NULL;