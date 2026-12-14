-- Links are part of each immutable edition. NULL on draft insertion means
-- inherit from its base, including drafts created from policy impact or AI.
ALTER TABLE article_versions ADD COLUMN policy_links TEXT NOT NULL DEFAULT '[]'
  CHECK(json_valid(policy_links) AND json_type(policy_links)='array' AND json_array_length(policy_links)<=8);
ALTER TABLE article_drafts ADD COLUMN policy_links TEXT
  CHECK(policy_links IS NULL OR (json_valid(policy_links) AND json_type(policy_links)='array' AND json_array_length(policy_links)<=8));
CREATE TRIGGER draft_inherit_policy_links AFTER INSERT ON article_drafts WHEN NEW.policy_links IS NULL
BEGIN
  UPDATE article_drafts SET policy_links=coalesce((SELECT policy_links FROM article_versions
    WHERE article_id=NEW.article_id AND version=NEW.base_version),'[]') WHERE id=NEW.id;
END;
UPDATE article_drafts SET policy_links='[]';
CREATE TRIGGER article_policy_links_fixed BEFORE UPDATE OF policy_links ON article_versions
BEGIN SELECT RAISE(ABORT,'Immutable article sources'); END;
CREATE TRIGGER linked_policy_fixed BEFORE UPDATE OF body,body_sha256 ON policy_versions
WHEN EXISTS(SELECT 1 FROM article_versions k JOIN json_each(k.policy_links) x WHERE json_extract(x.value,'$.id')=OLD.id)
 OR EXISTS(SELECT 1 FROM article_drafts d JOIN json_each(d.policy_links) x WHERE json_extract(x.value,'$.id')=OLD.id)
BEGIN SELECT RAISE(ABORT,'Linked transcript is immutable'); END;

CREATE VIEW policy_linkable AS
  SELECT h.id,h.code,h.revision,p.title,p.body_sha256 AS sha FROM policy_effective_heads h
  JOIN policy_versions p ON p.id=h.id WHERE h.audience='company' AND h.classification='internal'
    AND h.allow_ai=1 AND (h.expires IS NULL OR h.expires>=date('now','+9 hours'));

-- Ordinals may shift between editions. Compare the normalized clause text
-- and structural path (the first line of heading is the document title).
CREATE VIEW policy_link_targets AS
  SELECT origin.version_id AS original,origin.ordinal AS original_ordinal,origin.body_sha256 AS original_sha,
    h.id,h.revision,h.code,h.title,h.sha,live.ordinal
  FROM policy_clauses origin JOIN policy_versions p ON p.id=origin.version_id AND p.body_sha256=origin.body_sha256
  JOIN policy_linkable h ON h.code=p.code
  JOIN policy_clauses live ON live.version_id=h.id AND live.body_sha256=h.sha
    AND live.ordinal=CASE WHEN h.id=p.id THEN origin.ordinal ELSE (
      SELECT CASE WHEN count(*)=1 THEN min(c.ordinal) END FROM policy_clauses c
      WHERE c.version_id=h.id AND c.body_sha256=h.sha AND c.content=origin.content
        AND substr(c.heading,instr(c.heading,char(10))+1)=substr(origin.heading,instr(origin.heading,char(10))+1)
    ) END;

CREATE VIEW article_policy_issues AS
  SELECT k.article_id,k.version,json_extract(x.value,'$.id') AS source_id,
    json_extract(x.value,'$.ordinal') AS ordinal,json_extract(x.value,'$.code') AS code
  FROM article_versions k JOIN json_each(k.policy_links) x
  WHERE NOT EXISTS (SELECT 1 FROM policy_link_targets l WHERE l.original=json_extract(x.value,'$.id')
    AND l.original_ordinal=json_extract(x.value,'$.ordinal') AND l.original_sha=json_extract(x.value,'$.sha'));
