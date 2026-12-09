select case when id = 1 then role end as maybe_role, case role when 'admin' then status else role end as role_or_status, case when id = 1 then role else 'guest' end as role_or_text from users
