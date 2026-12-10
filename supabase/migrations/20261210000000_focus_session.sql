-- 居服員新登錄的場次。沒有時為 null，畫面仍用原本的情境場次。
alter table case_state add column focus_session_id text;
