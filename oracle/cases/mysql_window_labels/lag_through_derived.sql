select lag(d.role) over (order by d.id) as prev, lag(d.perms) over (order by d.id) as prev_perms from (select id, role, perms from users) d
