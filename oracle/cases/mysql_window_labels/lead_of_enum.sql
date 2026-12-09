select lead(role) over (order by id) as next_role, lead(status) over (order by id) as next_status from users
