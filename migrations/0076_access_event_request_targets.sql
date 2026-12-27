-- Rejected operations also keep the target IDs supplied by request bodies
-- and query parameters. Existing rows keep NULL.
ALTER TABLE access_events
  ADD COLUMN request_targets TEXT CHECK (
    request_targets IS NULL OR (
      json_valid(request_targets) AND json_type(request_targets) = 'array'
    )
  );
