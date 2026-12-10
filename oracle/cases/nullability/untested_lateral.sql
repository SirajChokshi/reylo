select o.x, o.c from users u cross join lateral (select nickname as x, count(*) as c from posts where nickname = 'n') o
