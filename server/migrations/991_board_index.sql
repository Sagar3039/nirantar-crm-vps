-- Pipeline board at FranNest size (docs/vps/LOAD_TEST.md): one column's first page is an index range read
-- (sub-account, pipeline, status, stage, newest first) instead of sorting every deal of the pipeline, and the column
-- sums are an index-only scan (value / probability / stage included). Replaces deals_board (same leading columns).
CREATE INDEX IF NOT EXISTS deals_board_cards ON deals (sub_account_id, pipeline_id, status, stage_id, created_at DESC, id DESC)
  INCLUDE (value, probability, stage);
DROP INDEX IF EXISTS deals_board;
