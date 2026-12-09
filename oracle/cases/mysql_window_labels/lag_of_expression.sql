select lag(concat(role)) over (order by id) as prev, lag(bio) over (order by id) as prev_bio, first_value(role) over (order by id) as first_role, max(role) over () as top_role from users
