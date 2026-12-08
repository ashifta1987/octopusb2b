-- down 352: intentionally empty.
-- This migration only records, in the repo, state that has existed on live since 9 Nov 2026 (security revokes, pinned
-- search_path, wrapped auth calls, FK indexes). Undoing it would weaken live, so there is nothing to roll back.
select 1;
