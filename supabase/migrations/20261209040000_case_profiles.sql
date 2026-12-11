alter table cases add column name text;
alter table cases add column age integer;

-- 舊版即使使用自訂個案編號，運動場次與雜湊仍來自王奶奶的範本。
alter table case_state add column template_id text not null default 'CP-001';
update cases set name = '王奶奶', age = 77 where id in (select case_id from case_state);
