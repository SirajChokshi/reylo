select (select nickname || count(*) from posts where nickname = 'n') as x from users
