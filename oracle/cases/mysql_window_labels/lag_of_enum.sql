select role, lag(role) over (order by id) as prev from users
