select lag(p.kind) over (order by p.id) as prev_kind from posts p join users u on u.id = p.author_id
