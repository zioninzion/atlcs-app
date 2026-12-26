-- Native registrations are per login. Revocation, sign-out and password resets
-- also delete pending deliveries via the existing push_retries foreign key.
ALTER TABLE push_subscriptions ADD COLUMN native_session TEXT REFERENCES account_sessions(token_hash) ON DELETE CASCADE;
--> statement-breakpoint
CREATE UNIQUE INDEX push_native_session ON push_subscriptions(native_session) WHERE native_session IS NOT NULL;
--> statement-breakpoint
ALTER TABLE push_subscriptions ADD COLUMN native_test_at INTEGER;
